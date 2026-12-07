/**
 * Permissionless liquidation keeper.
 *
 * Scans every open position for the SOL-PERP market and calls
 * `liquidate_position` as soon as a position's equity falls below maintenance
 * margin. The program pays the caller 50% of the 0.5% notional penalty, so any
 * wallet can run this — it is not a privileged role.
 *
 *   RPC_URL=... npx tsx keeper/liquidator.ts
 *
 * Env:
 *   LIQ_KEY        keypair path (default keys/devnet-liquidator.json)
 *   LIQ_INTERVAL   scan interval in ms (default 20000)
 *   LIQ_DRY        "1" to log candidates without sending a transaction
 */
import { readFileSync } from "node:fs";
import { getOrCreateAssociatedTokenAccount } from "@solana/spl-token";
import {
  anchor,
  fetchPythPrice,
  loadEnv,
  loadOrCreateKeypair,
  pda,
  TOKEN_PROGRAM_ID,
} from "../tests/lib";
import { PublicKey } from "@solana/web3.js";

const devnet = JSON.parse(
  readFileSync(new URL("../app/prime-frontend/lib/devnet.json", import.meta.url), "utf8")
);

const MARKET = new PublicKey(devnet.market);
const CONFIG = new PublicKey(devnet.config);
const VAULT = new PublicKey(devnet.vault);
const INSURANCE_FUND = new PublicKey(devnet.insuranceFund);
const BASE_MINT = new PublicKey(devnet.baseMint);
const QUOTE_MINT = new PublicKey(devnet.quoteMint);
const FEED = new PublicKey(devnet.feedAccount);

const INTERVAL = Number(process.env.LIQ_INTERVAL ?? 20_000);
const DRY = process.env.LIQ_DRY === "1";
const PRICE_SCALE = 1_000_000_000;
const ONE = 1_000_000;
const BPS = 10_000;

const log = (...a: unknown[]) => console.log(`[liq]`, ...a);
const fmt = (n: number, d = 2) =>
  n.toLocaleString("en-US", {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  });

/** Mirrors `risk::is_liquidatable` in quote units. */
function riskOf(
  position: { quantity: number; collateral: number; entryPrice: number },
  mark: number,
  maintenanceBps: number
) {
  const notional = (Math.abs(position.quantity) * mark) / ONE;
  const pnl =
    ((mark - position.entryPrice) * position.quantity) / PRICE_SCALE;
  const equity = position.collateral + pnl;
  const requirement = (notional * (maintenanceBps / BPS));
  return { notional, pnl, equity, requirement, health: requirement > 0 ? equity / requirement : Infinity };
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

  const ata = await getOrCreateAssociatedTokenAccount(
    env.connection,
    env.payer,
    QUOTE_MINT,
    keeper.publicKey
  );

  log(`liquidator ${keeper.publicKey.toBase58()}`);
  log(`watching SOL-PERP every ${INTERVAL / 1000}s${DRY ? " (dry run)" : ""}`);

  for (;;) {
    try {
      const [market, price] = await Promise.all([
        program.account.market.fetch(MARKET),
        fetchPythPrice(env.connection, FEED),
      ]);
      const maintenanceBps = Number(market.maintainenceMargin);
      const positions = await program.account.userPosition.all([
        { memcmp: { offset: 8, bytes: MARKET.toBase58() } },
      ]);

      const open = positions
        .map(({ publicKey, account }: any) => ({
          publicKey,
          owner: account.owner as PublicKey,
          quantity: Number(account.quantity) / ONE,
          collateral: Number(account.collateral) / ONE,
          entryPrice: Number(account.avgEntryPrice) / PRICE_SCALE,
        }))
        .filter((p: any) => p.quantity !== 0);

      if (open.length === 0) {
        log(`mark $${fmt(price.price)} · no open positions`);
        await sleep(INTERVAL);
        continue;
      }

      let atRisk = 0;
      for (const p of open) {
        const r = riskOf(p, price.price, maintenanceBps);
        if (r.health < 1) {
          atRisk++;
          log(
            `Liquidatable ${p.owner.toBase58().slice(0, 8)}… ` +
              `${p.quantity > 0 ? "long" : "short"} ${fmt(Math.abs(p.quantity), 3)} SOL ` +
              `equity $${fmt(r.equity)} < maintenance $${fmt(r.requirement)}`
          );
          if (!DRY) {
            const userAccount = pda.userAccount(p.owner);
            try {
              const sig = await program.methods
                .liquidatePosition()
                .accounts({
                  liquidator: keeper.publicKey,
                  user: p.owner,
                  userAccount,
                  userPosition: p.publicKey,
                  market: MARKET,
                  config: CONFIG,
                  baseMint: BASE_MINT,
                  quoteMint: QUOTE_MINT,
                  priceUpdate: FEED,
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
            `near margin · ${p.owner.toBase58().slice(0, 8)}… ` +
              `health ${(r.health * 100).toFixed(0)}%`
          );
        }
      }

      const closest = Math.min(
        ...open.map((p: any) => riskOf(p, price.price, maintenanceBps).health)
      );
      log(
        `mark $${fmt(price.price)} · ${open.length} open · ${atRisk} liquidatable · ` +
          `tightest margin ${
            closest > 10 ? ">1000%" : `${(closest * 100).toFixed(0)}%`
          }`
      );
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
