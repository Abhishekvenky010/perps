/**
 * Browser signer for the multisig drill (Phantom).
 *
 * Runs entirely in the browser: connects Phantom, then walks a test
 * proposal (send 0.01 SOL from the vault to member 1) through
 * create -> approve -> approve -> execute. Built by
 * scripts/build-multisig-browser.ts into scripts/multisig-sign/ and served
 * over localhost by the operator. Nothing here needs private keys in Node;
 * Phantom signs each transaction in the extension.
 */
import * as multisig from "@sqds/multisig";
import {
  Connection,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";

const MULTISIG_PDA = new PublicKey(
  "BVew3LqPp4uJzLHRohNDLAuJAunoTkfvncZjqA6GD41x"
);
const VAULT_PDA = new PublicKey("HpXAp5szDbBDry9MpmtNBrgpYLtLhB4TeXr64pwV9tEN");
const MEMBERS = [
  new PublicKey("CUCo5YJBwXcwH6mPqaKfdq6fcEeiLNZiX9pnwuKpjbdU"),
  new PublicKey("6FbDD2W9psmhZFSacbkxWbQzRKRbhWDKG5UB82w1qCtH"),
];
const TEST_LAMPORTS = 10_000_000; // 0.01 SOL

const $ = (id: string) => document.getElementById(id)!;
const logEl = $("log") as HTMLPreElement;
const whoEl = $("who") as HTMLDivElement;
const rpcEl = $("rpc") as HTMLInputElement;
const indexEl = $("txindex") as HTMLInputElement;
const stateEl = $("state") as HTMLDivElement;

function log(msg: string) {
  logEl.textContent += `${new Date().toLocaleTimeString()}  ${msg}\n`;
  logEl.scrollTop = logEl.scrollHeight;
}

function provider(): any {
  // Recent Phantom injects at window.phantom.solana; window.solana is the
  // older location (and may belong to a different wallet when several are
  // installed). Prefer Phantom explicitly, fall back to any Solana wallet.
  const w = window as any;
  const p = w.phantom?.solana ?? w.solana;
  if (!p?.connect) {
    throw new Error(
      "No Solana wallet found on this page. Open this page in the browser where Phantom is installed (Chrome/Brave/Arc), and make sure Phantom is unlocked."
    );
  }
  return p;
}

function connection() {
  return new Connection(rpcEl.value.trim(), "confirmed");
}

function me(): PublicKey {
  const pk = provider().publicKey as PublicKey | null;
  if (!pk) throw new Error("Not connected — click Connect Phantom first");
  return pk;
}

async function send(tx: Transaction | VersionedTransaction, label: string) {
  const signed = await provider().signTransaction(tx);
  const sig = await connection().sendRawTransaction(signed.serialize());
  await connection().confirmTransaction(sig, "confirmed");
  log(`${label}: ${sig}`);
  log(`  https://explorer.solana.com/tx/${sig}?cluster=devnet`);
  return sig;
}

async function freshTx(instructions: any[], feePayer: PublicKey) {
  const { blockhash } = await connection().getLatestBlockhash();
  const tx = new Transaction({ feePayer, recentBlockhash: blockhash });
  tx.add(...instructions);
  return tx;
}

async function refreshState() {
  const conn = connection();
  const account = await multisig.accounts.Multisig.fromAccountAddress(conn, MULTISIG_PDA);
  const next = BigInt(account.transactionIndex.toString()) + 1n;
  if (!indexEl.value || Number(indexEl.value) < Number(next)) {
    indexEl.value = next.toString();
  }
  const bal = await conn.getBalance(VAULT_PDA);
  stateEl.textContent =
    `Vault balance: ${(bal / 1e9).toFixed(4)} SOL · ` +
    `multisig tx count: ${account.transactionIndex.toString()} · ` +
    `next index: ${next.toString()}`;
}

async function connect() {
  const p = provider();
  const res = await p.connect();
  const pk: PublicKey = res.publicKey;
  const isMember = MEMBERS.some((m) => m.equals(pk));
  whoEl.textContent = `Connected: ${pk.toBase58()}${isMember ? " (member ✓)" : " (NOT a member — switch Phantom account)"}`;
  log(`connected ${pk.toBase58()}${isMember ? "" : " — not a vault member!"}`);
  await refreshState();
}

async function step1Create() {
  const creator = me();
  const { blockhash } = await connection().getLatestBlockhash();
  const transferIx = SystemProgram.transfer({
    fromPubkey: VAULT_PDA,
    toPubkey: MEMBERS[0],
    lamports: TEST_LAMPORTS,
  });
  const txMessage = new TransactionMessage({
    payerKey: VAULT_PDA,
    recentBlockhash: blockhash,
    instructions: [transferIx],
  });
  const transactionIndex = BigInt(indexEl.value);
  const createIx = multisig.instructions.vaultTransactionCreate({
    multisigPda: MULTISIG_PDA,
    transactionIndex,
    creator,
    vaultIndex: 0,
    ephemeralSigners: 0,
    transactionMessage: txMessage,
  });
  await send(await freshTx([createIx], creator), `vault tx ${transactionIndex} created`);

  const proposalIx = multisig.instructions.proposalCreate({
    multisigPda: MULTISIG_PDA,
    creator,
    transactionIndex,
  });
  await send(await freshTx([proposalIx], creator), "proposal created (draft=false, creator auto-approves)");

  log("Step 1 done. Ask the SECOND member to connect Phantom (switch account), then Step 2.");
  await refreshState();
}

async function step2Approve() {
  const member = me();
  const transactionIndex = BigInt(indexEl.value);
  const ix = multisig.instructions.proposalApprove({
    multisigPda: MULTISIG_PDA,
    transactionIndex,
    member,
  });
  await send(await freshTx([ix], member), `approved tx ${transactionIndex}`);
  log("Approval recorded. With 2-of-2 approvals the proposal is executable — Step 3.");
}

async function step3Execute() {
  const member = me();
  const transactionIndex = BigInt(indexEl.value);
  const { instruction, lookupTableAccounts } =
    await multisig.instructions.vaultTransactionExecute({
      connection: connection(),
      multisigPda: MULTISIG_PDA,
      transactionIndex,
      member,
    });
  const { blockhash } = await connection().getLatestBlockhash();
  if (lookupTableAccounts.length > 0) {
    const message = new TransactionMessage({
      payerKey: member,
      recentBlockhash: blockhash,
      instructions: [instruction],
    }).compileToV0Message(lookupTableAccounts);
    await send(new VersionedTransaction(message), `executed tx ${transactionIndex}`);
  } else {
    await send(await freshTx([instruction], member), `executed tx ${transactionIndex}`);
  }
  log("Test complete — 0.01 SOL should have moved from vault to member 1.");
  await refreshState();
}

function wire(id: string, fn: () => Promise<void>) {
  $(id).addEventListener("click", async () => {
    try {
      await fn();
    } catch (e: any) {
      log(`ERROR: ${e?.message ?? e}`);
    }
  });
}

wire("connect", connect);
wire("refresh", refreshState);
wire("step1", step1Create);
wire("step2", step2Approve);
wire("step3", step3Execute);
window.addEventListener("error", (e) => {
  log(`page error: ${e.message}`);
});
refreshState().catch((e) => log(`initial state load failed: ${e?.message ?? e}`));
log("Ready. Make sure Phantom is on Devnet, then Connect.");
log(
  `wallet detected: ${(() => {
    const w = window as any;
    return w.phantom?.solana ? "Phantom (window.phantom.solana)" : w.solana ? "window.solana" : "none";
  })()}`
);
