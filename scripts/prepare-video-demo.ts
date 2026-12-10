/**
 * Stages the complete demo workflow on devnet so it can be screen-recorded
 * in one take (see DEMO_SCRIPT.md):
 *
 *   1. Create a new token (PRDX) — same txs Token Studio sends, wallet-signed
 *   2. List it order-book priced (zero feed, 2x sandbox) in Market Studio terms
 *   3. Seed both sides on the Maker Desk terms (ask 1.10 / bid 0.90)
 *   4. Trader goes LONG PRDX-PERP (first cross sets the mark)
 *   5. Trader goes LONG SOL-PERP (Pyth market order)
 *
 * Everything is real devnet state afterwards: open the terminal with the
 * video trader wallet (keys/devnet-video-trader.json, base64 export written
 * next to it for Phantom import) and both positions are live.
 *
 *   INTERVAL_MS=0 npx tsx keeper/pyth-keeper.ts   # one fresh Pyth post
 *   npx tsx scripts/prepare-video-demo.ts
 */
import { Keypair, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { getAccount } from "@solana/spl-token";
import { writeFileSync } from "node:fs";
import {
  anchor,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  atA,
  BN,
  loadEnv,
  loadOrCreateKeypair,
  mint,
  pda,
  price,
  TOKEN_PROGRAM_ID,
  usdc,
} from "../tests/lib";
import devnet from "../app/prime-frontend/lib/devnet.json";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ok = (s: string) => console.log(`\x1b[32m✔\x1b[0m ${s}`);
const info = (s: string) => console.log(`  ${s}`);

async function send(run: () => Promise<string>): Promise<string> {
  let last: unknown;
  for (let i = 0; i < 6; i++) {
    try {
      return await run();
    } catch (e: any) {
      last = e;
      const m = String(e?.message ?? e);
      if (!/Blockhash|blockhash|429|rate|timed out|timeout|ECONN|fetch failed|Simulation failed/i.test(m)) throw e;
      await sleep(2_000 * (i + 1));
    }
  }
  throw last;
}

async function main() {
  const env = loadEnv();
  const { connection, program, payer } = env;
  const cfg: any = await program.account.globalConfig.fetch(pda.config());
  const quoteMint = cfg.vaultMint as PublicKey;
  const vault = pda.vault();
  const summary: Record<string, unknown> = {};

  // ---------- wallets ----------
  const traderKp = loadOrCreateKeypair("keys/devnet-video-trader.json");
  writeFileSync(
    "keys/devnet-video-trader.b58",
    Buffer.from(traderKp.secretKey).toString("base64") + "\n"
  );
  const trader = { kp: traderKp, label: "video-trader" };
  const creator = { kp: payer, label: "creator" };
  if ((await connection.getBalance(traderKp.publicKey)) < 500_000_000) {
    await send(() =>
      anchor.web3.sendAndConfirmTransaction(
        connection,
        new Transaction().add(
          SystemProgram.transfer({
            fromPubkey: payer.publicKey,
            toPubkey: traderKp.publicKey,
            lamports: 2_000_000_000,
          })
        ),
        [payer]
      )
    );
    info(`funded trader ${traderKp.publicKey.toBase58()} with 2 SOL`);
  }

  const accounts: Record<string, any> = {};
  const onboard = async (w: { kp: Keypair; label: string }) => {
    const ata = await atA(env, quoteMint, w.kp.publicKey);
    await mint(env, quoteMint, ata, usdc(20_000));
    const userAccount = pda.userAccount(w.kp.publicKey);
    const acc: any = await program.account.userAccount
      .fetchNullable(userAccount)
      .catch(() => null);
    if (!acc) {
      await send(() =>
        program.methods
          .depositCollateral(new BN(usdc(1_000)))
          .accounts({
            owner: w.kp.publicKey,
            userAccount,
            config: pda.config(),
            vault,
            tokenMint: quoteMint,
            userAta: ata,
            tokenProgram: TOKEN_PROGRAM_ID,
            associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
            systemProgram: anchor.web3.SystemProgram.programId,
          })
          .signers([w.kp])
          .rpc()
      );
      info(`${w.label} deposited 1,000 USDC`);
    }
    accounts[w.label] = { ata, userAccount };
  };
  await onboard(creator);
  await onboard(trader);
  ok("creator + trader funded and deposited");

  const ensureOpenOrders = async (w: { kp: Keypair; label: string }, market: PublicKey) => {
    const oo = pda.openOrders(w.kp.publicKey, market);
    if (!(await connection.getAccountInfo(oo))) {
      await send(() =>
        program.methods
          .createOpenOrdersAccount()
          .accounts({
            signer: w.kp.publicKey,
            openOrdersAccount: oo,
            market,
            systemProgram: anchor.web3.SystemProgram.programId,
          })
          .signers([w.kp])
          .rpc()
      );
    }
    return oo;
  };

  // ---------- 1. create the token (Token Studio txs) ----------
  const tokenLib: any = await import("../app/prime-frontend/lib/token");
  const built = await tokenLib.buildCreateTokenTransactions(connection, payer.publicKey, {
    name: "Paradox Coin",
    symbol: "PRDX",
    decimals: 6,
    supply: 1_000_000_000,
    description: "Paradoxical demo token",
    revokeMintAuthority: true,
  });
  // The browser wallet sets itself as fee payer; do the same here (the mint
  // keypair is only a co-signer for createAccount).
  built.transactions.forEach((tx) => {
    tx.feePayer = payer.publicKey;
  });
  const sig1 = await send(async () => {
    const sig = await anchor.web3.sendAndConfirmTransaction(connection, built.transactions[0], [
      built.mint,
      payer,
    ]);
    return sig;
  });
  const sig2 = await send(async () => {
    return anchor.web3.sendAndConfirmTransaction(connection, built.transactions[1], [payer]);
  });
  const baseMint = built.mint.publicKey;
  ok(`created PRDX token ${baseMint.toBase58()} (tx ${sig1.slice(0, 8)}…, metadata ${sig2.slice(0, 8)}…)`);
  summary.tokenMint = baseMint.toBase58();

  // ---------- 2. list PRDX-PERP order-book priced ----------
  const prdxMarket = pda.market(baseMint, quoteMint);
  const prdxReq = pda.requestQueue(prdxMarket);
  const prdxEvents = pda.eventQueue(prdxMarket);
  const prdxBids = pda.bids(prdxMarket);
  const prdxAsks = pda.asks(prdxMarket);
  await send(() =>
    program.methods
      .initializeMarket(
        "PRDX-PERP",
        PublicKey.default,
        new BN(0),
        new BN(10_000),
        new BN(5_000),
        new BN(500),
        baseMint,
        quoteMint,
        new BN(1),
        new BN(1),
        new BN(20_000),
        new BN(2_000),
        new BN(250_000_000_000), // $250k open-interest cap
        new BN(25_000_000_000) // $25k per-trader cap
      )
      .accounts({
        signer: payer.publicKey,
        market: prdxMarket,
        config: pda.config(),
        baseMint,
        quoteMint,
        requestQueue: prdxReq,
        eventQueue: prdxEvents,
        bids: prdxBids,
        asks: prdxAsks,
        systemProgram: anchor.web3.SystemProgram.programId,
      })
      .rpc()
  );
  ok(`listed PRDX-PERP ${prdxMarket.toBase58()} (zero feed, 2x, 20% breaker)`);
  summary.prdxMarket = prdxMarket.toBase58();
  await ensureOpenOrders(creator, prdxMarket);
  await ensureOpenOrders(trader, prdxMarket);

  const crankPrdx = async (w: { kp: Keypair; label: string }) => {
    await send(() =>
      program.methods
        .processRequest("PRDX-PERP")
        .accounts({
          signer: payer.publicKey,
          config: pda.config(),
          baseMint,
          quoteMint,
          market: prdxMarket,
          requestQueue: prdxReq,
          eventQueue: prdxEvents,
          bids: prdxBids,
          asks: prdxAsks,
          openOrdersAccount: pda.openOrders(w.kp.publicKey, prdxMarket),
          priceUpdate: prdxMarket,
        })
        .rpc()
    );
  };
  const consumePrdx = async () => {
    const remaining = [creator, trader].flatMap((w) => [
      { pubkey: accounts[w.label].userAccount, isWritable: true, isSigner: false },
      { pubkey: pda.userPosition(w.kp.publicKey, prdxMarket), isWritable: true, isSigner: false },
      { pubkey: pda.openOrders(w.kp.publicKey, prdxMarket), isWritable: true, isSigner: false },
    ]);
    await send(() =>
      program.methods
        .consumeEvents(new BN(16))
        .accounts({ cranker: payer.publicKey, config: pda.config(), market: prdxMarket, eventQueue: prdxEvents, baseMint, quoteMint })
        .remainingAccounts(remaining)
        .rpc()
    );
  };
  const placePrdx = async (
    w: { kp: Keypair; label: string },
    side: "bid" | "ask",
    limit: number,
    qty: number,
    margin: number
  ) =>
    send(() =>
      program.methods
        .placePerpOrder(
          "PRDX-PERP",
          new BN(price(limit)),
          new BN(Math.round(qty * 1e6)),
          { [side]: {} } as any,
          { [side === "bid" ? "long" : "short"]: {} } as any,
          new BN(usdc(margin)),
          { limitOrder: {} } as any,
          new BN(Math.floor(Math.random() * 1e9))
        )
        .accounts({
          owner: w.kp.publicKey,
          config: pda.config(),
          quoteMint,
          baseMint,
          market: prdxMarket,
          userAccount: accounts[w.label].userAccount,
          userPosition: pda.userPosition(w.kp.publicKey, prdxMarket),
          openOrdersAccount: pda.openOrders(w.kp.publicKey, prdxMarket),
          requestQueue: prdxReq,
          priceUpdate: prdxMarket,
          systemProgram: anchor.web3.SystemProgram.programId,
        })
        .signers([w.kp])
        .rpc()
    );

  // ---------- 3. seed liquidity (Maker Desk terms) ----------
  await placePrdx(creator, "ask", 1.1, 100, 60);
  await crankPrdx(creator);
  await placePrdx(creator, "bid", 0.9, 100, 50);
  await crankPrdx(creator);
  await consumePrdx();
  ok("seeded creator quotes: ask $1.10 / bid $0.90");

  // ---------- 4. trader long PRDX (first cross sets the mark) ----------
  await placePrdx(trader, "bid", 1.1, 50, 30);
  await crankPrdx(trader);
  await consumePrdx();
  const prdxPos: any = await program.account.userPosition.fetch(
    pda.userPosition(traderKp.publicKey, prdxMarket)
  );
  const prdxMkt: any = await program.account.market.fetch(prdxMarket);
  info(
    `PRDX position: ${Number(prdxPos.quantity) / 1e6} PRDX @ $${Number(prdxPos.avgEntryPrice) / 1e9} · mark $${Number(prdxMkt.lastPrice) / 1e9}`
  );
  if (Number(prdxPos.quantity) !== 50_000_000) throw new Error("PRDX long did not fill");
  ok("LONG PRDX-PERP filled — first trade set the mark at $1.10");

  // ---------- 5. trader long SOL-PERP (Pyth market order) ----------
  const SOL_MARKET = new PublicKey(devnet.market);
  const SOL_BASE = new PublicKey(devnet.baseMint);
  const SOL_FEED = new PublicKey(devnet.feedAccount);
  await ensureOpenOrders(trader, SOL_MARKET);
  const traderOoSol = pda.openOrders(traderKp.publicKey, SOL_MARKET);
  const feedInfo = await connection.getAccountInfo(SOL_FEED);
  if (!feedInfo) throw new Error("SOL Pyth feed account missing — run the pyth keeper first");
  const solPriceRaw = feedInfo.data.readBigInt64LE(73);
  const solExp = feedInfo.data.readInt32LE(89);
  const solPublish = Number(feedInfo.data.readBigInt64LE(93));
  const solPrice = Number(solPriceRaw) / 10 ** Math.abs(solExp);
  const age = Math.floor(Date.now() / 1000) - solPublish;
  info(`SOL Pyth $${solPrice.toFixed(2)} (${age}s old)`);
  if (age > 55) throw new Error(`SOL feed stale (${age}s) — run INTERVAL_MS=0 npx tsx keeper/pyth-keeper.ts first`);

  const solMargin = 50;
  const solLev = 3;
  const solQty = (solMargin * solLev * 0.98) / solPrice;
  await send(() =>
    program.methods
      .placePerpOrder(
        "SOL-PERP",
        new BN(price(solPrice * 1.005)),
        new BN(Math.round(solQty * 1e6)),
        { bid: {} } as any,
        { long: {} } as any,
        new BN(usdc(solMargin)),
        { marketOrder: {} } as any,
        new BN(Math.floor(Math.random() * 1e9))
      )
      .accounts({
        owner: traderKp.publicKey,
        config: pda.config(),
        quoteMint,
        baseMint: SOL_BASE,
        market: SOL_MARKET,
        userAccount: accounts["video-trader"].userAccount,
        userPosition: pda.userPosition(traderKp.publicKey, SOL_MARKET),
        openOrdersAccount: traderOoSol,
        requestQueue: pda.requestQueue(SOL_MARKET),
        priceUpdate: SOL_FEED,
        systemProgram: anchor.web3.SystemProgram.programId,
      })
      .signers([traderKp])
      .rpc()
  );
  info(`SOL market long queued: ${solQty.toFixed(3)} SOL @ $${solPrice.toFixed(2)}`);

  // crank + settle SOL (makers are the seed wallets from earlier seeding)
  await send(() =>
    program.methods
      .processRequest("SOL-PERP")
      .accounts({
        signer: payer.publicKey,
        config: pda.config(),
        baseMint: SOL_BASE,
        quoteMint,
        market: SOL_MARKET,
        requestQueue: pda.requestQueue(SOL_MARKET),
        eventQueue: pda.eventQueue(SOL_MARKET),
        bids: pda.bids(SOL_MARKET),
        asks: pda.asks(SOL_MARKET),
        openOrdersAccount: traderOoSol,
        priceUpdate: SOL_FEED,
      })
      .rpc()
  );
  for (let i = 0; i < 6; i++) {
    try {
      await send(() =>
        program.methods
          .processRequest("SOL-PERP")
          .accounts({
            signer: payer.publicKey,
            config: pda.config(),
            baseMint: SOL_BASE,
            quoteMint,
            market: SOL_MARKET,
            requestQueue: pda.requestQueue(SOL_MARKET),
            eventQueue: pda.eventQueue(SOL_MARKET),
            bids: pda.bids(SOL_MARKET),
            asks: pda.asks(SOL_MARKET),
            openOrdersAccount: traderOoSol,
            priceUpdate: SOL_FEED,
          })
          .rpc()
      );
    } catch {
      break;
    }
  }
  const mm2 = loadOrCreateKeypair("keys/devnet-mm2.json");
  const mm1 = loadOrCreateKeypair("keys/devnet-mm.json");
  const solRemaining = [traderKp.publicKey, mm2.publicKey, mm1.publicKey].flatMap((pk) => [
    { pubkey: pda.userAccount(pk), isWritable: true, isSigner: false },
    { pubkey: pda.userPosition(pk, SOL_MARKET), isWritable: true, isSigner: false },
    { pubkey: pda.openOrders(pk, SOL_MARKET), isWritable: true, isSigner: false },
  ]);
  await send(() =>
    program.methods
      .consumeEvents(new BN(16))
      .accounts({
        cranker: payer.publicKey,
        config: pda.config(),
        market: SOL_MARKET,
        eventQueue: pda.eventQueue(SOL_MARKET),
        baseMint: SOL_BASE,
        quoteMint,
      })
      .remainingAccounts(solRemaining)
      .rpc()
  );
  const solPos: any = await program.account.userPosition.fetch(
    pda.userPosition(traderKp.publicKey, SOL_MARKET)
  );
  info(
    `SOL position: ${Number(solPos.quantity) / 1e6} SOL @ $${(Number(solPos.avgEntryPrice) / 1e9).toFixed(2)}`
  );
  if (Number(solPos.quantity) <= 0) throw new Error("SOL long did not fill — check book depth/keeper");
  ok("LONG SOL-PERP filled via Pyth market order");

  summary.solMarket = SOL_MARKET.toBase58();
  summary.trader = traderKp.publicKey.toBase58();
  summary.prdxPosition = Number(prdxPos.quantity) / 1e6;
  summary.solPosition = Number(solPos.quantity) / 1e6;
  writeFileSync("keys/video-demo.json", JSON.stringify(summary, null, 2));
  console.log("\n" + JSON.stringify(summary, null, 2));
  console.log("\n\x1b[32m✔ demo staged: PRDX created+listed+seeded+long, SOL long live\x1b[0m");
  console.log("  trader wallet export (Phantom import): keys/devnet-video-trader.b58");
  void getAccount;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
