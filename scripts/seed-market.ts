/**
 * Seeds a newly listed market with a two-sided book and one taker fill.
 *
 * This is demo liquidity, not protocol logic. It shows the full permissionless
 * listing loop: create market -> post orders -> crank -> settle -> position.
 *
 *   MARKET_FILE=keys/market-pyth-perp.json npx tsx scripts/seed-market.ts
 */
import { readFileSync } from "node:fs";
import { PublicKey } from "@solana/web3.js";
import { getPriceFeedAccountForProgram } from "@pythnetwork/pyth-solana-receiver";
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

const MARKET_FILE = process.env.MARKET_FILE ?? "keys/market-pyth-perp.json";
const meta = JSON.parse(readFileSync(MARKET_FILE, "utf8"));

const MARKET = new PublicKey(meta.market);
const BASE = new PublicKey(meta.baseMint);
const QUOTE = new PublicKey(meta.quoteMint);
const CONFIG = pda.config();
const FEED_ID = meta.feedId as string;
const BOOK_PRICED = !!meta.bookPriced || FEED_ID === "0".repeat(64);
const FEED_ACCOUNT = BOOK_PRICED
  ? MARKET // ignored by the program on zero-feed markets
  : getPriceFeedAccountForProgram(0, Buffer.from(FEED_ID, "hex"));

const MAKER = loadOrCreateKeypair("keys/devnet-mm2.json");
const TAKER = loadOrCreateKeypair("keys/devnet-lib-trader.json");

const MAKER_MARGIN = 30; // USDC per level
const MAKER_LEVERAGE = 5;
const TAKER_MARGIN = 20;
const TAKER_LEVERAGE = 3;
const LEVELS = [50, 100, 150]; // bps from the mark

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function ensureOpenOrders(
  env: ReturnType<typeof loadEnv>,
  owner: ReturnType<typeof loadOrCreateKeypair>
) {
  const openOrders = pda.openOrders(owner.publicKey, MARKET);
  if (await env.connection.getAccountInfo(openOrders)) return openOrders;
  await env.program.methods
    .createOpenOrdersAccount()
    .accounts({
      signer: owner.publicKey,
      openOrdersAccount: openOrders,
      market: MARKET,
      systemProgram: anchor.web3.SystemProgram.programId,
    })
    .signers([owner])
    .rpc();
  console.log("  open orders:", openOrders.toBase58());
  return openOrders;
}

async function place(
  env: ReturnType<typeof loadEnv>,
  owner: ReturnType<typeof loadOrCreateKeypair>,
  openOrders: PublicKey,
  side: "bid" | "ask",
  limitPrice: number,
  quantity: number,
  margin: number
) {
  await env.program.methods
    .placePerpOrder(
      meta.pair,
      new BN(Math.round(limitPrice * 1e9)),
      new BN(Math.round(quantity * 1e6)),
      { [side]: {} } as any,
      { [side === "bid" ? "long" : "short"]: {} } as any,
      new BN(usdc(margin)),
      { limitOrder: {} } as any,
      new BN(Math.floor(Math.random() * 1e9))
    )
    .accounts({
      owner: owner.publicKey,
      config: CONFIG,
      quoteMint: QUOTE,
      baseMint: BASE,
      market: MARKET,
      userAccount: pda.userAccount(owner.publicKey),
      userPosition: pda.userPosition(owner.publicKey, MARKET),
      openOrdersAccount: openOrders,
      requestQueue: pda.requestQueue(MARKET),
      priceUpdate: FEED_ACCOUNT,
      systemProgram: anchor.web3.SystemProgram.programId,
    })
    .signers([owner])
    .rpc();
}

async function main() {
  const env = loadEnv();
  const { connection, program } = env;
  const px = BOOK_PRICED
    ? {
        price:
          Number((await program.account.market.fetch(MARKET)).lastPrice) /
            1_000_000_000 || Number(process.env.REFERENCE_PRICE || 0),
      }
    : await fetchPythPrice(connection, FEED_ACCOUNT);
  if (!(px.price > 0)) {
    throw new Error(
      "no reference price: book market has no trade yet — set REFERENCE_PRICE"
    );
  }
  // Respect the market's sandbox cap instead of hard-coding 5x/3x.
  const marketAccount: any = await program.account.market.fetch(MARKET);
  const maxLeverage = Number(marketAccount.maxLeverageBps) / 10_000;
  const makerLeverage = Math.min(MAKER_LEVERAGE, maxLeverage);
  const takerLeverage = Math.min(TAKER_LEVERAGE, maxLeverage);
  // 2% headroom: `place_perp_order` recomputes the initial margin from the
  // limit price, so the ask side needs slightly less size than the mark implies.
  const makerQuantity = (MAKER_MARGIN * makerLeverage * 0.98) / px.price;
  const takerQuantity = (TAKER_MARGIN * takerLeverage * 0.98) / px.price;
  console.log(
    `mark $${px.price.toFixed(6)} (${marketAccount.pair}) · cap ${maxLeverage}x`
  );

  console.log("maker");
  await ensureOpenOrders(env, MAKER);
  for (const bps of LEVELS) {
    const bid = px.price * (1 - bps / 10_000);
    const ask = px.price * (1 + bps / 10_000);
    const bidQty = (MAKER_MARGIN * makerLeverage * 0.98) / bid;
    const askQty = (MAKER_MARGIN * makerLeverage * 0.98) / ask;
    await place(env, MAKER, pda.openOrders(MAKER.publicKey, MARKET), "bid", bid, bidQty, MAKER_MARGIN);
    await place(env, MAKER, pda.openOrders(MAKER.publicKey, MARKET), "ask", ask, askQty, MAKER_MARGIN);
    console.log(`  ±${bps} bps  ${askQty.toFixed(2)} ${meta.pair.split("-")[0]}/level`);
  }

  console.log("taker");
  await ensureOpenOrders(env, TAKER);
  // A market order walks the best ask (oracle markets). Book-priced markets
  // reject market orders, so the taker crosses with a limit at +1% instead —
  // the printed price is still the maker's ask.
  const takerQty = takerQuantity;
  await env.program.methods
    .placePerpOrder(
      meta.pair,
      new BN(Math.round(px.price * 1.01 * 1e9)),
      new BN(Math.round(takerQty * 1e6)),
      { bid: {} } as any,
      { long: {} } as any,
      new BN(usdc(TAKER_MARGIN)),
      (BOOK_PRICED ? { limitOrder: {} } : { marketOrder: {} }) as any,
      new BN(Math.floor(Math.random() * 1e9))
    )
    .accounts({
      owner: TAKER.publicKey,
      config: CONFIG,
      quoteMint: QUOTE,
      baseMint: BASE,
      market: MARKET,
      userAccount: pda.userAccount(TAKER.publicKey),
      userPosition: pda.userPosition(TAKER.publicKey, MARKET),
      openOrdersAccount: pda.openOrders(TAKER.publicKey, MARKET),
      requestQueue: pda.requestQueue(MARKET),
      priceUpdate: FEED_ACCOUNT,
      systemProgram: anchor.web3.SystemProgram.programId,
    })
    .signers([TAKER])
    .rpc();
  console.log(`  market long ${takerQty.toFixed(2)} ${meta.pair.split("-")[0]} with $${TAKER_MARGIN} margin`);

  for (let i = 0; i < 24; i++) {
    await sleep(1500);
    const info = await connection.getAccountInfo(
      pda.userPosition(TAKER.publicKey, MARKET)
    );
    if (!info) continue;
    const pos = program.coder.accounts.decode("userPosition", info.data);
    if (Number(pos.quantity) !== 0) {
      console.log(
        `  filled: ${(Number(pos.quantity) / 1e6).toFixed(2)} ${meta.pair.split("-")[0]} @ $${(
          Number(pos.avgEntryPrice) / 1e9
        ).toFixed(6)}`
      );
      return;
    }
  }
  throw new Error("taker never filled — is the generic cranker running?");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
