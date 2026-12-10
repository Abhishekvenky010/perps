/**
 * Permissionless ADL keeper.
 *
 * While `GlobalConfig.uncovered_bad_debt` is positive, finds winning
 * positions (unrealized profit > 0 at each market's stored mark — the same
 * mark `apply_adl` uses on-chain) across all markets, largest profit first,
 * and cranks `apply_adl` in batches. The program bounds every haircut by
 * the position's profit and by the remaining counter, so this keeper needs
 * no privileged role and gets nothing for itself beyond keeping the venue
 * solvent.
 *
 *   RPC_URL=... npx tsx keeper/adl.ts
 *
 * Env:
 *   ADL_KEY       keypair path (default keys/devnet-adl.json)
 *   ADL_INTERVAL  scan interval in ms (default 30000)
 *   ADL_DRY       "1" to log the plan once without sending transactions
 *   ADL_ONCE      "1" to run one tick and exit (default: loop forever)
 */
import { PublicKey } from "@solana/web3.js";

import {
  anchor,
  loadEnv,
  loadOrCreateKeypair,
  pda,
} from "../tests/lib";

const CONFIG = pda.config();
const MARKET_ACCOUNT_SIZE = 434;
const PRICE_SCALE = 1_000_000_000n;
const CHUNK = 6; // winners per tx (2 remaining accounts each)

const INTERVAL = Number(process.env.ADL_INTERVAL ?? 30_000);
const DRY = process.env.ADL_DRY === "1";
const ONCE = DRY || process.env.ADL_ONCE === "1";

const log = (...a: unknown[]) => console.log(`[adl]`, ...a);
const fmtUsd = (v: bigint) =>
  `$${(Number(v) / 1e6).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;

type Winner = {
  position: PublicKey;
  owner: PublicKey;
  market: PublicKey;
  pair: string;
  profit: bigint;
  collateral: bigint;
};

async function fetchCounter(program: any): Promise<bigint> {
  const config: any = await program.account.globalConfig.fetch(CONFIG);
  return BigInt(config.uncoveredBadDebt?.toString() ?? "0");
}

async function discoverWinners(program: any): Promise<Winner[]> {
  const markets: any[] = await program.account.market.all([
    { dataSize: MARKET_ACCOUNT_SIZE },
  ]);
  const allPositions: any[] = await program.account.userPosition.all();
  const winners: Winner[] = [];

  for (const { publicKey: marketKey, account: market } of markets) {
    const bookPriced = (market.oraclePriceFeed as PublicKey).equals(
      PublicKey.default
    );
    // Same stored marks the handler uses: last oracle observation, or the
    // last trade for book-priced listings.
    const mark = BigInt(
      bookPriced
        ? market.lastPrice.toString()
        : market.lastOraclePrice.toString()
    );
    if (mark === 0n) continue;

    for (const { publicKey, account } of allPositions) {
      if (!(account.market as PublicKey).equals(marketKey)) continue;
      const qty = BigInt(account.quantity.toString());
      if (qty === 0n) continue;
      const entry = BigInt(account.avgEntryPrice.toString());
      // Mirrors risk::unrealized_pnl (i128 truncating division).
      const profit = ((mark - entry) * qty) / PRICE_SCALE;
      if (profit <= 0n) continue;
      winners.push({
        position: publicKey,
        owner: account.owner as PublicKey,
        market: marketKey,
        pair: market.pair,
        profit,
        collateral: BigInt(account.collateral.toString()),
      });
    }
  }

  // Largest absorbable profit first: min(profit, collateral).
  winners.sort((a, b) => {
    const av = a.profit < a.collateral ? a.profit : a.collateral;
    const bv = b.profit < b.collateral ? b.profit : b.collateral;
    return bv > av ? 1 : bv < av ? -1 : 0;
  });
  return winners;
}

function plannedHaircut(w: Winner, remaining: bigint): bigint {
  let cut = w.profit < w.collateral ? w.profit : w.collateral;
  if (cut > remaining) cut = remaining;
  return cut > 0n ? cut : 0n;
}

async function tick(env: any, keeper: any): Promise<void> {
  let counter = await fetchCounter(env.program);
  if (counter === 0n) {
    log("no uncovered bad debt recorded");
    return;
  }
  log(`uncovered bad debt: ${fmtUsd(counter)}`);

  // `apply_adl` takes one market per call, so group winners by market
  // (each group stays profit-sorted from discoverWinners).
  const winners = await discoverWinners(env.program);
  if (winners.length === 0) {
    log("no profitable positions to haircut");
    return;
  }
  const byMarket = new Map<string, Winner[]>();
  for (const w of winners) {
    const key = w.market.toBase58();
    const group = byMarket.get(key) ?? [];
    group.push(w);
    byMarket.set(key, group);
  }

  for (const group of byMarket.values()) {
    for (let i = 0; i < group.length && counter > 0n; i += CHUNK) {
      const batch = group.slice(i, i + CHUNK);
      let planned = 0n;
      for (const w of batch) planned += plannedHaircut(w, counter - planned);

      if (DRY) {
        for (const w of batch) {
          log(
            `dry: ${w.pair} winner ${w.owner.toBase58().slice(0, 8)}… ` +
              `profit ${fmtUsd(w.profit)} collateral ${fmtUsd(w.collateral)}`
          );
        }
        log(`dry: would haircut up to ${fmtUsd(planned)} from ${batch[0].pair}`);
        continue;
      }

      const remaining = batch.flatMap((w) => [
        { pubkey: pda.userAccount(w.owner), isWritable: true, isSigner: false },
        { pubkey: w.position, isWritable: true, isSigner: false },
      ]);

      try {
        const marketAccount: any = await env.program.account.market.fetch(
          batch[0].market
        );
        const sig = await env.program.methods
          .applyAdl()
          .accounts({
            crank: keeper.publicKey,
            config: CONFIG,
            market: batch[0].market,
            baseMint: marketAccount.baseMint,
            quoteMint: marketAccount.quoteMint,
          })
          .remainingAccounts(remaining)
          .signers([keeper])
          .rpc();
        log(`applied ADL on ${batch[0].pair} (${fmtUsd(planned)} planned) → ${sig.slice(0, 10)}…`);
      } catch (e: any) {
        log(`apply_adl failed: ${e?.message ?? e}`);
        return;
      }

      const after = await fetchCounter(env.program);
      if (after >= counter) {
        log("counter did not decrease; stopping tick");
        return;
      }
      counter = after;
    }
    if (counter === 0n) break;
  }
  if (DRY) return;
  log(`tick done; uncovered bad debt now ${fmtUsd(counter)}`);
}

async function main() {
  const env: any = loadEnv();
  const keeper = loadOrCreateKeypair(
    process.env.ADL_KEY ?? "keys/devnet-adl.json"
  );

  const balance = await env.connection.getBalance(keeper.publicKey);
  if (balance < 0.05 * anchor.web3.LAMPORTS_PER_SOL) {
    const sig = await anchor.web3.sendAndConfirmTransaction(
      env.connection,
      new anchor.web3.Transaction().add(
        anchor.web3.SystemProgram.transfer({
          fromPubkey: env.payer.publicKey,
          toPubkey: keeper.publicKey,
          lamports: 0.2 * anchor.web3.LAMPORTS_PER_SOL,
        })
      ),
      [env.payer]
    );
    log(`funded keeper ${keeper.publicKey.toBase58()} (${sig.slice(0, 8)}…)`);
  }

  log(`adl keeper ${keeper.publicKey.toBase58()}${DRY ? " (dry run)" : ""}`);
  for (;;) {
    try {
      await tick(env, keeper);
    } catch (e: any) {
      log(`tick failed: ${e?.message ?? e}`);
    }
    if (ONCE) return;
    await new Promise((r) => setTimeout(r, INTERVAL));
  }
}

main().catch((err) => {
  console.error(err?.message ?? err);
  process.exit(1);
});
