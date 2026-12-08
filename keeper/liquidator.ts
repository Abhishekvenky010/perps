/**
 * Permissionless liquidation keeper.
 *
 * Discovers every live market on the program, marks open positions at the
 * market's Pyth push-oracle account, and calls `liquidate_position` as soon as
 * a position's equity falls below maintenance margin. The program pays the
 * caller 50% of the 0.5% notional penalty, so any wallet can run this — it is
 * not a privileged role. Sandbox markets are watched with the same loop, which
 * is also what re-anchors a circuit-broken market.
 *
 *   RPC_URL=... npx tsx keeper/liquidator.ts
 *
 * Env:
 *   LIQ_KEY        keypair path (default keys/devnet-liquidator.json)
 *   LIQ_INTERVAL   scan interval in ms (default 20000)
 *   LIQ_DRY        "1" to log candidates without sending a transaction
 */
import { getOrCreateAssociatedTokenAccount } from "@solana/spl-token";
import { getPriceFeedAccountForProgram } from "@pythnetwork/pyth-solana-receiver";
import {
  anchor,
  fetchPythPrice,
  loadEnv,
  loadOrCreateKeypair,
  pda,
  TOKEN_PROGRAM_ID,
} from "../tests/lib";
import { PublicKey } from "@solana/web3.js";

const CONFIG = pda.config();
const VAULT = pda.vault();
const INSURANCE_FUND = pda.insuranceFund();

const INTERVAL = Number(process.env.LIQ_INTERVAL ?? 20_000);
const MARKET_REFRESH = 20_000;
const DRY = process.env.LIQ_DRY === "1";
const PRICE_SCALE = 1_000_000_000;
const ONE = 1_000_000;
const BPS = 10_000;
const MARKET_ACCOUNT_SIZE = 417;

const log = (...a: unknown[]) => console.log(`[liq]`, ...a);
const fmt = (n: number, d = 2) =>
  n.toLocaleString("en-US", {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  });

type MarketCtx = {
  address: PublicKey;
  pair: string;
  baseMint: PublicKey;
  quoteMint: PublicKey;
  feedAccount: PublicKey;
  maintenanceBps: number;
  bookPriced: boolean;
  lastPrice: number;
};

/**
 * Mirrors `risk::is_liquidatable`. Inputs are already human units (the
 * caller divides chain values by ONE/PRICE_SCALE): quantity in base tokens,
 * collateral in USDC, entryPrice and mark in USD. No further scaling here —
 * dividing again understates notional by 1e6 and PnL by 1e9 and the bot
 * would never liquidate anyone.
 */
function riskOf(
  position: { quantity: number; collateral: number; entryPrice: number },
  mark: number,
  maintenanceBps: number
) {
  const notional = Math.abs(position.quantity) * mark;
  const pnl = (mark - position.entryPrice) * position.quantity;
  const equity = position.collateral + pnl;
  const requirement = notional * (maintenanceBps / BPS);
  return { notional, pnl, equity, requirement, health: requirement > 0 ? equity / requirement : Infinity };
}

async function discoverMarkets(program: any): Promise<MarketCtx[]> {
  // Current layout only; pre-sandbox 401-byte accounts cannot deserialize.
  const all = await program.account.market.all([{ dataSize: MARKET_ACCOUNT_SIZE }]);
  return (all as any[]).map(({ publicKey, account }) => {
    const bookPriced = (account.oraclePriceFeed as PublicKey).equals(
      PublicKey.default
    );
    return {
      address: publicKey,
      pair: account.pair,
      baseMint: account.baseMint,
      quoteMint: account.quoteMint,
      feedAccount: bookPriced
        ? publicKey
        : getPriceFeedAccountForProgram(
            0,
            Buffer.from(account.oraclePriceFeed.toBuffer())
          ),
      maintenanceBps: Number(account.maintainenceMargin),
      bookPriced,
      lastPrice: Number(account.lastPrice) / PRICE_SCALE,
    };
  });
}

async function main() {
  const env = loadEnv();
  const { program } = env;
  const keeper = loadOrCreateKeypair(
    process.env.LIQ_KEY ?? "keys/devnet-liquidator.json"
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

  let markets = await discoverMarkets(program);
  // Don't exit on a fresh validator with no listings yet — wait for the
  // first market to appear (the loop below rediscovers every 20s anyway).
  while (markets.length === 0) {
    log("no markets found yet — waiting for the first listing");
    await new Promise((r) => setTimeout(r, 5_000));
    markets = await discoverMarkets(program);
  }
  let marketsRefreshedAt = Date.now();
  const quoteMint = markets[0].quoteMint as PublicKey;

  const ata = await getOrCreateAssociatedTokenAccount(
    env.connection,
    env.payer,
    quoteMint,
    keeper.publicKey
  );

  log(`liquidator ${keeper.publicKey.toBase58()}`);
  log(
    `watching ${markets.map((m) => m.pair).join(", ")} every ${
      INTERVAL / 1000
    }s${DRY ? " (dry run)" : ""}`
  );

  for (;;) {
    try {
      if (Date.now() - marketsRefreshedAt >= MARKET_REFRESH) {
        const discovered = await discoverMarkets(program);
        const known = new Set(markets.map((market) => market.address.toBase58()));
        const added = discovered.filter(
          (market) => !known.has(market.address.toBase58())
        );
        markets = discovered;
        marketsRefreshedAt = Date.now();
        if (added.length > 0) {
          log(`discovered new market(s): ${added.map((m) => m.pair).join(", ")}`);
        }
      }

      const allPositions = (await program.account.userPosition.all()) as any[];

      for (const market of markets) {
        let price: { price: number };
        try {
          // Book-priced listings settle at their last trade; there is no Pyth
          // account to read. Refresh the market account so the mark is current.
          if (market.bookPriced) {
            const account: any = await program.account.market.fetch(
              market.address
            );
            market.lastPrice = Number(account.lastPrice) / PRICE_SCALE;
            if (!(market.lastPrice > 0)) {
              log(`${market.pair} · no trade yet, waiting for the creator`);
              continue;
            }
            price = { price: market.lastPrice };
          } else {
            price = await fetchPythPrice(env.connection, market.feedAccount);
          }
        } catch (e: any) {
          log(`${market.pair} · mark unavailable: ${e?.message ?? e}`);
          continue;
        }

        const open = allPositions
          .filter(({ account }) => account.market.equals(market.address))
          .map(({ publicKey, account }) => ({
            publicKey,
            owner: account.owner as PublicKey,
            quantity: Number(account.quantity) / ONE,
            collateral: Number(account.collateral) / ONE,
            entryPrice: Number(account.avgEntryPrice) / PRICE_SCALE,
          }))
          .filter((p) => p.quantity !== 0);

        let atRisk = 0;
        for (const p of open) {
          const r = riskOf(p, price.price, market.maintenanceBps);
          if (r.health < 1) {
            atRisk++;
            log(
              `${market.pair} liquidatable ${p.owner.toBase58().slice(0, 8)}… ` +
                `${p.quantity > 0 ? "long" : "short"} ${fmt(Math.abs(p.quantity), 3)} ` +
                `equity $${fmt(r.equity)} < maintenance $${fmt(r.requirement)}`
            );
            if (!DRY) {
              try {
                const sig = await program.methods
                  .liquidatePosition()
                  .accounts({
                    liquidator: keeper.publicKey,
                    user: p.owner,
                    userAccount: pda.userAccount(p.owner),
                    userPosition: p.publicKey,
                    market: market.address,
                    config: CONFIG,
                    baseMint: market.baseMint,
                    quoteMint: market.quoteMint,
                    priceUpdate: market.feedAccount,
                    insuranceFund: INSURANCE_FUND,
                    vault: VAULT,
                    liquidatorTokenAccount: ata.address,
                    tokenProgram: TOKEN_PROGRAM_ID,
                  })
                  .signers([keeper])
                  .rpc();
                log(`liquidated ${sig.slice(0, 8)}…`);
              } catch (e: any) {
                log(
                  `liquidation failed: ${e?.error?.errorMessage ?? e?.message ?? e}`
                );
              }
            }
          } else if (r.health < 1.5) {
            log(
              `${market.pair} near margin · ${p.owner.toBase58().slice(0, 8)}… ` +
                `health ${(r.health * 100).toFixed(0)}%`
            );
          }
        }

        const tightest =
          open.length > 0
            ? Math.min(...open.map((p) => riskOf(p, price.price, market.maintenanceBps).health))
            : Infinity;
        log(
          `${market.pair} $${fmt(price.price, price.price < 1 ? 6 : 2)} · ` +
            `${open.length} open · ${atRisk} liquidatable · ` +
            `tightest ${
              tightest > 10 ? ">1000%" : `${(tightest * 100).toFixed(0)}%`
            }`
        );
      }
    } catch (e: any) {
      log("scan failed:", e?.message ?? e);
    }
    await sleep(INTERVAL);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
