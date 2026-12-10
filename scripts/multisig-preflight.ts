/**
 * Read-only multisig preflight.
 *
 * Reports who actually controls the program right now — the loader upgrade
 * authority (from the ProgramData account), `GlobalConfig.admin`, and the
 * local signing wallet — and flags when they are all the same hot keypair.
 * Optionally checks them against an expected Squads vault PDA:
 *
 *   EXPECTED_MULTISIG_VAULT=<vault-pubkey> npx tsx scripts/multisig-preflight.ts
 *   STRICT=1 npx tsx scripts/multisig-preflight.ts   # exit 1 unless both authorities are the vault
 *
 * This script never sends a transaction.
 */
import { PublicKey } from "@solana/web3.js";

import { loadEnv, pda, PROGRAM_ID } from "../tests/lib";

type Authority =
  | { kind: "keypair"; pubkey: PublicKey }
  | { kind: "none" };

/**
 * ProgramData account layout (upgradeable loader, bincode):
 *   u32 state (3 = ProgramData) | u64 slot | u8 option tag | pubkey authority
 * Verified against the live devnet account: authority bytes sit at offset 13.
 */
function decodeUpgradeAuthority(data: Buffer): Authority {
  const state = data.readUInt32LE(0);
  if (state !== 3) {
    throw new Error(`unexpected ProgramData state ${state}`);
  }
  const tag = data[12];
  if (tag === 0) return { kind: "none" };
  return { kind: "keypair", pubkey: new PublicKey(data.subarray(13, 45)) };
}

async function main() {
  const { connection, program, payer } = loadEnv();

  const programInfo = await connection.getAccountInfo(PROGRAM_ID);
  if (!programInfo) throw new Error("program account not found");
  const loader = programInfo.owner;

  const [programDataPda] = PublicKey.findProgramAddressSync(
    [PROGRAM_ID.toBuffer()],
    loader
  );
  const programDataInfo = await connection.getAccountInfo(programDataPda);
  if (!programDataInfo) throw new Error("ProgramData account not found");
  const upgradeAuthority = decodeUpgradeAuthority(programDataInfo.data);

  // After a program upgrade but before `migrate_config` runs, the config
  // account is 8 bytes short of the new layout and no longer decodes.
  // Report that instead of crashing — the fix is running the migration.
  let adminKey: string | null = null;
  try {
    const config: any = await program.account.globalConfig.fetch(pda.config());
    adminKey = (config.admin as PublicKey).toBase58();
  } catch {
    console.warn(
      "WARNING: GlobalConfig does not decode under the current IDL " +
        "(legacy layout?). Run scripts/migrate-risk-caps.ts (step 0) to grow it."
    );
  }
  const upgradeKey =
    upgradeAuthority.kind === "keypair"
      ? upgradeAuthority.pubkey.toBase58()
      : "(none — program is immutable)";
  const payerKey = payer.publicKey.toBase58();

  console.log("program:          ", PROGRAM_ID.toBase58());
  console.log("loader:           ", loader.toBase58());
  console.log("upgrade authority:", upgradeKey);
  console.log("config admin:     ", adminKey ?? "(undecodable — migrate config)");
  console.log("local signer:     ", payerKey);
  console.log(
    "upgrade == admin: ",
    upgradeAuthority.kind === "keypair" && upgradeKey === adminKey
  );
  console.log("signer == admin:  ", payerKey === adminKey);

  const expectedVault = process.env.EXPECTED_MULTISIG_VAULT;
  let onMultisig = false;
  if (expectedVault) {
    const vault = new PublicKey(expectedVault);
    onMultisig = upgradeKey === vault.toBase58() && adminKey === vault.toBase58();
    console.log("expected vault:   ", expectedVault);
    console.log("upgrade == vault: ", upgradeKey === expectedVault);
    console.log("admin == vault:   ", adminKey === expectedVault);
  }

  const concentrated =
    upgradeAuthority.kind === "keypair" &&
    upgradeKey === adminKey &&
    adminKey === payerKey;
  if (concentrated) {
    console.warn(
      "\nWARNING: one hot keypair is upgrade authority, config admin and " +
        "local signer. Losing it bricks upgrades and admin; leaking it owns " +
        "the protocol. Transfer both authorities to a multisig vault — see " +
        "docs/multisig-runbook.md."
    );
  }

  if (process.env.STRICT === "1" && !onMultisig) {
    console.error("\nSTRICT: authorities are not both the expected multisig vault.");
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err?.message ?? err);
  process.exit(1);
});
