/**
 * Vault solvency report (read-only).
 *
 * Sums every `UserAccount.total_collateral` — the ledger's total user claims
 * against the shared vault — and compares it with the real token balances:
 *
 *   coverage = (vault + insurance fund) / total claims
 *   uncovered = claims - vault - insurance
 *
 * Individual guards (fill profit caps, withdrawal vault-balance check,
 * insurance backstop on liquidations) bound new damage, but the aggregate
 * gap is what an ADL / withdrawal-queue design would have to close. This
 * script is the measurement half of that work, and the trigger metric a
 * future ADL keeper would watch.
 *
 *   npx tsx scripts/solvency.ts
 *   MIN_COVERAGE_PCT=100 npx tsx scripts/solvency.ts   # exit 1 if below
 *   STRICT_DRIFT=1 npx tsx scripts/solvency.ts         # exit 1 if counter drift != 0
 *
 * Note: `userAccount.all()` loads every account; fine at devnet scale, but a
 * mainnet deployment needs an indexer/paginated scan instead.
 */
import { PublicKey } from "@solana/web3.js";

import { loadEnv, pda } from "../tests/lib";

const fmtUsd = (v: bigint) =>
  `${(Number(v) / 1e6).toLocaleString(undefined, {
    maximumFractionDigits: 2,
  })} USDC`;

async function tokenBalance(
  connection: any,
  account: PublicKey
): Promise<bigint> {
  const { value } = await connection.getTokenAccountBalance(account);
  return BigInt(value.amount);
}

async function main() {
  const { connection, program } = loadEnv();

  const config: any = await program.account.globalConfig.fetch(pda.config());
  const vaultAccount: PublicKey = config.vault;
  const insuranceAccount: PublicKey = config.insuranceFund;

  const [vault, insurance] = await Promise.all([
    tokenBalance(connection, vaultAccount),
    tokenBalance(connection, insuranceAccount),
  ]);

  const users: any[] = await program.account.userAccount.all();
  let claims = 0n;
  let available = 0n;
  let locked = 0n;
  for (const { account } of users) {
    claims += BigInt(account.totalCollateral.toString());
    available += BigInt(account.availableCollateral.toString());
    locked += BigInt(account.lockedCollateral.toString());
  }

  const assets = vault + insurance;
  const uncovered = claims - assets;
  const coveragePct =
    claims === 0n ? 100 : Math.round((Number(assets) / Number(claims)) * 10000) / 100;

  console.log(`user accounts:      ${users.length}`);
  console.log(`total claims:       ${fmtUsd(claims)}` +
    `  (available ${fmtUsd(available)}, locked ${fmtUsd(locked)}, rest in positions)`);
  console.log(`vault balance:      ${fmtUsd(vault)}`);
  console.log(`insurance fund:     ${fmtUsd(insurance)}`);
  console.log(`assets (v+i):       ${fmtUsd(assets)}`);
  console.log(`coverage:           ${coveragePct}%`);
  console.log(
    `uncovered bad debt: ${uncovered > 0n ? fmtUsd(uncovered) : "0 USDC (fully backed)"}`
  );

  // Drift check: the on-chain aggregate counter must equal the off-chain
  // sum. A pre-migration config decodes the counter as 0, which shows up
  // here until the migration seeds it.
  let drift = 0n;
  if (config.totalClaims !== undefined) {
    const counter = BigInt(config.totalClaims.toString());
    drift = counter - claims;
    console.log(
      `total_claims counter: ${fmtUsd(counter)} (drift ${drift === 0n ? "0" : fmtUsd(drift)})`
    );
    if (drift !== 0n) {
      console.warn(
        "\nWARNING: claims counter drift detected. Re-seed with " +
          "`npx tsx scripts/admin.ts claims <usd>` during a pause."
      );
    }
  }

  if (uncovered > 0n) {
    console.warn(
      "\nWARNING: ledger claims exceed vault + insurance. Withdrawals will " +
        "start failing the vault-liquidity check once the vault drains, and " +
        "the shortfall can only be closed by ADL haircuts or new deposits."
    );
  }

  const minCoverage = process.env.MIN_COVERAGE_PCT;
  if (minCoverage && coveragePct < Number(minCoverage)) {
    console.error(`\ncoverage ${coveragePct}% < MIN_COVERAGE_PCT=${minCoverage}%`);
    process.exit(1);
  }
  if (process.env.STRICT_DRIFT === "1" && drift !== 0n) {
    console.error("\nSTRICT_DRIFT: claims counter drift is non-zero");
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err?.message ?? err);
  process.exit(1);
});
