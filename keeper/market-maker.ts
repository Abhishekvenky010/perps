/**
 * Demo market maker.
 *
 * Keeps a two-sided quote around the live Pyth mark so anyone can trade
 * immediately on devnet. Quotes are refreshed by cancelling stale orders
 * (which flow through the request queue, exactly like user cancels).
 *
 *   RPC_URL=https://api.devnet.solana.com npx tsx keeper/market-maker.ts
 *
 * Quote any listed market by pointing at its address book:
 *
 *   MARKET_FILE=keys/market-pyth-perp.json npx tsx keeper/market-maker.ts
 *
 * Env:
 *   MARKET_FILE address book from launch-market (default: devnet SOL-PERP)
 *   MM_KEY      maker keypair file (default keys/devnet-mm.json)
 *   SIZE        base size per side (default 3); SIZE_SOL also accepted
 *   LEVERAGE    margin leverage, clamped by the market's sandbox cap (default 5)
 *   SPREAD_BPS  half-spread (default 15)
 */
import { setDefaultResultOrder } from "node:dns";
setDefaultResultOrder("ipv4first");

import { readFileSync } from "node:fs";
import { Keypair, LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
import { getOrCreateAssociatedTokenAccount, mintTo } from "@solana/spl-token";
import { getPriceFeedAccountForProgram } from "@pythnetwork/pyth-solana-receiver";
import { anchor, fetchPythPrice, loadEnv, loadOrCreateKeypair, pda, TOKEN_PROGRAM_ID } from "../tests/lib";

const devnet = JSON.parse(
  readFileSync(new URL("../app/prime-frontend/lib/devnet.json", import.meta.url), "utf8")
);
const meta = process.env.MARKET_FILE
  ? JSON.parse(readFileSync(process.env.MARKET_FILE, "utf8"))
  : devnet;

const MARKET = new PublicKey(meta.market);
const CONFIG = new PublicKey(meta.config ?? devnet.config);
const VAULT = new PublicKey(devnet.vault);
const BASE_MINT = new PublicKey(meta.baseMint);
const QUOTE_MINT = new PublicKey(meta.quoteMint ?? devnet.quoteMint);
const REQUEST_QUEUE = new PublicKey(meta.requestQueue ?? devnet.requestQueue);
// Order-book priced markets have no Pyth account: the last trade (or, before
// the first trade, REFERENCE_PRICE) is the quote reference, and the program
// ignores the price-update account entirely.
const BOOK_PRICED =
  !!meta.bookPriced || meta.feedId === "0".repeat(64);
const FEED = BOOK_PRICED
  ? MARKET
  : meta.feedAccount
    ? new PublicKey(meta.feedAccount)
    : getPriceFeedAccountForProgram(0, Buffer.from(meta.feedId, "hex"));
const PAIR = meta.pair ?? "SOL-PERP";
const BASE_SYMBOL = PAIR.split("-")[0];

const SIZE = Number(process.env.SIZE ?? process.env.SIZE_SOL ?? 3) * 1_000_000;
const LEVERAGE_ENV = Number(process.env.LEVERAGE ?? 5);
const SPREAD_BPS = Number(process.env.SPREAD_BPS ?? 15);
const ONE = 1_000_000;
const PRICE_SCALE = 1_000_000_000;

// A single price per side makes the book look empty. Quote a few tranches so
// the ladder in the terminal has real depth to show.
const LEVELS = [
  { bps: SPREAD_BPS, size: SIZE },
  { bps: SPREAD_BPS * 2, size: SIZE * 1.35 },
  { bps: SPREAD_BPS * 4, size: SIZE * 1.8 },
];

const ORDERS_OFFSET = 80;
const ORDER_SIZE = 56;
const CLIENT_IDS_OFFSET = ORDERS_OFFSET + ORDER_SIZE * 64;

const log = (...a: unknown[]) => console.log(`[mm]`, ...a);

type Resting = {
  index: number;
  status: number;
  side: "bid" | "ask";
  price: number;
  quantity: number;
  clientOrderId: number;
};

function decodeOrders(data: Buffer): Resting[] {
  const out: Resting[] = [];
  for (let i = 0; i < 64; i++) {
    const base = ORDERS_OFFSET + i * ORDER_SIZE;
    const status = data[base];
    if (status !== 1 && status !== 2) continue;
    out.push({
      index: i,
      status,
      side: data[base + 1] === 0 ? "bid" : "ask",
      quantity: Number(data.readBigUInt64LE(base + 8)),
      clientOrderId: Number(data.readBigUInt64LE(CLIENT_IDS_OFFSET + i * 8)),
      price: Number(data.readBigUInt64LE(base + 48)),
    });
  }
  return out;
}

async function main() {
  const env = loadEnv();
  const { connection, payer, program } = env;
  const marketAccount: any = await program.account.market.fetch(MARKET);
  // Respect the market's sandbox cap: a 2x market rejects 5x quotes outright.
  const LEVERAGE = Math.min(
    LEVERAGE_ENV,
    Number(marketAccount.maxLeverageBps) / 10_000
  );
  const mm = loadOrCreateKeypair(
    process.env.MM_KEY ?? "keys/devnet-mm.json"
  );
  const openOrders = pda.openOrders(mm.publicKey, MARKET);

  const balance = await connection.getBalance(mm.publicKey);
  if (balance < 0.3 * LAMPORTS_PER_SOL) {
    const sig = await anchor.web3.sendAndConfirmTransaction(
      connection,
      new anchor.web3.Transaction().add(
        anchor.web3.SystemProgram.transfer({
          fromPubkey: payer.publicKey,
          toPubkey: mm.publicKey,
          lamports: 0.35 * LAMPORTS_PER_SOL,
        })
      ),
      [payer]
    );
    log(`funded ${mm.publicKey.toBase58()} (${sig.slice(0, 8)}…)`);
  }

  const ataAccount = await getOrCreateAssociatedTokenAccount(
    connection,
    payer,
    QUOTE_MINT,
    mm.publicKey
  );
  const ata = ataAccount.address;
  if (Number(ataAccount.amount) < 50_000 * ONE) {
    await mintTo(connection, payer, QUOTE_MINT, ata, payer, 100_000 * ONE);
    log("minted 100,000 test USDC");
  }

  if (!(await connection.getAccountInfo(openOrders))) {
    await program.methods
      .createOpenOrdersAccount()
      .accounts({
        signer: mm.publicKey,
        openOrdersAccount: openOrders,
        market: MARKET,
        systemProgram: anchor.web3.SystemProgram.programId,
      })
      .signers([mm])
      .rpc();
    log("created open orders account");
  }

  const userAccount = pda.userAccount(mm.publicKey);
  const ua = await connection.getAccountInfo(userAccount);
  if (!ua) {
    await program.methods
      .depositCollateral(new anchor.BN(50_000 * ONE))
      .accounts({
        owner: mm.publicKey,
        userAccount,
        config: CONFIG,
        vault: VAULT,
        tokenMint: QUOTE_MINT,
        userAta: ata,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: anchor.utils.token.ASSOCIATED_PROGRAM_ID,
        systemProgram: anchor.web3.SystemProgram.programId,
      })
      .signers([mm])
      .rpc();
    log("deposited 50,000 USDC");
  }

  console.log("maker  :", mm.publicKey.toBase58());
  console.log("orders :", openOrders.toBase58());
  console.log(
    `quoting ${(SIZE / ONE).toFixed(2)} ${BASE_SYMBOL}/side @ ${LEVERAGE}x, ±${SPREAD_BPS}bps`
  );

  const tick = async () => {
    let px: { price: number; publishTime: number };
    if (BOOK_PRICED) {
      const mkt: any = await program.account.market
        .fetch(MARKET)
        .catch(() => null);
      const last = mkt ? Number(mkt.lastPrice) / PRICE_SCALE : 0;
      const ref = last > 0 ? last : Number(process.env.REFERENCE_PRICE || 0);
      if (!(ref > 0)) {
        log("book market: no trade yet and REFERENCE_PRICE unset — waiting");
        await sleep(3000);
        return;
      }
      px = { price: ref, publishTime: Math.floor(Date.now() / 1000) };
    } else {
      px = await fetchPythPrice(connection, FEED);
      const age = Math.floor(Date.now() / 1000) - px.publishTime;
      if (age > 55) {
        log(`oracle stale (${age}s) — waiting for keeper`);
        await sleep(3000);
        return;
      }
    }

    const ooInfo = await connection.getAccountInfo(openOrders);
    if (!ooInfo) throw new Error("open orders account missing");
    const orders = decodeOrders(ooInfo.data);

    // Cancel quotes that drifted, or that have been mostly filled. Keeping
    // the top of book at a predictable size is what makes the demo feel
    // liquid instead of slowly draining to dust.
    const canceled = new Set<number>();
    const minSize = SIZE * 0.4;
    for (const o of orders) {
      if (o.status !== 2) continue; // only resting orders can be cancelled
      const drift = Math.abs(o.price / PRICE_SCALE - px.price) / px.price;
      const thin = o.quantity < minSize;
      if (drift > (SPREAD_BPS * 8) / 10_000 || thin) {
        await program.methods
          .cancelOrder(new anchor.BN(o.clientOrderId))
          .accounts({
            user: mm.publicKey,
            market: MARKET,
            requestQueue: REQUEST_QUEUE,
            userGlobalAccount: userAccount,
            openOrdersAccount: openOrders,
          })
          .signers([mm])
          .rpc();
        canceled.add(o.clientOrderId);
        log(
          `cancel ${o.side} @ $${(o.price / PRICE_SCALE).toFixed(2)}${
            thin ? " (filled)" : " (drift)"
          }`
        );
      }
    }

    // Let the crank clear cancelled slots before placing replacements.
    // Quoting immediately can leave both the old and new order resting (and
    // sometimes trips OrderAlreadyProcessed when a fill wins the race).
    if (canceled.size > 0) {
      await sleep(3500);
      return;
    }

    const active = orders;
    const restingBids = active.filter((o) => o.side === "bid").length;
    const restingAsks = active.filter((o) => o.side === "ask").length;

    const quote = async (side: "bid" | "ask", level: number) => {
      const { bps, size } = LEVELS[level];
      const factor = side === "bid" ? 1 - bps / 10_000 : 1 + bps / 10_000;
      // Work at the program's 1e9 price scale, otherwise floor/ceil would
      // round to whole dollars.
      const scaled = px.price * PRICE_SCALE * factor;
      const limit = side === "bid" ? Math.floor(scaled) : Math.ceil(scaled);
      // `size` is 1e6 base units and the implied notional is 1e6 dollars, so
      // this is already USDC base units. Price the ask off its own (higher)
      // limit and keep 2% headroom or the risk check rejects the short.
      const notional6 = (size * limit) / PRICE_SCALE;
      const margin = Math.max(1, Math.ceil((notional6 / LEVERAGE) * 1.02));
      await program.methods
        .placePerpOrder(
          PAIR,
          new anchor.BN(limit),
          new anchor.BN(Math.round(size)),
          { [side]: {} } as any,
          { [side === "bid" ? "long" : "short"]: {} } as any,
          new anchor.BN(margin),
          { limitOrder: {} } as any,
          new anchor.BN(Math.floor(Math.random() * 1e9))
        )
        .accounts({
          owner: mm.publicKey,
          config: CONFIG,
          quoteMint: QUOTE_MINT,
          baseMint: BASE_MINT,
          market: MARKET,
          userAccount,
          userPosition: pda.userPosition(mm.publicKey, MARKET),
          openOrdersAccount: openOrders,
          requestQueue: REQUEST_QUEUE,
          priceUpdate: FEED,
          systemProgram: anchor.web3.SystemProgram.programId,
        })
        .signers([mm])
        .rpc();
      log(`quote ${side} L${level} @ $${(limit / PRICE_SCALE).toFixed(2)}`);
    };

    for (let level = restingBids; level < LEVELS.length; level++) {
      await quote("bid", level);
    }
    for (let level = restingAsks; level < LEVELS.length; level++) {
      await quote("ask", level);
    }
  };

  // A websocket confirmation can wedge forever on a flaky endpoint; bound each
  // tick so the maker always comes back and re-quotes the book.
  for (;;) {
    try {
      await withTimeout(tick(), 90_000, "tick");
    } catch (e: any) {
      log("tick failed:", e?.logs?.slice(-1) ?? e?.message ?? e);
    }
    await sleep(4000);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function withTimeout<T>(p: Promise<T>, ms: number, label: string) {
  return Promise.race([
    p,
    new Promise<T>((_, reject) => {
      const t = setTimeout(
        () => reject(new Error(`${label} timed out after ${ms / 1000}s`)),
        ms
      );
      (t as any).unref?.();
    }),
  ]);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
