/**
 * Seeds the control room with a realistic risk picture.
 *
 * - tops up the insurance fund so the bad-debt buffer is visible
 * - opens one 10x long and one 10x short from the demo wallets, which puts
 *   their liquidation prices a few percent from the mark
 *
 * This is demo scaffolding, not protocol logic. Run it after the crank bots:
 *
 *   npx tsx scripts/demo-stress.ts
 */
import { LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
import {
  getOrCreateAssociatedTokenAccount,
  mintTo,
} from "@solana/spl-token";
import {
  anchor,
  BN,
  fetchPythPrice,
  loadEnv,
  loadOrCreateKeypair,
  pda,
  TOKEN_PROGRAM_ID,
  usdc,
} from "../tests/lib";

import { readFileSync } from "node:fs";

const devnet = JSON.parse(
  readFileSync("app/prime-frontend/lib/devnet.json", "utf8")
);

const QUOTE = new PublicKey(devnet.quoteMint);
const BASE = new PublicKey(devnet.baseMint);
const MARKET = new PublicKey(devnet.market);
const FEED = new PublicKey(devnet.feedAccount);
const CONFIG = new PublicKey(devnet.config);
const VAULT = new PublicKey(devnet.vault);
const REQUEST_QUEUE = new PublicKey(devnet.requestQueue);
const INSURANCE = new PublicKey(devnet.insuranceFund);

const MARGIN = 50; // USDC per demo position
const LEVERAGE = 10;
const INSURANCE_SEED = 10_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function ensureFunded(
  env: ReturnType<typeof loadEnv>,
  trader: ReturnType<typeof loadOrCreateKeypair>
) {
  const { connection, payer, program } = env;
  if ((await connection.getBalance(trader.publicKey)) < 0.2 * LAMPORTS_PER_SOL) {
    await anchor.web3.sendAndConfirmTransaction(
      connection,
      new anchor.web3.Transaction().add(
        anchor.web3.SystemProgram.transfer({
          fromPubkey: payer.publicKey,
          toPubkey: trader.publicKey,
          lamports: 0.5 * LAMPORTS_PER_SOL,
        })
      ),
      [payer]
    );
  }

  const ataAccount = await getOrCreateAssociatedTokenAccount(
    connection,
    payer,
    QUOTE,
    trader.publicKey
  );
  if (Number(ataAccount.amount) < 200 * 1_000_000) {
    await mintTo(connection, payer, QUOTE, ataAccount.address, payer, 1_000 * 1_000_000);
  }

  const userAccount = pda.userAccount(trader.publicKey);
  const uaInfo = await connection.getAccountInfo(userAccount);
  if (!uaInfo) {
    await program.methods
      .depositCollateral(new BN(usdc(250)))
      .accounts({
        owner: trader.publicKey,
        userAccount,
        config: CONFIG,
        vault: VAULT,
        tokenMint: QUOTE,
        userAta: ataAccount.address,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: anchor.utils.token.ASSOCIATED_PROGRAM_ID,
        systemProgram: anchor.web3.SystemProgram.programId,
      })
      .signers([trader])
      .rpc();
  }

  const openOrders = pda.openOrders(trader.publicKey, MARKET);
  if (!(await connection.getAccountInfo(openOrders))) {
    await program.methods
      .createOpenOrdersAccount()
      .accounts({
        signer: trader.publicKey,
        openOrdersAccount: openOrders,
        market: MARKET,
        systemProgram: anchor.web3.SystemProgram.programId,
      })
      .signers([trader])
      .rpc();
  }

  return { ata: ataAccount.address, userAccount, openOrders };
}

async function closeIfOpen(
  env: ReturnType<typeof loadEnv>,
  trader: ReturnType<typeof loadOrCreateKeypair>,
  userAccount: PublicKey,
  position: PublicKey
) {
  const { connection, program } = env;
  const info = await connection.getAccountInfo(position);
  if (!info) return;
  const pos = program.coder.accounts.decode("userPosition", info.data);
  if (Number(pos.quantity) === 0) return;

  await program.methods
    .closePosition()
    .accounts({
      owner: trader.publicKey,
      userAccount,
      userPosition: position,
      market: MARKET,
      baseMint: BASE,
      config: CONFIG,
      quoteMint: QUOTE,
      priceUpdate: FEED,
    })
    .signers([trader])
    .rpc();
  console.log("  closed the previous position");
  await sleep(3000);
}

async function openDemo(
  env: ReturnType<typeof loadEnv>,
  trader: ReturnType<typeof loadOrCreateKeypair>,
  side: "long" | "short"
) {
  const { connection, program } = env;
  const px = await fetchPythPrice(connection, FEED);
  const { userAccount, openOrders } = await ensureFunded(env, trader);
  const position = pda.userPosition(trader.publicKey, MARKET);
  await closeIfOpen(env, trader, userAccount, position);

  const size = (MARGIN * LEVERAGE * 0.98) / px.price;
  const limit =
    side === "long" ? px.price * 1.005 : px.price * 0.995;

  await program.methods
    .placePerpOrder(
      "SOL-PERP",
      new BN(Math.round(limit * 1e9)),
      new BN(Math.round(size * 1e6)),
      { [side === "long" ? "bid" : "ask"]: {} } as any,
      { [side]: {} } as any,
      new BN(usdc(MARGIN)),
      { marketOrder: {} } as any,
      new BN(Math.floor(Math.random() * 1e9))
    )
    .accounts({
      owner: trader.publicKey,
      config: CONFIG,
      quoteMint: QUOTE,
      baseMint: BASE,
      market: MARKET,
      userAccount,
      userPosition: position,
      openOrdersAccount: openOrders,
      requestQueue: REQUEST_QUEUE,
      priceUpdate: FEED,
      systemProgram: anchor.web3.SystemProgram.programId,
    })
    .signers([trader])
    .rpc();

  for (let i = 0; i < 20; i++) {
    await sleep(1500);
    const info = await connection.getAccountInfo(position);
    if (!info) continue;
    const pos = program.coder.accounts.decode("userPosition", info.data);
    if (Number(pos.quantity) !== 0) {
      console.log(
        `  ${side} filled: ${(Number(pos.quantity) / 1e6).toFixed(
          3
        )} SOL @ $${(Number(pos.avgEntryPrice) / 1e9).toFixed(2)}`
      );
      return;
    }
  }
  throw new Error(`${side} never filled — is the cranker running?`);
}

async function main() {
  const env = loadEnv();
  const { connection, payer } = env;

  console.log("insurance fund");
  const info = await connection.getTokenAccountBalance(INSURANCE).catch(() => null);
  const current = info ? Number(info.value.amount) / 1e6 : 0;
  if (current < INSURANCE_SEED / 2) {
    await mintTo(
      connection,
      payer,
      QUOTE,
      INSURANCE,
      payer,
      INSURANCE_SEED * 1_000_000
    );
    console.log(`  minted ${INSURANCE_SEED} test USDC`);
  } else {
    console.log(`  already funded: $${current.toLocaleString()}`);
  }

  console.log("demo long (10x)");
  await openDemo(env, loadOrCreateKeypair("keys/devnet-lib-trader.json"), "long");

  console.log("demo short (10x)");
  await openDemo(env, loadOrCreateKeypair("keys/devnet-ui-trader.json"), "short");

  console.log("\nstress lab seeded");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
