/**
 * Protocol cranker.
 *
 * The perp engine is fully on-chain but asynchronous: `place_perp_order` only
 * enqueues a request, and fills are recorded as events. This bot is the
 * permissionless keeper that:
 *
 *   1. pops requests off each market's request queue and matches them against
 *      that market's book (`process_request`), and
 *   2. consumes fill/cancel events so positions and balances settle
 *      (`consume_events`).
 *
 * It discovers markets from the program, so a market listed by anyone through
 * the Market Studio is cranked without a config change or a restart.
 *
 *   RPC_URL=https://api.devnet.solana.com npx tsx keeper/cranker.ts
 *   MARKET_ADDRESS=<pubkey> ... npx tsx keeper/cranker.ts   # one market only
 */
import { setDefaultResultOrder } from "node:dns";
setDefaultResultOrder("ipv4first");

import { ComputeBudgetProgram, PublicKey } from "@solana/web3.js";
import { getPriceFeedAccountForProgram } from "@pythnetwork/pyth-solana-receiver";
import { anchor, loadEnv, pda } from "../tests/lib";

const HEADER = 8; // anchor discriminator
const QUEUE_HEADER = 32;
const REQUEST_SIZE = 64;
const EVENT_SIZE = 136; // i64 timestamp + 128-byte event
const FILL_EVENT = 0;
const CANCEL_EVENT = 1;
const REFRESH_MS = 20_000;

const log = (...a: unknown[]) => console.log(`[crank]`, ...a);

type MarketCtx = {
  address: PublicKey;
  pair: string;
  baseMint: PublicKey;
  quoteMint: PublicKey;
  requestQueue: PublicKey;
  eventQueue: PublicKey;
  bids: PublicKey;
  asks: PublicKey;
  feed: PublicKey;
  bookPriced: boolean;
};

function readQueue(data: Buffer) {
  return {
    head: Number(data.readBigUInt64LE(HEADER)),
    tail: Number(data.readBigUInt64LE(HEADER + 8)),
    capacity: Number(data.readBigUInt64LE(HEADER + 16)),
    count: Number(data.readBigUInt64LE(HEADER + 24)),
  };
}

function ctxFromAccount(publicKey: PublicKey, account: any): MarketCtx {
  // `oracle_price_feed` stores the 32-byte Pyth feed id, not the price
  // account. The canonical push-oracle PDA is derived from that id. A zero
  // feed means the market is order-book priced; the program ignores the
  // price account, so the market itself is passed.
  const bookPriced = (account.oraclePriceFeed as PublicKey).equals(
    PublicKey.default
  );
  const feedId = Buffer.from((account.oraclePriceFeed as PublicKey).toBytes());
  return {
    address: publicKey,
    pair: account.pair,
    baseMint: account.baseMint,
    quoteMint: account.quoteMint,
    requestQueue: account.requestQueue,
    eventQueue: account.eventQueue,
    bids: account.bids,
    asks: account.asks,
    feed: bookPriced
      ? publicKey
      : getPriceFeedAccountForProgram(0, feedId),
    bookPriced,
  };
}

async function discoverMarkets(env: ReturnType<typeof loadEnv>) {
  const one = process.env.MARKET_ADDRESS;
  if (one) {
    const address = new PublicKey(one);
    const account = await env.program.account.market.fetch(address);
    return [ctxFromAccount(address, account)];
  }
  // 434 bytes is the current Market layout (risk-cap fields included).
  // Pre-migration accounts are filtered out until `migrate_market` grows them.
  const all = await env.program.account.market.all([{ dataSize: 434 }]);
  const byAddress = new Map<string, MarketCtx>();
  for (const { publicKey, account } of all as any[]) {
    byAddress.set(publicKey.toBase58(), ctxFromAccount(publicKey, account));
  }
  return [...byAddress.values()].sort((a, b) => a.pair.localeCompare(b.pair));
}

async function drainRequests(env: ReturnType<typeof loadEnv>, m: MarketCtx) {
  let processed = 0;
  for (let i = 0; i < 12; i++) {
    const info = await env.connection.getAccountInfo(m.requestQueue);
    if (!info) return processed;
    const q = readQueue(info.data);
    if (q.count === 0) return processed;

    const offset = HEADER + QUEUE_HEADER + (q.head % q.capacity) * REQUEST_SIZE;
    const user = new PublicKey(info.data.subarray(offset + 16, offset + 48));
    const openOrders = pda.openOrders(user, m.address);

    try {
      const sig = await env.program.methods
        .processRequest(m.pair)
        .accounts({
          signer: env.payer.publicKey,
          config: pda.config(),
          baseMint: m.baseMint,
          quoteMint: m.quoteMint,
          market: m.address,
          requestQueue: m.requestQueue,
          eventQueue: m.eventQueue,
          bids: m.bids,
          asks: m.asks,
          openOrdersAccount: openOrders,
          priceUpdate: m.feed,
        })
        .signers([env.payer])
        .preInstructions([
          ComputeBudgetProgram.setComputeUnitLimit({ units: 600_000 }),
        ])
        .rpc();
      processed++;
      log(
        `${m.pair} request ${user.toBase58().slice(0, 6)}… → ${sig.slice(
          0,
          10
        )}…`
      );
    } catch (e: any) {
      log(`${m.pair} process_request failed:`, e?.message ?? e);
      return processed;
    }
  }
  return processed;
}

async function drainEvents(env: ReturnType<typeof loadEnv>, m: MarketCtx) {
  const info = await env.connection.getAccountInfo(m.eventQueue);
  if (!info) return;
  const q = readQueue(info.data);
  if (q.count === 0) return;

  const people = new Map<string, PublicKey>();
  const take = Math.min(q.count, 16);
  for (let i = 0; i < take; i++) {
    const entry =
      HEADER + QUEUE_HEADER + ((q.head + i) % q.capacity) * EVENT_SIZE;
    const tag = info.data[entry + 8];
    if (tag === FILL_EVENT) {
      const taker = new PublicKey(info.data.subarray(entry + 16, entry + 48));
      const maker = new PublicKey(info.data.subarray(entry + 48, entry + 80));
      people.set(maker.toBase58(), maker);
      people.set(taker.toBase58(), taker);
    } else if (tag === CANCEL_EVENT) {
      // Cancel events carry the owner so the crank can refund locked margin.
      const owner = new PublicKey(info.data.subarray(entry + 32, entry + 64));
      people.set(owner.toBase58(), owner);
    }
  }

  const remaining = [...people.values()].flatMap((owner) => [
    { pubkey: pda.userAccount(owner), isWritable: true, isSigner: false },
    { pubkey: pda.userPosition(owner, m.address), isWritable: true, isSigner: false },
    { pubkey: pda.openOrders(owner, m.address), isWritable: true, isSigner: false },
  ]);

  try {
    const sig = await env.program.methods
      .consumeEvents(new anchor.BN(take))
      .accounts({
        cranker: env.payer.publicKey,
        config: pda.config(),
        market: m.address,
        eventQueue: m.eventQueue,
        baseMint: m.baseMint,
        quoteMint: m.quoteMint,
      })
      .remainingAccounts(remaining)
      .signers([env.payer])
      .preInstructions([
        ComputeBudgetProgram.setComputeUnitLimit({ units: 1_000_000 }),
      ])
      .rpc();
    log(`${m.pair} settled ${take} event(s) → ${sig.slice(0, 10)}…`);
  } catch (e: any) {
    log(`${m.pair} consume_events failed:`, e?.message ?? e);
  }
}

async function main() {
  const env = loadEnv();
  console.log("rpc    :", process.env.RPC_URL ?? "http://127.0.0.1:8899");
  console.log("cranker:", env.payer.publicKey.toBase58());

  let markets: MarketCtx[] = [];
  let refreshed = 0;

  for (;;) {
    try {
      if (Date.now() - refreshed > REFRESH_MS || markets.length === 0) {
        markets = await discoverMarkets(env);
        refreshed = Date.now();
        log(`watching ${markets.length} market(s): ${markets.map((m) => m.pair).join(", ")}`);
      }

      let worked = 0;
      for (const m of markets) {
        worked += await drainRequests(env, m);
        await drainEvents(env, m);
      }
      if (worked === 0) await new Promise((r) => setTimeout(r, 1500));
    } catch (e: any) {
      log("tick failed:", e?.message ?? e);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
