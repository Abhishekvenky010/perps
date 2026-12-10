/**
 * Create the Squads v4 multisig vault that will hold the program upgrade
 * authority and the GlobalConfig admin.
 *
 * Members default to the two operator keys for this deployment (2-of-2);
 * override with env:
 *
 *   MULTISIG_MEMBERS=<pubkey>,<pubkey>   comma-separated member pubkeys
 *   MULTISIG_THRESHOLD=2                 approvals required (default 2)
 *   VAULT_FUND_SOL=0.1                   SOL to seed the vault with after creation
 *
 * Dry-run by default: builds the create transaction, simulates it, prints
 * the multisig + vault PDAs, sends nothing.
 *
 *   npx tsx scripts/multisig-create.ts
 *   CONFIRM_CREATE_MULTISIG=1 npx tsx scripts/multisig-create.ts --execute
 *
 * The local payer signs (and pays rent/fees) as creator only. It is NOT a
 * member and `configAuthority` is null, so after creation the payer key has
 * no power over the vault at all: config changes and transactions require
 * threshold member approvals through the multisig. Creating the vault does
 * not move any protocol authority — that is `set-upgrade-authority.ts` +
 * `transfer_admin` through the multisig, per docs/multisig-runbook.md.
 */
import * as multisig from "@sqds/multisig";
import {
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
} from "@solana/web3.js";

import { loadEnv } from "../tests/lib";

const DEFAULT_MEMBERS = [
  "CUCo5YJBwXcwH6mPqaKfdq6fcEeiLNZiX9pnwuKpjbdU",
  "6FbDD2W9psmhZFSacbkxWbQzRKRbhWDKG5UB82w1qCtH",
];

async function main() {
  const { connection, payer } = loadEnv();
  const execute = process.argv.includes("--execute");

  const memberKeys = (
    process.env.MULTISIG_MEMBERS ?? DEFAULT_MEMBERS.join(",")
  )
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const threshold = Number(process.env.MULTISIG_THRESHOLD ?? 2);
  if (memberKeys.length === 0 || threshold < 1 || threshold > memberKeys.length) {
    throw new Error("invalid MULTISIG_MEMBERS / MULTISIG_THRESHOLD");
  }
  const members = memberKeys.map((key) => ({
    key: new PublicKey(key),
    permissions: multisig.types.Permissions.all(),
  }));

  const [programConfigPda] = multisig.getProgramConfigPda({});
  const programConfig = await multisig.accounts.ProgramConfig.fromAccountAddress(
    connection,
    programConfigPda
  );
  const treasury = programConfig.treasury;

  const createKey = Keypair.generate();
  const [multisigPda] = multisig.getMultisigPda({ createKey: createKey.publicKey });
  const [vaultPda] = multisig.getVaultPda({ multisigPda, index: 0 });

  console.log(`creator (payer): ${payer.publicKey.toBase58()}`);
  console.log(`members (${threshold}-of-${members.length}):`);
  for (const m of members) console.log(`  ${m.key.toBase58()}`);
  console.log(`multisig PDA:    ${multisigPda.toBase58()}`);
  console.log(`vault PDA:       ${vaultPda.toBase58()}`);
  console.log(`treasury:        ${treasury.toBase58()}`);
  console.log(
    `creation fee:    ${Number(programConfig.multisigCreationFee ?? 0n) / 1e9} SOL`
  );

  const ix = multisig.instructions.multisigCreateV2({
    treasury,
    creator: payer.publicKey,
    multisigPda,
    configAuthority: null,
    threshold,
    members,
    timeLock: 0,
    createKey: createKey.publicKey,
    rentCollector: multisigPda,
  });

  if (!execute) {
    const tx = new Transaction().add(ix);
    tx.feePayer = payer.publicKey;
    tx.recentBlockhash = (await connection.getLatestBlockhash()).blockhash;
    tx.sign(payer, createKey);
    const sim = await connection.simulateTransaction(tx);
    if (sim.value.err) {
      console.error("simulation FAILED:", JSON.stringify(sim.value.err));
      console.error((sim.value.logs ?? []).join("\n"));
      process.exit(1);
    }
    console.log("simulation OK (dry-run; nothing sent). To create:");
    console.log(
      "  CONFIRM_CREATE_MULTISIG=1 npx tsx scripts/multisig-create.ts --execute"
    );
    console.log(
      "  (a fresh createKey is generated per run — the PDAs above are for this dry-run only)"
    );
    return;
  }

  if (process.env.CONFIRM_CREATE_MULTISIG !== "1") {
    throw new Error("refusing to execute without CONFIRM_CREATE_MULTISIG=1");
  }

  const sig = await multisig.rpc.multisigCreateV2({
    connection,
    treasury,
    createKey,
    creator: payer,
    multisigPda,
    configAuthority: null,
    threshold,
    members,
    timeLock: 0,
    rentCollector: multisigPda,
    memo: "perpPrime protocol authority vault",
  });
  console.log(`multisig created: ${sig}`);

  const fundSol = Number(process.env.VAULT_FUND_SOL ?? 0.1);
  if (fundSol > 0) {
    const fundSig = await connection.sendTransaction(
      new Transaction().add(
        SystemProgram.transfer({
          fromPubkey: payer.publicKey,
          toPubkey: vaultPda,
          lamports: Math.round(fundSol * 1_000_000_000),
        })
      ),
      [payer]
    );
    console.log(`vault funded with ${fundSol} SOL: ${fundSig}`);
  }

  const created: any = await multisig.accounts.Multisig.fromAccountAddress(
    connection,
    multisigPda
  );
  console.log(
    `verified: threshold=${created.threshold} members=${created.members
      .map((m: any) => m.key.toBase58())
      .join(",")}`
  );
  console.log(`MULTISIG_PDA=${multisigPda.toBase58()}`);
  console.log(`VAULT_PDA=${vaultPda.toBase58()}`);
}

main().catch((err) => {
  console.error(err?.message ?? err);
  process.exit(1);
});
