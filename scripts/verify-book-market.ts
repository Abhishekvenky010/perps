/**
 * End-to-end proof for an app-created token with no Pyth feed.
 *
 * The token is minted here the same way Token Studio mints one in the browser:
 * the wallet is the mint authority and there is no AMM. The market is listed
 * with a zero oracle feed, which forces the Pre-Market Sandbox profile on-chain
 * (2x cap, circuit breaker always on). Price discovery is the order book:
 *
 *   1. creator/bidder rest both sides (0.90 bid / 1.10 ask)
 *   2. a taker crosses the ask -> the print becomes `market.last_price`
 *   3. a >20% print inside one minute is rejected by the breaker
 *   4. the mark is walked down with real fills, then the permissionless
 *      liquidator settles the long at the last traded price
 *
 * Runs against whatever RPC_URL resolves to (.env, e.g. Helius devnet) or a
 * local validator:
 *
 *   npx tsx scripts/verify-book-market.ts
 *   RPC_URL=http://127.0.0.1:8899 npx tsx scripts/verify-book-market.ts
 */
import { Keypair, PublicKey } from "@solana/web3.js";
import { getAccount } from "@solana/spl-token";
import {
  anchor,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  atA,
  BN,
  createMint6,
  loadEnv,
  mint,
  pda,
  price,
  TOKEN_PROGRAM_ID,
  usdc,
} from "../tests/lib";

const PAIR = "APP-PERP";
const BREAKER_BPS = 2_000; // 20% in one minute
const INITIAL_BPS = 5_000; // 2x
const MAINT_BPS = 500; // 5%
const QTY = 5; // base units per clip
const MARGIN = 2.75; // USDC: 5 units at the $1.10 mark / 2x

const ok = (s: string) => console.log(`\x1b[32m✔\x1b[0m ${s}`);
const info = (s: string) => console.log(`  ${s}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Public/Helius RPCs occasionally serve a stale blockhash; retry sends. */
async function send(run: () => Promise<string>): Promise<string> {
  let last: unknown;
  for (let i = 0; i < 6; i++) {
    try {
      return await run();
    } catch (e: any) {
      last = e;
      const m = String(e?.message ?? e);
      if (
        !/Blockhash|blockhash|429|rate|timed out|timeout|ECONN|fetch failed|Simulation failed/i.test(
          m
        )
      )
        throw e;
      await sleep(2_000 * (i + 1));
    }
  }
  throw last;
}

async function main() {
  const env = loadEnv();
  const { connection, program, payer } = env;

  // --- 1. the token a user created in Token Studio -------------------------
  const baseMint = await createMint6(env, payer.publicKey, Keypair.generate());
  info(`app-created mint ${baseMint.toBase58()}`);
  info("no Pyth feed exists for this mint; listing will use the order book");

  const config = pda.config();
  const cfg: any = await program.account.globalConfig.fetch(config);
  const quoteMint = cfg.vaultMint as PublicKey;
  const vault = pda.vault();
  const insuranceFund = pda.insuranceFund();

  const market = pda.market(baseMint, quoteMint);
  const requestQueue = pda.requestQueue(market);
  const eventQueue = pda.eventQueue(market);
  const bids = pda.bids(market);
  const asks = pda.asks(market);

  // --- 2. list the market with zero feed ----------------------------------
  await send(() =>
      program.methods
    .initializeMarket(
      PAIR,
      PublicKey.default, // <- no oracle: the book is the mark
      new BN(0),
      new BN(10_000),
      new BN(INITIAL_BPS),
      new BN(MAINT_BPS),
      baseMint,
      quoteMint,
      new BN(1),
      new BN(1),
      new BN(20_000), // 2x hard cap
      new BN(BREAKER_BPS),
      new BN(250_000_000_000), // $250k open-interest cap
      new BN(25_000_000_000) // $25k per-trader cap
    )
    .accounts({
      signer: payer.publicKey,
      market,
      config,
      baseMint,
      quoteMint,
      requestQueue,
      eventQueue,
      bids,
      asks,
      systemProgram: anchor.web3.SystemProgram.programId,
    })
    .rpc());

  const listed: any = await program.account.market.fetch(market);
  info(
    `listed ${listed.pair} · feed ${listed.oraclePriceFeed
      .toBase58()
      .slice(0, 6)}… · cap ${Number(listed.maxLeverageBps) / 10_000}x · breaker ${Number(
      listed.circuitBreakerBps
    )} bps`
  );

  // --- 3. onboard the creator, trader, mover, bidder and liquidator ------
  // 0.3 SOL per wallet covers account rents + fees on devnet; on a local
  // validator the payer is airdrop-rich either way.
  const trader = async (label: string) => {
    const kp = Keypair.generate();
    const tx = new anchor.web3.Transaction().add(
      anchor.web3.SystemProgram.transfer({
        fromPubkey: payer.publicKey,
        toPubkey: kp.publicKey,
        lamports: 300_000_000,
      })
    );
    await anchor.web3.sendAndConfirmTransaction(connection, tx, [payer]);
    return { kp, label };
  };
  const maker = await trader("creator");
  const bidder = await trader("bidder");
  const taker = await trader("trader");
  const mover = await trader("price-mover");
  const keeper = await trader("liquidator");
  const everyone = [maker, bidder, taker, mover, keeper];

  const accounts: Record<string, any> = {};
  for (const t of everyone) {
    const ata = await atA(env, quoteMint, t.kp.publicKey);
    await mint(env, quoteMint, ata, usdc(10_000));
    const userAccount = pda.userAccount(t.kp.publicKey);
    const userPosition = pda.userPosition(t.kp.publicKey, market);
    const openOrders = pda.openOrders(t.kp.publicKey, market);

    await send(() =>
      program.methods
      .createOpenOrdersAccount()
      .accounts({
        signer: t.kp.publicKey,
        openOrdersAccount: openOrders,
        market,
        systemProgram: anchor.web3.SystemProgram.programId,
      })
      .signers([t.kp])
      .rpc());

    await send(() =>
      program.methods
      .depositCollateral(new BN(usdc(1_000)))
      .accounts({
        owner: t.kp.publicKey,
        userAccount,
        config,
        vault,
        tokenMint: quoteMint,
        userAta: ata,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: anchor.web3.SystemProgram.programId,
      })
      .signers([t.kp])
      .rpc());

    accounts[t.label] = { ata, userAccount, userPosition, openOrders };
  }
  ok("onboarded creator, bidder, trader, price mover and liquidator");

  const place = async (
    t: (typeof maker),
    side: "bid" | "ask",
    position: "long" | "short",
    limit: number,
    margin = MARGIN,
    orderType: "limitOrder" | "marketOrder" = "limitOrder"
  ) => {
    await send(() =>
      program.methods
      .placePerpOrder(
        PAIR,
        new BN(price(limit)),
        new BN(Math.round(QTY * 1e6)),
        { [side]: {} } as any,
        { [position]: {} } as any,
        new BN(usdc(margin)),
        { [orderType]: {} } as any,
        new BN(Math.floor(Math.random() * 1e9))
      )
      .accounts({
        owner: t.kp.publicKey,
        config,
        quoteMint,
        baseMint,
        market,
        userAccount: accounts[t.label].userAccount,
        userPosition: accounts[t.label].userPosition,
        openOrdersAccount: accounts[t.label].openOrders,
        requestQueue,
        // Ignored by the program on a zero-feed market.
        priceUpdate: market,
        systemProgram: anchor.web3.SystemProgram.programId,
      })
      .signers([t.kp])
      .rpc());
  };

  // Crank exactly the request at the head of the FIFO queue.
  const crank = async (t: (typeof maker)) => {
    await send(() =>
      program.methods
      .processRequest(PAIR)
      .accounts({
        signer: payer.publicKey,
        config,
        baseMint,
        quoteMint,
        market,
        requestQueue,
        eventQueue,
        bids,
        asks,
        openOrdersAccount: accounts[t.label].openOrders,
        priceUpdate: market, // ignored
      })
      .rpc());
  };

  const consume = async () => {
    const remaining = everyone.flatMap((t) => [
      { pubkey: accounts[t.label].userAccount, isWritable: true, isSigner: false },
      { pubkey: accounts[t.label].userPosition, isWritable: true, isSigner: false },
      { pubkey: accounts[t.label].openOrders, isWritable: true, isSigner: false },
    ]);
    await send(() =>
      program.methods
      .consumeEvents(new BN(16))
      .accounts({ cranker: payer.publicKey, config: pda.config(), market, eventQueue, baseMint, quoteMint })
      .remainingAccounts(remaining)
      .rpc());
  };

  const lastPrice = async () =>
    Number((await program.account.market.fetch(market)).lastPrice) / 1e9;
  const position = async (t: (typeof maker)) =>
    program.account.userPosition.fetch(accounts[t.label].userPosition);

  // --- 4. two-sided quotes; the first cross sets the mark -----------------
  await place(maker, "ask", "short", 1.1);
  await crank(maker);
  await place(bidder, "bid", "long", 0.9);
  await crank(bidder);
  await consume();
  info(`seeded quotes: bid 0.90 / ask 1.10 · last trade ${await lastPrice()}`);

  // Trader lifts the ask. This is the first print, so it becomes the mark.
  await place(taker, "bid", "long", 1.1);
  await crank(taker);
  await consume();

  let pos: any = await position(taker);
  ok(
    `first cross printed $1.10 and set the official mark (last ${await lastPrice()})`
  );
  info(
    `trader long ${Number(pos.quantity) / 1e6} @ $${(
      Number(pos.avgEntryPrice) / 1e9
    ).toFixed(2)} · collateral $${(Number(pos.collateral) / 1e6).toFixed(2)}`
  );

  // --- 5. circuit breaker: a >20% print is rejected, not filled -----------
  // 1.50 is +36% from the last print. The 2x cap sizes these at 3.75 margin.
  await place(maker, "ask", "short", 1.5, 3.75);
  await crank(maker);
  await place(taker, "bid", "long", 1.5, 3.75);
  const before = await lastPrice();
  await crank(taker);
  await consume();
  const after = await lastPrice();
  if (after !== before) throw new Error(`breaker failed: ${before} -> ${after}`);
  ok(`+36% print rejected by the 20% breaker · mark stays $${after.toFixed(2)}`);

  // --- 6. walk the mark down with real fills ------------------------------
  // The 0.90 bid rested during discovery, so the first mover sell uses it.
  const path = [0.9, 0.82, 0.7, 0.6, 0.57];
  for (let i = 0; i < path.length; i++) {
    const p = path[i];
    if (i > 0) {
      await place(bidder, "bid", "long", p);
      await crank(bidder);
    }
    await place(mover, "ask", "short", p);
    await crank(mover);
    await consume();
    const mark = await lastPrice();
    if (Math.abs(mark - p) > 1e-9)
      throw new Error(`expected print $${p}, got $${mark}`);
    info(`print $${p.toFixed(2)} · mark $${mark.toFixed(2)}`);
  }

  pos = await position(taker);
  const mark = await lastPrice();
  const pnl =
    (mark - Number(pos.avgEntryPrice) / 1e9) * (Number(pos.quantity) / 1e6);
  const equity = Number(pos.collateral) / 1e6 + pnl;
  info(
    `trader equity $${equity.toFixed(3)} at mark $${mark.toFixed(2)} — below 5% maintenance`
  );

  // --- 7. permissionless liquidation at the last traded price -------------
  const keeperBefore = Number(
    (await getAccount(connection, accounts[keeper.label].ata)).amount
  );
  const insuranceBefore = Number(
    (await getAccount(connection, insuranceFund)).amount
  );

  await send(() =>
      program.methods
    .liquidatePosition()
    .accounts({
      liquidator: keeper.kp.publicKey,
      user: taker.kp.publicKey,
      userAccount: accounts[taker.label].userAccount,
      userPosition: accounts[taker.label].userPosition,
      market,
      config,
      baseMint,
      quoteMint,
      priceUpdate: market, // ignored on a book-priced market
      insuranceFund,
      vault,
      liquidatorTokenAccount: accounts[keeper.label].ata,
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .signers([keeper.kp])
    .rpc());

  pos = await position(taker);
  const keeperAta = await getAccount(connection, accounts[keeper.label].ata);
  const insurance = await getAccount(connection, insuranceFund);
  const traderAcc: any = await program.account.userAccount.fetch(
    accounts[taker.label].userAccount
  );

  ok(`liquidated at the last traded price $${mark.toFixed(2)} (no oracle read)`);
  info(
    `position qty ${Number(pos.quantity)} · returned $${(
      Number(traderAcc.availableCollateral) / 1e6
    ).toFixed(4)} to the trader`
  );
  info(
    `keeper bounty $${(
      (Number(keeperAta.amount) - keeperBefore) /
      1e6
    ).toFixed(4)} · insurance $${(
      (Number(insurance.amount) - insuranceBefore) /
      1e6
    ).toFixed(4)}`
  );
  if (Number(pos.quantity) !== 0) throw new Error("position was not closed");

  console.log(
    "\n\x1b[32m✔ app-token order-book market: list -> seed -> cross -> breaker -> liquidate\x1b[0m\n"
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
