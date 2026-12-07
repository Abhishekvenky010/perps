/**
 * End-to-end check of the exact path the web UI takes:
 *
 *   deposit -> place_perp_order (market) -> external cranker fills it
 *
 * It never calls process_request itself, so success proves the deployed crank
 * (keeper/cranker.ts) and the demo market maker are live.
 *
 *   RPC_URL=... npx tsx tests/devnet-ui-trade.ts
 */
import { readFileSync } from "node:fs";
import { LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
import { getOrCreateAssociatedTokenAccount, mintTo } from "@solana/spl-token";
import {
  anchor,
  BN,
  fetchPythPrice,
  loadEnv,
  loadOrCreateKeypair,
  pda,
  TOKEN_PROGRAM_ID,
  usdc,
} from "./lib";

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

const ok = (s: string) => console.log(`\n\x1b[36m▸ ${s}\x1b[0m`);

async function main() {
  const env = loadEnv();
  const { connection, payer, program } = env;
  const trader = loadOrCreateKeypair("keys/devnet-ui-trader.json");

  const px = await fetchPythPrice(connection, FEED);
  ok(`oracle $${px.price.toFixed(2)} (${Math.floor(Date.now() / 1000) - px.publishTime}s old)`);

  if ((await connection.getBalance(trader.publicKey)) < 0.5 * LAMPORTS_PER_SOL) {
    await anchor.web3.sendAndConfirmTransaction(
      connection,
      new anchor.web3.Transaction().add(
        anchor.web3.SystemProgram.transfer({
          fromPubkey: payer.publicKey,
          toPubkey: trader.publicKey,
          lamports: 1 * LAMPORTS_PER_SOL,
        })
      ),
      [payer]
    );
    console.log("  funded trader with 1 SOL");
  }

  const ataAccount = await getOrCreateAssociatedTokenAccount(
    connection,
    payer,
    QUOTE,
    trader.publicKey
  );
  const ata = ataAccount.address;
  if (Number(ataAccount.amount) < 1_000 * 1_000_000) {
    await mintTo(connection, payer, QUOTE, ata, payer, 5_000 * 1_000_000);
    console.log("  minted 5,000 USDC");
  }

  const userAccount = pda.userAccount(trader.publicKey);
  if (!(await connection.getAccountInfo(userAccount))) {
    await program.methods
      .depositCollateral(new BN(usdc(500)))
      .accounts({
        owner: trader.publicKey,
        userAccount,
        config: CONFIG,
        vault: VAULT,
        tokenMint: QUOTE,
        userAta: ata,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: anchor.utils.token.ASSOCIATED_PROGRAM_ID,
        systemProgram: anchor.web3.SystemProgram.programId,
      })
      .signers([trader])
      .rpc();
    console.log("  deposited 500 USDC");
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
    console.log("  created open orders");
  }

  const margin = 20;
  const leverage = 1.5;
  const size = (margin * leverage) / px.price;

  ok(`market long ${size.toFixed(4)} SOL with $${margin} margin (UI path)`);
  await program.methods
    .placePerpOrder(
      "SOL-PERP",
      new BN(Math.round(px.price * 1.005 * 1e9)),
      new BN(Math.round(size * 1e6)),
      { bid: {} } as any,
      { long: {} } as any,
      new BN(usdc(margin)),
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
      userPosition: pda.userPosition(trader.publicKey, MARKET),
      openOrdersAccount: openOrders,
      requestQueue: REQUEST_QUEUE,
      priceUpdate: FEED,
      systemProgram: anchor.web3.SystemProgram.programId,
    })
    .signers([trader])
    .rpc();
  console.log("  order queued");

  const positionPda = pda.userPosition(trader.publicKey, MARKET);
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    const info = await connection.getAccountInfo(positionPda);
    if (!info) continue;
    const pos = program.coder.accounts.decode("userPosition", info.data);
    if (Number(pos.quantity) !== 0) {
      const ua = program.coder.accounts.decode(
        "userAccount",
        (await connection.getAccountInfo(userAccount))!.data
      );
      console.log(
        `\n\x1b[32m✔ filled by crank\x1b[0m  qty ${(
          Number(pos.quantity) / 1e6
        ).toFixed(4)} SOL @ $${(Number(pos.avgEntryPrice) / 1e9).toFixed(
          2
        )}  margin $${(Number(pos.collateral) / 1e6).toFixed(2)}`
      );
      console.log(
        `  account: total $${(Number(ua.totalCollateral) / 1e6).toFixed(
          2
        )} available $${(Number(ua.availableCollateral) / 1e6).toFixed(2)} locked $${(
          Number(ua.lockedCollateral) / 1e6
        ).toFixed(2)}`
      );
      return;
    }
  }
  throw new Error("position never filled — is the cranker running?");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
