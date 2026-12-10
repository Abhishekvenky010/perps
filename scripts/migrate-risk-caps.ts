/**
 * One-off migration for the risk-cap layout.
 *
 * `Market` gained `max_open_interest`, `max_position_notional` and `status`, so
 * accounts created by the previous program are 417 bytes and no longer decode.
 * This script:
 *
 *   0. grows the GlobalConfig account for `uncovered_bad_debt` +
 *      `total_claims` (144 → 160 bytes via `migrate_config`; must run before
 *      any typed handler reads the config on the new program) and seeds
 *      `total_claims` from the off-chain Σ `total_collateral` (point-in-time:
 *      pause the protocol first if trading is live),
 *   1. finds every Market owned by the program at the old size,
 *   2. grows it to 434 bytes via `migrate_market` (admin-only, idempotent),
 *   3. sets conservative on-chain caps with `set_market_caps`, and
 *   4. for oracle markets, puts the funding clamp onto the current
 *      convention (1% of notional per hour) with `set_funding_config` —
 *      legacy accounts store 1e9 in old price units, which the program
 *      hard-clamps until this runs.
 *
 * Run it with the admin wallet immediately after upgrading the program:
 *
 *   RPC_URL=<helius> npx tsx scripts/migrate-risk-caps.ts
 *
 * Env:
 *   MAX_OI_USD / MAX_POS_USD   overrides for oracle markets ($1M / $100k)
 *   BOOK_MAX_OI_USD / BOOK_MAX_POS_USD  overrides for book markets ($250k / $25k)
 *   FORCE_CAPS=1               rewrite caps even if the market already has them
 */
import { PublicKey } from "@solana/web3.js";

import { BN, loadEnv, pda } from "../tests/lib";

const OLD_SIZE = 417;
const NEW_SIZE = 434;
const OLD_CONFIG_SIZE = 144;
const NEW_CONFIG_SIZE = 160;

const OI_USD = Number(process.env.MAX_OI_USD ?? 1_000_000);
const POS_USD = Number(process.env.MAX_POS_USD ?? 100_000);
const BOOK_OI_USD = Number(process.env.BOOK_MAX_OI_USD ?? 250_000);
const BOOK_POS_USD = Number(process.env.BOOK_MAX_POS_USD ?? 25_000);
const FORCE = process.env.FORCE_CAPS === "1";

const quoteUnits = (usd: number) => Math.round(usd * 1_000_000);

async function main() {
  const { connection, program, payer } = loadEnv();
  const config = pda.config();

  // Step 0: grow the singleton config for `uncovered_bad_debt`. Until this
  // runs, the upgraded program cannot deserialize the config at all, so it
  // goes first. Idempotent: skipped when already at the new size.
  const configInfo = await connection.getAccountInfo(config);
  if (!configInfo) throw new Error("config account not found");
  if (configInfo.data.length === OLD_CONFIG_SIZE) {
    const sig = await program.methods
      .migrateConfig()
      .accounts({
        payer: payer.publicKey,
        admin: payer.publicKey,
        config,
        systemProgram: new PublicKey("11111111111111111111111111111111"),
      })
      .rpc();
    console.log(`config migrated ${OLD_CONFIG_SIZE} → ${NEW_CONFIG_SIZE} bytes: ${sig}`);

    // Seed the aggregate counter from the off-chain sum. Point-in-time: run
    // this while paused if trading is live, or re-seed drift afterwards
    // with `admin.ts claims` (solvency.ts reports drift).
    const users: any[] = await program.account.userAccount.all();
    let sum = 0n;
    for (const { account } of users) {
      sum += BigInt(account.totalCollateral.toString());
    }
    const seedSig = await program.methods
      .setTotalClaims(new BN(sum.toString()))
      .accounts({ config, admin: payer.publicKey })
      .rpc();
    console.log(`total_claims seeded to ${sum} quote units over ${users.length} accounts: ${seedSig}`);
  } else if (configInfo.data.length === NEW_CONFIG_SIZE) {
    console.log("config already at current size");
  } else {
    throw new Error(`unexpected config size ${configInfo.data.length}`);
  }

  const memcmp = program.coder.accounts.memcmp("market");
  const raw = await connection.getProgramAccounts(program.programId, {
    filters: [{ memcmp }],
  });

  console.log(`found ${raw.length} market account(s)`);
  let migrated = 0;
  let capped = 0;

  for (const { pubkey, account } of raw) {
    const size = account.data.length;
    let didMigrate = false;
    console.log(
      `\n${pubkey.toBase58()}  size=${size}${size === OLD_SIZE ? " (legacy)" : ""}`
    );

    if (size === OLD_SIZE) {
      const sig = await program.methods
        .migrateMarket()
        .accounts({
          payer: payer.publicKey,
          config,
          admin: payer.publicKey,
          market: pubkey,
          systemProgram: new PublicKey("11111111111111111111111111111111"),
        })
        .rpc();
      console.log("  migrate_market:", sig);
      migrated++;
      didMigrate = true;
    } else if (size !== NEW_SIZE) {
      console.log("  skipping: unexpected size");
      continue;
    }

    const market: any = await program.account.market.fetch(pubkey);
    const bookPriced = (market.oraclePriceFeed as PublicKey).equals(
      PublicKey.default
    );
    const maxOi = bookPriced ? BOOK_OI_USD : OI_USD;
    const maxPos = bookPriced ? BOOK_POS_USD : POS_USD;

    if (!FORCE && !didMigrate && Number(market.maxOpenInterest) > 0) {
      console.log(
        `  caps already set: OI $${Number(market.maxOpenInterest) / 1e6} / position $${Number(market.maxPositionNotional) / 1e6}`
      );
      continue;
    }

    const sig = await program.methods
      .setMarketCaps(new BN(quoteUnits(maxOi)), new BN(quoteUnits(maxPos)))
      .accounts({ config, admin: payer.publicKey, market: pubkey })
      .rpc();
    console.log(`  caps: OI $${maxOi} / position $${maxPos} → ${sig}`);
    capped++;

    if (!bookPriced) {
      const fundingSig = await program.methods
        .setFundingConfig(new BN(10_000), 1)
        .accounts({ config, admin: payer.publicKey, market: pubkey })
        .rpc();
      console.log(`  funding: clamp 1% / 1h → ${fundingSig}`);
    }
  }

  console.log(`\ndone: ${migrated} migrated, ${capped} capped`);
}

main().catch((err) => {
  console.error(err?.message ?? err);
  process.exit(1);
});
