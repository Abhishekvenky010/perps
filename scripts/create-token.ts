/**
 * CLI version of the token studio (same transaction builder as the web app).
 * The wallet is the mint authority, payer and metadata update authority.
 *
 *   NAME="Studio Test" SYMBOL=TST SUPPLY=1000000 \
 *     npx tsx scripts/create-token.ts
 *
 * Env:
 *   NAME, SYMBOL, DECIMALS (6), SUPPLY (1_000_000), DESCRIPTION, IMAGE,
 *   METADATA_URI, REVOKE (1), RPC_URL, ANCHOR_WALLET
 *
 * To verify the metadata after the run:
 *   solana account <metadata> --url devnet
 */
import { readFileSync } from "node:fs";
import { Connection, Keypair, LAMPORTS_PER_SOL } from "@solana/web3.js";
import * as tokenLib from "../app/prime-frontend/lib/token.ts";
import type { TokenDraft } from "../app/prime-frontend/lib/token.ts";

// This file lives in the root package (ESM) while the app package is CJS, so
// unwrap the interop default instead of relying on named ESM re-exports.
const lib = ((tokenLib as any).default ?? tokenLib) as typeof tokenLib;
const { buildCreateTokenTransactions } = lib;

const RPC = process.env.RPC_URL ?? "https://api.devnet.solana.com";
const WALLET =
  process.env.ANCHOR_WALLET ?? `${process.env.HOME}/.config/solana/id.json`;

const draft: TokenDraft = {
  name: process.env.NAME ?? "Studio Test",
  symbol: process.env.SYMBOL ?? "TST",
  decimals: Number(process.env.DECIMALS ?? "6"),
  supply: Number(process.env.SUPPLY ?? "1000000"),
  description: process.env.DESCRIPTION,
  image: process.env.IMAGE,
  metadataUri: process.env.METADATA_URI,
  revokeMintAuthority: process.env.REVOKE !== "0",
};

async function main() {
  const payer = Keypair.fromSecretKey(
    Uint8Array.from(JSON.parse(readFileSync(WALLET, "utf8")))
  );
  const connection = new Connection(RPC, "confirmed");

  const balance = await connection.getBalance(payer.publicKey);
  console.log(`payer   ${payer.publicKey.toBase58()}`);
  console.log(`balance ${(balance / LAMPORTS_PER_SOL).toFixed(4)} SOL`);
  if (balance < 0.03 * LAMPORTS_PER_SOL) {
    throw new Error("need at least ~0.03 SOL for mint + metadata rent");
  }

  const built = await buildCreateTokenTransactions(
    connection,
    payer.publicKey,
    draft
  );
  const { blockhash, lastValidBlockHeight } =
    await connection.getLatestBlockhash("confirmed");

  for (const [i, tx] of built.transactions.entries()) {
    tx.feePayer = payer.publicKey;
    tx.recentBlockhash = blockhash;
    tx.sign(payer);
    // `sign` resets the signature list, so add the mint signature afterwards.
    if (i === 0) tx.partialSign(built.mint);
  }

  const signatures: string[] = [];
  for (const tx of built.transactions) {
    const sig = await connection.sendRawTransaction(tx.serialize(), {
      maxRetries: 3,
    });
    await connection.confirmTransaction(
      { signature: sig, blockhash, lastValidBlockHeight },
      "confirmed"
    );
    signatures.push(sig);
  }

  const info = await connection.getAccountInfo(built.metadata);
  console.log(`\nmint     ${built.mint.publicKey.toBase58()}`);
  console.log(`metadata ${built.metadata.toBase58()}`);
  console.log(`uri      ${built.uri}`);
  console.log(`metadata size ${info?.data.length ?? 0} bytes`);
  console.log(
    `txs      ${signatures.map((s) => `${s.slice(0, 10)}…`).join(", ")}`
  );
  console.log(
    `explorer https://explorer.solana.com/address/${built.mint.publicKey.toBase58()}?cluster=devnet`
  );
}

main().catch((e) => {
  console.error(e?.message ?? e);
  process.exit(1);
});
