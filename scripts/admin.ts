/**
 * Protocol admin operations.
 *
 *   npx tsx scripts/admin.ts show
 *   npx tsx scripts/admin.ts pause
 *   npx tsx scripts/admin.ts unpause
 *   npx tsx scripts/admin.ts fee 25
 *   npx tsx scripts/admin.ts transfer <new-admin-keypair.json>
 *   npx tsx scripts/admin.ts migrate <market>
 *   npx tsx scripts/admin.ts caps <market> <max-oi-usd> <max-position-usd>
 *   npx tsx scripts/admin.ts status <market> active|close-only
 *   npx tsx scripts/admin.ts funding <market> <clamp-bps> <interval-hours>
 *   npx tsx scripts/admin.ts baddebt <amount-usd>
 *
 * `baddebt` sets the on-chain uncovered-bad-debt counter (the ADL bound) to
 * an absolute USDC amount — for seeding after migration (see
 * scripts/solvency.ts) or correcting drift. Liquidations increment it.
 * `claims` likewise sets the aggregate Σ-total counter (pro-rata
 * denominator), normally seeded automatically by the migration script.
 *
 * `caps` takes USDC amounts and converts them to the quote units (6 decimals)
 * stored on-chain. `funding` takes the per-interval funding clamp in basis
 * points of notional (100 == 1%) and the interval in hours (1-24).
 *
 * The signing wallet is ANCHOR_WALLET (default ~/.config/solana/id.json) and
 * must be the current `GlobalConfig.admin`. `transfer` requires the incoming
 * admin to sign as well, so the handoff is atomic and cannot land on a typo.
 */
import { readFileSync } from "node:fs";
import { Keypair, PublicKey } from "@solana/web3.js";

import { BN, loadEnv, pda } from "../tests/lib";

function usage(): never {
  console.error(
    [
      "usage:",
      "  admin.ts show",
      "  admin.ts pause",
      "  admin.ts unpause",
      "  admin.ts fee <0-100 bps>",
      "  admin.ts transfer <new-admin-keypair.json>",
      "  admin.ts migrate <market>",
      "  admin.ts caps <market> <max-oi-usd> <max-position-usd>",
      "  admin.ts status <market> active|close-only",
      "  admin.ts funding <market> <clamp-bps 0-250> <interval-hours 1-24>",
      "  admin.ts baddebt <amount-usd>",
      "  admin.ts claims <amount-usd>",
    ].join("\n")
  );
  process.exit(1);
}

function usdToQuote(value: string): number {
  const usd = Number(value);
  if (!Number.isFinite(usd) || usd <= 0) {
    throw new Error(`invalid USDC amount: ${value}`);
  }
  return Math.round(usd * 1_000_000);
}

async function main() {
  const { program, payer } = loadEnv();
  const config = pda.config();
  const [cmd, arg, arg2, arg3] = process.argv.slice(2);

  switch (cmd) {
    case "pause":
    case "unpause": {
      const paused = cmd === "pause";
      const sig = await program.methods
        .setPause(paused)
        .accounts({ config, admin: payer.publicKey })
        .rpc();
      console.log(`protocol paused=${paused}: ${sig}`);
      return;
    }

    case "fee": {
      const bps = Number(arg);
      if (!Number.isInteger(bps) || bps < 0 || bps > 100) {
        throw new Error("fee must be an integer between 0 and 100 bps");
      }
      const sig = await program.methods
        .setLiquidationFee(bps)
        .accounts({ config, admin: payer.publicKey })
        .rpc();
      console.log(`liquidation fee set to ${bps} bps: ${sig}`);
      return;
    }

    case "transfer": {
      if (!arg) usage();
      const newAdmin = Keypair.fromSecretKey(
        Uint8Array.from(JSON.parse(readFileSync(arg, "utf8")))
      );
      const sig = await program.methods
        .transferAdmin()
        .accounts({
          config,
          admin: payer.publicKey,
          newAdmin: newAdmin.publicKey,
        })
        .signers([newAdmin])
        .rpc();
      console.log(
        `admin transferred to ${newAdmin.publicKey.toBase58()}: ${sig}`
      );
      return;
    }

    case "migrate": {
      if (!arg) usage();
      const market = new PublicKey(arg);
      const sig = await program.methods
        .migrateMarket()
        .accounts({
          payer: payer.publicKey,
          config,
          admin: payer.publicKey,
          market,
          systemProgram: anchorSystemProgram(),
        })
        .rpc();
      console.log(`migrated market ${market.toBase58()}: ${sig}`);
      return;
    }

    case "caps": {
      if (!arg || !arg2 || !arg3) usage();
      const market = new PublicKey(arg);
      const maxOi = usdToQuote(arg2);
      const maxPos = usdToQuote(arg3);
      const sig = await program.methods
        .setMarketCaps(new BN(maxOi), new BN(maxPos))
        .accounts({ config, admin: payer.publicKey, market })
        .rpc();
      console.log(
        `market caps set to OI $${arg2} / position $${arg3}: ${sig}`
      );
      return;
    }

    case "status": {
      if (!arg || !arg2) usage();
      const market = new PublicKey(arg);
      const status =
        arg2 === "active"
          ? { active: {} }
          : arg2 === "close-only"
          ? { closeOnly: {} }
          : null;
      if (!status) {
        throw new Error("status must be active or close-only");
      }
      const sig = await program.methods
        .setMarketStatus(status)
        .accounts({ config, admin: payer.publicKey, market })
        .rpc();
      console.log(`market ${market.toBase58()} status=${arg2}: ${sig}`);
      return;
    }

    case "funding": {
      if (!arg || !arg2 || !arg3) usage();
      const market = new PublicKey(arg);
      const clampBps = Number(arg2);
      const intervalHours = Number(arg3);
      if (
        !Number.isInteger(clampBps) ||
        clampBps < 0 ||
        clampBps > 250 ||
        !Number.isInteger(intervalHours) ||
        intervalHours < 1 ||
        intervalHours > 24
      ) {
        throw new Error(
          "funding needs clamp-bps 0-250 and interval-hours 1-24"
        );
      }
      // bps of notional -> 1e6-scaled fraction (100 bps == 10_000).
      const sig = await program.methods
        .setFundingConfig(new BN(clampBps * 100), intervalHours)
        .accounts({ config, admin: payer.publicKey, market })
        .rpc();
      console.log(
        `market funding clamp=${clampBps}bps interval=${intervalHours}h: ${sig}`
      );
      return;
    }

    case "baddebt": {
      if (!arg) usage();
      const usd = Number(arg);
      if (!Number.isFinite(usd) || usd < 0) {
        throw new Error(`invalid USDC amount: ${arg}`);
      }
      const sig = await program.methods
        .setUncoveredBadDebt(new BN(Math.round(usd * 1_000_000)))
        .accounts({ config, admin: payer.publicKey })
        .rpc();
      console.log(`uncovered bad debt set to $${arg}: ${sig}`);
      return;
    }

    case "claims": {
      if (!arg) usage();
      const usd = Number(arg);
      if (!Number.isFinite(usd) || usd < 0) {
        throw new Error(`invalid USDC amount: ${arg}`);
      }
      const sig = await program.methods
        .setTotalClaims(new BN(Math.round(usd * 1_000_000)))
        .accounts({ config, admin: payer.publicKey })
        .rpc();
      console.log(`total claims counter set to $${arg}: ${sig}`);
      return;
    }

    case "show": {
      const info = await program.account.globalConfig.fetch(config);
      console.log({
        admin: (info.admin as PublicKey).toBase58(),
        paused: info.pause,
        liquidationFeeBps: info.liquidationFeeRate,
        uncoveredBadDebtUsd: Number(info.uncoveredBadDebt ?? 0) / 1e6,
      });
      return;
    }

    default:
      usage();
  }
}

function anchorSystemProgram(): PublicKey {
  return new PublicKey("11111111111111111111111111111111");
}

main().catch((err) => {
  console.error(err?.message ?? err);
  process.exit(1);
});
