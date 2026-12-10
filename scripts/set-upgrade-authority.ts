/**
 * Transfer the program upgrade authority to a new address (typically a
 * multisig vault PDA) via the upgradeable loader's SetUpgradeAuthority
 * instruction — the scripted equivalent of
 * `solana program set-upgrade-authority`.
 *
 * Dry-run by default (builds the transaction and simulates it; nothing is
 * sent):
 *
 *   npx tsx scripts/set-upgrade-authority.ts <new-authority>
 *
 * Execute requires both the flag and an explicit confirmation env var, and
 * the signing wallet must be the current upgrade authority:
 *
 *   CONFIRM_SET_UPGRADE_AUTHORITY=1 \
 *     npx tsx scripts/set-upgrade-authority.ts <new-authority> --execute
 *
 * This is irreversible without the new authority's signature. Double-check
 * the target address before executing — see docs/multisig-runbook.md.
 */
import {
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";

import { loadEnv, PROGRAM_ID } from "../tests/lib";

// Upgradeable loader Instruction::SetUpgradeAuthority (u32 discriminant).
// Verified against `solana program set-upgrade-authority --sign-only` output
// (Agave CLI 4.1.1, devnet): data `04000000`, accounts are
// [program_data(w), current_authority(signer,w), new_authority] — the
// program account itself is not passed. Always dry-run first: loader
// instruction layouts differ across loader versions/clusters.
const SET_UPGRADE_AUTHORITY_DISCRIMINANT = 4;

function decodeCurrentAuthority(data: Buffer): PublicKey | null {
  if (data.readUInt32LE(0) !== 3) throw new Error("not a ProgramData account");
  return data[12] === 0 ? null : new PublicKey(data.subarray(13, 45));
}

async function main() {
  const { connection, payer } = loadEnv();
  const args = process.argv.slice(2);
  const execute = args.includes("--execute");
  const targetArg = args.find((a) => !a.startsWith("--"));
  if (!targetArg) {
    console.error("usage: set-upgrade-authority.ts <new-authority> [--execute]");
    process.exit(1);
  }
  const newAuthority = new PublicKey(targetArg);

  const programInfo = await connection.getAccountInfo(PROGRAM_ID);
  if (!programInfo) throw new Error("program account not found");
  const loader = programInfo.owner;
  const [programData] = PublicKey.findProgramAddressSync(
    [PROGRAM_ID.toBuffer()],
    loader
  );
  const programDataInfo = await connection.getAccountInfo(programData);
  if (!programDataInfo) throw new Error("ProgramData account not found");
  const currentAuthority = decodeCurrentAuthority(programDataInfo.data);
  if (!currentAuthority) throw new Error("program upgrade authority is disabled");
  if (newAuthority.equals(currentAuthority)) {
    throw new Error("new authority already is the current authority");
  }

  const ix = new TransactionInstruction({
    programId: loader,
    keys: [
      { pubkey: programData, isSigner: false, isWritable: true },
      { pubkey: currentAuthority, isSigner: true, isWritable: true },
      { pubkey: newAuthority, isSigner: false, isWritable: false },
    ],
    // NOTE: Buffer.from(new Uint32Array([n])) would produce a single byte;
    // the loader expects a 4-byte u32 discriminant.
    data: (() => {
      const data = Buffer.alloc(4);
      data.writeUInt32LE(SET_UPGRADE_AUTHORITY_DISCRIMINANT, 0);
      return data;
    })(),
  });
  const tx = new Transaction().add(ix);
  tx.feePayer = payer.publicKey;
  tx.recentBlockhash = (await connection.getLatestBlockhash()).blockhash;

  // A SystemProgram-owned empty account is a plain wallet, not a PDA vault.
  // Warn, but let the operator decide — a brand-new vault PDA that has never
  // been funded also shows up as nonexistent.
  const targetInfo = await connection.getAccountInfo(newAuthority);
  if (
    targetInfo &&
    targetInfo.owner.equals(SystemProgram.programId) &&
    targetInfo.data.length === 0
  ) {
    console.warn(
      `WARNING: ${newAuthority.toBase58()} looks like a plain wallet account, ` +
        "not a multisig vault PDA. Continuing anyway."
    );
  }

  console.log(`program:            ${PROGRAM_ID.toBase58()}`);
  console.log(`current authority:  ${currentAuthority.toBase58()}`);
  console.log(`new authority:      ${newAuthority.toBase58()}`);
  console.log(`signer (payer):     ${payer.publicKey.toBase58()}`);

  if (!execute) {
    // Sign locally (nothing is sent) so the RPC simulates the exact tx that
    // --execute would submit, signer checks included.
    tx.sign(payer);
    let sim;
    try {
      sim = await connection.simulateTransaction(tx);
    } catch (err: any) {
      console.error("simulation error:", err?.message ?? err);
      console.error((err?.logs ?? []).join("\n"));
      process.exit(1);
    }
    if (sim.value.err) {
      console.error("simulation FAILED:", JSON.stringify(sim.value.err));
      console.error((sim.value.logs ?? []).join("\n"));
      process.exit(1);
    }
    console.log("simulation OK (dry-run; nothing sent). Inspect the target, then:");
    console.log(
      "  CONFIRM_SET_UPGRADE_AUTHORITY=1 npx tsx scripts/set-upgrade-authority.ts <new-authority> --execute"
    );
    return;
  }

  if (process.env.CONFIRM_SET_UPGRADE_AUTHORITY !== "1") {
    throw new Error("refusing to execute without CONFIRM_SET_UPGRADE_AUTHORITY=1");
  }
  if (!payer.publicKey.equals(currentAuthority)) {
    throw new Error(
      `signer ${payer.publicKey.toBase58()} is not the current upgrade authority ${currentAuthority.toBase58()}`
    );
  }

  const sig = await connection.sendTransaction(tx, [payer]);
  await connection.confirmTransaction(sig, "confirmed");
  console.log(`upgrade authority transferred: ${sig}`);

  const after = await connection.getAccountInfo(programData);
  const now = after ? decodeCurrentAuthority(after.data) : null;
  console.log(`authority now: ${now?.toBase58() ?? "(none)"}`);
}

main().catch((err) => {
  console.error(err?.message ?? err);
  process.exit(1);
});
