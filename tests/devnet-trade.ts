/**
 * Full trade lifecycle against the **devnet** deployment, priced by a real
 * Pyth price-feed account maintained by keeper/pyth-keeper.ts.
 *
 *   RPC_URL=https://api.devnet.solana.com npx tsx tests/devnet-trade.ts
 */
import { readFileSync } from "node:fs";
import { strict as assert } from "node:assert";
import { LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
import {
  anchor,
  atA,
  BN,
  createMint6,
  fetchPythPrice,
  fmtPrice,
  fmtUsd,
  loadEnv,
  loadOrCreateKeypair,
  mint,
  pda,
  TOKEN_PROGRAM_ID,
  usdc,
} from "./lib";

const devnet = JSON.parse(
  readFileSync("app/prime-frontend/lib/devnet.json", "utf8")
);

const ok = (s: string) => console.log(`\n\x1b[36m▸ ${s}\x1b[0m`);

async function main() {
  const env = loadEnv();
  const { connection, payer, program } = env;

  const quoteMint = new PublicKey(devnet.quoteMint);
  const baseMint = new PublicKey(devnet.baseMint);
  const market = new PublicKey(devnet.market);
  const feedAccount = new PublicKey(devnet.feedAccount);

  const px = await fetchPythPrice(connection, feedAccount);
  const age = Math.floor(Date.now() / 1000) - px.publishTime;
  console.log(
    `oracle: $${px.price.toFixed(2)}  conf $${px.conf.toFixed(
      2
    )}  age ${age}s  account ${feedAccount.toBase58()}`
  );
  if (age > 55) throw new Error("price feed is stale — is the keeper running?");

  const traders = [
    { label: "maker", kp: loadOrCreateKeypair("keys/devnet-maker.json") },
    { label: "taker", kp: loadOrCreateKeypair("keys/devnet-taker.json") },
  ];

  ok("fund + mint test USDC");
  for (const t of traders) {
    const bal = await connection.getBalance(t.kp.publicKey);
    if (bal < 0.5 * LAMPORTS_PER_SOL) {
      const sig = await anchor.web3.sendAndConfirmTransaction(
        connection,
        new anchor.web3.Transaction().add(
          anchor.web3.SystemProgram.transfer({
            fromPubkey: payer.publicKey,
            toPubkey: t.kp.publicKey,
            lamports: 1 * LAMPORTS_PER_SOL,
          })
        ),
        [payer]
      );
      console.log(`  funded ${t.label} (${sig.slice(0, 8)}…)`);
    }
  }

  const accounts: Record<string, any> = {};
  for (const t of traders) {
    const ata = await atA(env, quoteMint, t.kp.publicKey, payer);
    await mint(env, quoteMint, ata, usdc(10_000));
    const openOrders = pda.openOrders(t.kp.publicKey, market);
    if (!(await connection.getAccountInfo(openOrders))) {
      await program.methods
        .createOpenOrdersAccount()
        .accounts({
          signer: t.kp.publicKey,
          openOrdersAccount: openOrders,
          market,
          systemProgram: anchor.web3.SystemProgram.programId,
        })
        .signers([t.kp])
        .rpc();
    }
    accounts[t.label] = {
      ata,
      openOrders,
      userAccount: pda.userAccount(t.kp.publicKey),
      userPosition: pda.userPosition(t.kp.publicKey, market),
    };
  }

  const existing = await connection.getAccountInfo(accounts.maker.userAccount);
  if (!existing) {
    for (const t of traders) {
      await program.methods
        .depositCollateral(new BN(usdc(1_000)))
        .accounts({
          owner: t.kp.publicKey,
          userAccount: accounts[t.label].userAccount,
          config: new PublicKey(devnet.config),
          vault: new PublicKey(devnet.vault),
          tokenMint: quoteMint,
          userAta: accounts[t.label].ata,
          tokenProgram: TOKEN_PROGRAM_ID,
          associatedTokenProgram: anchor.utils.token.ASSOCIATED_PROGRAM_ID,
          systemProgram: anchor.web3.SystemProgram.programId,
        })
        .signers([t.kp])
        .rpc();
    }
  }
  console.log("  deposited 1,000 USDC each");

  const place = async (
    t: (typeof traders)[number],
    side: "bid" | "ask",
    position: "long" | "short",
    orderType: "marketOrder" | "limitOrder",
    limit: number,
    qty: number,
    margin: number
  ) => {
    await program.methods
      .placePerpOrder(
        "SOL-PERP",
        new BN(Math.round(limit * 1e9)),
        new BN(Math.round(qty * 1e6)),
        { [side]: {} } as any,
        { [position]: {} } as any,
        new BN(usdc(margin)),
        { [orderType]: {} } as any,
        new BN(Math.floor(Math.random() * 1e9))
      )
      .accounts({
        owner: t.kp.publicKey,
        config: new PublicKey(devnet.config),
        quoteMint,
        baseMint,
        market,
        userAccount: accounts[t.label].userAccount,
        userPosition: accounts[t.label].userPosition,
        openOrdersAccount: accounts[t.label].openOrders,
        requestQueue: new PublicKey(devnet.requestQueue),
        priceUpdate: feedAccount,
        systemProgram: anchor.web3.SystemProgram.programId,
      })
      .signers([t.kp])
      .rpc();
  };

  const crank = async (t: (typeof traders)[number]) => {
    await program.methods
      .processRequest("SOL-PERP")
      .accounts({
        signer: payer.publicKey,
        config: new PublicKey(devnet.config),
        baseMint,
        quoteMint,
        market,
        requestQueue: new PublicKey(devnet.requestQueue),
        eventQueue: new PublicKey(devnet.eventQueue),
        bids: new PublicKey(devnet.bids),
        asks: new PublicKey(devnet.asks),
        openOrdersAccount: accounts[t.label].openOrders,
        priceUpdate: feedAccount,
      })
      .signers([payer])
      .rpc();
  };

  const consume = async () => {
    const remaining = traders.flatMap((t) => {
      const a = accounts[t.label];
      return [
        { pubkey: a.userAccount, isWritable: true, isSigner: false },
        { pubkey: a.userPosition, isWritable: true, isSigner: false },
        { pubkey: a.openOrders, isWritable: true, isSigner: false },
      ];
    });
    await program.methods
      .consumeEvents(new BN(16))
      .accounts({
        cranker: payer.publicKey,
        config: pda.config(),
        market,
        eventQueue: new PublicKey(devnet.eventQueue),
        baseMint,
        quoteMint,
      })
      .remainingAccounts(remaining)
      .signers([payer])
      .rpc();
  };

  const at = Math.floor(px.price) + 1;
  ok(`maker: short 1 SOL limit @ $${at}`);
  await place(traders[0], "ask", "short", "limitOrder", at, 1, 20);
  await crank(traders[0]);

  ok("taker: long 1 SOL at market");
  await place(traders[1], "bid", "long", "marketOrder", at + 5, 1, 20);
  await crank(traders[1]);
  await consume();

  for (const t of traders) {
    const pos = await program.account.userPosition.fetch(
      accounts[t.label].userPosition
    );
    console.log(
      `  ${t.label}: qty ${Number(pos.quantity) / 1e6} SOL @ ${
        pos.quantity !== 0 ? fmtPrice(pos.avgEntryPrice) : "-"
      } entry, margin ${fmtUsd(pos.collateral)}`
    );
  }

  const makerPos = await program.account.userPosition.fetch(
    accounts.maker.userPosition
  );
  const takerPos = await program.account.userPosition.fetch(
    accounts.taker.userPosition
  );
  assert.equal(Number(makerPos.quantity), -1_000_000);
  assert.equal(Number(takerPos.quantity), 1_000_000);

  console.log("\n\x1b[32m✔ devnet trade settled against live Pyth price\x1b[0m");
  console.log("  market:", market.toBase58());
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
