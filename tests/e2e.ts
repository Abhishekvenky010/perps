/**
 * End-to-end test: a full perp lifecycle against a Surfpool validator.
 *
 *   1. initialize config + vault + insurance fund
 *   2. create a SOL-PERP market priced by a Pyth `PriceUpdateV2` account
 *   3. maker rests a short, taker lifts it -> fill event -> position settlement
 *   4. price falls 7.5%, keeper liquidates the underwater long, gets a bounty
 *   5. maker closes at a profit and withdraws
 *
 * Run:  npx tsx tests/e2e.ts
 */
import { strict as assert } from "node:assert";
import { PublicKey } from "@solana/web3.js";
import { getAccount } from "@solana/spl-token";
import {
  anchor,
  BN,
  atA,
  createMint6,
  fmtPrice,
  fmtUsd,
  exists,
  fund,
  loadEnv,
  loadOrCreateKeypair,
  makeTrader,
  mint,
  pda,
  price,
  setPythPrice,
  SOL_USD_FEED_ID,
  TOKEN_PROGRAM_ID,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  usdc,
} from "./lib";

const FEED = new PublicKey(Buffer.from(SOL_USD_FEED_ID, "hex"));
const INITIAL_MARGIN_BPS = 1_000; // 10x max leverage
const MAINTENANCE_BPS = 500; // 5%
const LIQUIDATION_FEE_BPS = 50; // 0.5%

const ok = (label: string) => console.log(`\n\x1b[36m▸ ${label}\x1b[0m`);

async function main() {
  const env = loadEnv();
  const { program, connection, payer } = env;

  ok("wallets + mints");
  const usdcMintKp = loadOrCreateKeypair("keys/usdc-mint.json");
  const usdcMint = (await exists(env, usdcMintKp.publicKey))
    ? usdcMintKp.publicKey
    : await createMint6(env, payer.publicKey, usdcMintKp);
  // A fresh base mint per run gives us a clean market (fresh books/queues).
  const baseMint = await createMint6(env, payer.publicKey);
  console.log("  USDC mint:", usdcMint.toBase58());
  console.log("  base mint:", baseMint.toBase58());

  const config = pda.config();
  const vault = pda.vault();
  const insuranceFund = pda.insuranceFund();
  const market = pda.market(baseMint, usdcMint);
  const requestQueue = pda.requestQueue(market);
  const eventQueue = pda.eventQueue(market);
  const bids = pda.bids(market);
  const asks = pda.asks(market);

  ok("initialize protocol");
  if (await exists(env, config)) {
    console.log("  config already initialized, reusing");
  } else
  await program.methods
    .initialize(1, LIQUIDATION_FEE_BPS, 6)
    .accounts({
      payer: payer.publicKey,
      globalConfig: config,
      vault,
      insuranceFund,
      vaultMint: usdcMint,
      tokenProgram: TOKEN_PROGRAM_ID,
      systemProgram: anchor.web3.SystemProgram.programId,
    })
    .rpc();

  ok("post SOL/USD price ($200) and create SOL-PERP market");
  await setPythPrice(200);
  await program.methods
    .initializeMarket(
      "SOL-PERP",
      FEED,
      new BN(0),
      new BN(10_000), // funding clamp: 1% of notional per interval
      new BN(INITIAL_MARGIN_BPS),
      new BN(MAINTENANCE_BPS),
      baseMint,
      usdcMint,
      new BN(1),
      new BN(1),
      new BN(100_000), // 10x max leverage
      new BN(1_000), // 10% circuit breaker
      new BN(2_000_000_000_000), // $2M open-interest cap
      new BN(250_000_000_000) // $250k per-trader cap
    )
    .accounts({
      signer: payer.publicKey,
      market,
      config,
      baseMint,
      quoteMint: usdcMint,
      requestQueue,
      eventQueue,
      bids,
      asks,
      systemProgram: anchor.web3.SystemProgram.programId,
    })
    .rpc();

  const marketAcc = await program.account.market.fetch(market);
  console.log(
    `  market ${marketAcc.pair} | oracle ${fmtPrice(marketAcc.lastOraclePrice)} | init margin ${marketAcc.initialMarginRate}bps | maint ${marketAcc.maintainenceMargin}bps`
  );

  ok("onboard maker + taker");
  const maker = await makeTrader(env, "maker");
  const taker = await makeTrader(env, "taker");
  const keeper = await makeTrader(env, "keeper");

  const accounts: Record<string, any> = {};
  for (const t of [maker, taker, keeper]) {
    const key = t.label;
    const ata = await atA(env, usdcMint, t.kp.publicKey);
    await mint(env, usdcMint, ata, usdc(10_000));
    const userAccount = pda.userAccount(t.kp.publicKey);
    const userPosition = pda.userPosition(t.kp.publicKey, market);
    const openOrders = pda.openOrders(t.kp.publicKey, market);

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

    await program.methods
      .depositCollateral(new BN(usdc(1_000)))
      .accounts({
        owner: t.kp.publicKey,
        userAccount,
        config,
        vault,
        tokenMint: usdcMint,
        userAta: ata,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: anchor.web3.SystemProgram.programId,
      })
      .signers([t.kp])
      .rpc();

    accounts[key] = { ata, userAccount, userPosition, openOrders };
  }
  console.log("  each trader deposited 1,000 USDC");

  const place = async (
    trader: (typeof maker),
    side: "bid" | "ask",
    position: "long" | "short",
    orderType: "marketOrder" | "limitOrder",
    limitPrice: number,
    qty: number,
    marginUsdc: number
  ) => {
    const a = accounts[trader.label];
    await setPythPrice(200);
    await program.methods
      .placePerpOrder(
        "SOL-PERP",
        new BN(price(limitPrice)),
        new BN(qty * 1e6),
        { [side]: {} } as any,
        { [position]: {} } as any,
        new BN(usdc(marginUsdc)),
        { [orderType]: {} } as any,
        new BN(Math.floor(Math.random() * 1e9))
      )
      .accounts({
        owner: trader.kp.publicKey,
        config,
        quoteMint: usdcMint,
        baseMint,
        market,
        userAccount: a.userAccount,
        userPosition: a.userPosition,
        openOrdersAccount: a.openOrders,
        requestQueue,
        priceUpdate: pda.priceUpdate(),
        systemProgram: anchor.web3.SystemProgram.programId,
      })
      .signers([trader.kp])
      .rpc();
  };

  const crankRequest = async (trader: (typeof maker)) => {
    await setPythPrice(200);
    await program.methods
      .processRequest("SOL-PERP")
      .accounts({
        signer: keeper.kp.publicKey,
        config,
        baseMint,
        quoteMint: usdcMint,
        market,
        requestQueue,
        eventQueue,
        bids,
        asks,
        openOrdersAccount: accounts[trader.label].openOrders,
        priceUpdate: pda.priceUpdate(),
      })
      .signers([keeper.kp])
      .rpc();
  };

  const consume = async () => {
    const remaining = [maker, taker].flatMap((t) => {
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
        cranker: keeper.kp.publicKey,
        config: pda.config(),
        market,
        eventQueue,
        baseMint,
        quoteMint: usdcMint,
      })
      .remainingAccounts(remaining)
      .signers([keeper.kp])
      .rpc();
  };

  const dumpBooks = async (label: string) => {
    const [bidsInfo, asksInfo, eqInfo] = await Promise.all([
      connection.getAccountInfo(bids),
      connection.getAccountInfo(asks),
      connection.getAccountInfo(eventQueue),
    ]);
    const hdr = (d: Buffer) => ({
      root: d.readBigUInt64LE(0).toString(),
      orders: d.readBigUInt64LE(8).toString(),
      bump: d.readBigUInt64LE(16).toString(),
    });
    const q = {
      head: eqInfo!.data.readBigUInt64LE(0).toString(),
      tail: eqInfo!.data.readBigUInt64LE(8).toString(),
      count: eqInfo!.data.readBigUInt64LE(24).toString(),
    };
    console.log(
      `  [${label}] bids ${JSON.stringify(hdr(bidsInfo!.data), (k,v)=> typeof v === "bigint" ? v.toString() : v)} asks ${JSON.stringify(
        hdr(asksInfo!.data)
      )} events ${JSON.stringify(q, (k,v)=> typeof v === "bigint" ? v.toString() : v)}`
    );
  };

  ok("maker rests an ask: short 1 SOL @ $200 with $20 margin");
  await place(maker, "ask", "short", "limitOrder", 200, 1, 20);
  await crankRequest(maker);
  await dumpBooks("after maker");

  ok("taker lifts it: long 1 SOL market with $20 margin");
  await place(taker, "bid", "long", "marketOrder", 200, 1, 20);
  await crankRequest(taker);
  await dumpBooks("after taker");
  await consume();
  await dumpBooks("after consume");

  let makerPos = await program.account.userPosition.fetch(
    accounts.maker.userPosition
  );
  let takerPos = await program.account.userPosition.fetch(
    accounts.taker.userPosition
  );
  let makerAcc = await program.account.userAccount.fetch(
    accounts.maker.userAccount
  );
  let takerAcc = await program.account.userAccount.fetch(
    accounts.taker.userAccount
  );

  console.log(
    `  maker qty ${Number(makerPos.quantity) / 1e6} SOL, margin ${fmtUsd(
      makerPos.collateral
    )} | taker qty ${Number(takerPos.quantity) / 1e6} SOL, margin ${fmtUsd(
      takerPos.collateral
    )}`
  );
  console.log(
    `  maker available ${fmtUsd(makerAcc.availableCollateral)} locked ${fmtUsd(
      makerAcc.lockedCollateral
    )}`
  );

  assert.equal(Number(makerPos.quantity), -1_000_000, "maker is short 1 SOL");
  assert.equal(Number(takerPos.quantity), 1_000_000, "taker is long 1 SOL");
  assert.equal(Number(makerPos.collateral), Number(usdc(20)));
  assert.equal(Number(takerPos.collateral), Number(usdc(20)));
  assert.equal(Number(takerAcc.lockedCollateral), 0, "margin moved to position");
  assert.equal(Number(takerAcc.availableCollateral), Number(usdc(980)));

  ok("healthy position cannot be liquidated");
  await assert.rejects(
    program.methods
      .liquidatePosition()
      .accounts({
        liquidator: keeper.kp.publicKey,
        user: taker.kp.publicKey,
        userAccount: accounts.taker.userAccount,
        userPosition: accounts.taker.userPosition,
        market,
        config,
        baseMint,
        quoteMint: usdcMint,
        priceUpdate: pda.priceUpdate(),
        insuranceFund,
        vault,
        liquidatorTokenAccount: accounts.keeper.ata,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .signers([keeper.kp])
      .rpc(),
    /PositionHealthy|0x/i
  );
  console.log("  rejected as expected");

  ok("SOL drops 7.5% -> $185, keeper liquidates the long");
  await setPythPrice(185);
  await program.methods
    .liquidatePosition()
    .accounts({
      liquidator: keeper.kp.publicKey,
      user: taker.kp.publicKey,
      userAccount: accounts.taker.userAccount,
      userPosition: accounts.taker.userPosition,
      market,
      config,
      baseMint,
      quoteMint: usdcMint,
      priceUpdate: pda.priceUpdate(),
      insuranceFund,
      vault,
      liquidatorTokenAccount: accounts.keeper.ata,
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .signers([keeper.kp])
    .rpc();

  takerPos = await program.account.userPosition.fetch(
    accounts.taker.userPosition
  );
  takerAcc = await program.account.userAccount.fetch(
    accounts.taker.userAccount
  );
  const insurance = await getAccount(connection, insuranceFund);
  const keeperAta = await getAccount(connection, accounts.keeper.ata);

  console.log(
    `  taker position closed: qty ${Number(
      takerPos.quantity
    )}, available ${fmtUsd(takerAcc.availableCollateral)}`
  );
  console.log(
    `  keeper bounty ${fmtUsd(keeperAta.amount)}, insurance fund ${fmtUsd(
      insurance.amount
    )}`
  );

  assert.equal(Number(takerPos.quantity), 0);
  assert.equal(Number(takerAcc.lockedCollateral), 0);
  // 20 margin - 15 loss - 0.925 fee = 4.075 returned
  assert.equal(Number(takerAcc.availableCollateral), 984_075_000);
  // The keeper is also a funded trader: 10,000 minted - 1,000 deposited, plus
  // the 0.4625 bounty it just earned.
  assert.equal(Number(keeperAta.amount), Number(usdc(9_000)) + 462_500);
  assert.equal(Number(insurance.amount), 462_500);

  ok("maker closes the short at $185 for a profit");
  await setPythPrice(185);
  await program.methods
    .closePosition()
    .accounts({
      owner: maker.kp.publicKey,
      userAccount: accounts.maker.userAccount,
      userPosition: accounts.maker.userPosition,
      market,
      baseMint,
      config,
      quoteMint: usdcMint,
      priceUpdate: pda.priceUpdate(),
    })
    .signers([maker.kp])
    .rpc();

  makerAcc = await program.account.userAccount.fetch(
    accounts.maker.userAccount
  );
  console.log(`  maker available ${fmtUsd(makerAcc.availableCollateral)}`);
  assert.equal(Number(makerAcc.availableCollateral), Number(usdc(1_015)));

  ok("maker withdraws 1,000 USDC");
  await program.methods
    .withdrawCollateral(new BN(usdc(1_000)))
    .accounts({
      owner: maker.kp.publicKey,
      userAta: accounts.maker.ata,
      userAccount: accounts.maker.userAccount,
      config,
      vault,
      vaultMint: usdcMint,
      tokenProgram: TOKEN_PROGRAM_ID,
      associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
    })
    .signers([maker.kp])
    .rpc();

  const makerAta = await getAccount(connection, accounts.maker.ata);
  makerAcc = await program.account.userAccount.fetch(
    accounts.maker.userAccount
  );
  console.log(
    `  wallet ${fmtUsd(makerAta.amount)} USDC | still posted ${fmtUsd(
      makerAcc.availableCollateral
    )}`
  );
  // 10,000 minted - 1,000 deposited + 1,000 withdrawn; the 15 profit stays
  // posted in the protocol, so the wallet returns to its 10,000 starting point.
  assert.equal(Number(makerAta.amount), Number(usdc(10_000)));
  assert.equal(Number(makerAcc.availableCollateral), Number(usdc(15)));

  const vaultAcc = await getAccount(connection, vault);
  console.log(`\n  protocol vault: ${fmtUsd(vaultAcc.amount)} USDC`);
  console.log(
    `  insurance fund: ${fmtUsd((await getAccount(connection, insuranceFund)).amount)} USDC`
  );

  console.log("\n\x1b[32m✔ full perp lifecycle passed\x1b[0m\n");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
