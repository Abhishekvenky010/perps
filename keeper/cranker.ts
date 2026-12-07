/**
 * Protocol cranker.
 *
 * The perp engine is fully on-chain but asynchronous: `place_perp_order` only
 * enqueues a request, and fills are recorded as events. This bot is the
 * permissionless keeper that:
 *
 *   1. pops requests off the request queue and matches them against the book
 *      (`process_request`), and
 *   2. consumes fill/cancel events so positions and balances settle
 *      (`consume_events`).
 *
 * It derives every remaining account from the on-chain queues, so it works for
 * any user without prior knowledge of them.
 *
 *   RPC_URL=https://api.devnet.solana.com npx tsx keeper/cranker.ts
 */
import { setDefaultResultOrder } from "node:dns";
setDefaultResultOrder("ipv4first");

import { readFileSync } from "node:fs";
import { PublicKey } from "@solana/web3.js";
import { anchor, loadEnv, pda } from "../tests/lib";

const devnet = JSON.parse(
  readFileSync(new URL("../app/prime-frontend/lib/devnet.json", import.meta.url), "utf8")
);

const MARKET = new PublicKey(devnet.market);
const CONFIG = new PublicKey(devnet.config);
const BASE_MINT = new PublicKey(devnet.baseMint);
const QUOTE_MINT = new PublicKey(devnet.quoteMint);
const REQUEST_QUEUE = new PublicKey(devnet.requestQueue);
const EVENT_QUEUE = new PublicKey(devnet.eventQueue);
const BIDS = new PublicKey(devnet.bids);
const ASKS = new PublicKey(devnet.asks);
const FEED = new PublicKey(devnet.feedAccount);

const HEADER = 8; // anchor discriminator
const QUEUE_HEADER = 32;
const REQUEST_SIZE = 64;
const EVENT_SIZE = 136; // i64 timestamp + 128-byte event
const FILL_EVENT = 0;
const CANCEL_EVENT = 1;

const log = (...a: unknown[]) => console.log(`[crank]`, ...a);

function readQueue(data: Buffer) {
  return {
    head: Number(data.readBigUInt64LE(HEADER)),
    tail: Number(data.readBigUInt64LE(HEADER + 8)),
    capacity: Number(data.readBigUInt64LE(HEADER + 16)),
    count: Number(data.readBigUInt64LE(HEADER + 24)),
  };
}

async function drainRequests(env: ReturnType<typeof loadEnv>) {
  let processed = 0;
  for (let i = 0; i < 12; i++) {
    const info = await env.connection.getAccountInfo(REQUEST_QUEUE);
    if (!info) return processed;
    const q = readQueue(info.data);
    if (q.count === 0) return processed;

    const offset = HEADER + QUEUE_HEADER + (q.head % q.capacity) * REQUEST_SIZE;
    const user = new PublicKey(info.data.subarray(offset + 16, offset + 48));
    const openOrders = pda.openOrders(user, MARKET);

    try {
      const sig = await env.program.methods
        .processRequest("SOL-PERP")
        .accounts({
          signer: env.payer.publicKey,
          config: CONFIG,
          baseMint: BASE_MINT,
          quoteMint: QUOTE_MINT,
          market: MARKET,
          requestQueue: REQUEST_QUEUE,
          eventQueue: EVENT_QUEUE,
          bids: BIDS,
          asks: ASKS,
          openOrdersAccount: openOrders,
          priceUpdate: FEED,
        })
        .signers([env.payer])
        .rpc();
      processed++;
      log(
        `request ${user.toBase58().slice(0, 6)}… → ${sig.slice(0, 10)}…`
      );
    } catch (e: any) {
      log("process_request failed:", e?.message ?? e);
      return processed;
    }
  }
  return processed;
}

async function drainEvents(env: ReturnType<typeof loadEnv>) {
  const info = await env.connection.getAccountInfo(EVENT_QUEUE);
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
    { pubkey: pda.userPosition(owner, MARKET), isWritable: true, isSigner: false },
    { pubkey: pda.openOrders(owner, MARKET), isWritable: true, isSigner: false },
  ]);

  try {
    const sig = await env.program.methods
      .consumeEvents(new anchor.BN(take))
      .accounts({
        cranker: env.payer.publicKey,
        market: MARKET,
        eventQueue: EVENT_QUEUE,
        baseMint: BASE_MINT,
        quoteMint: QUOTE_MINT,
      })
      .remainingAccounts(remaining)
      .signers([env.payer])
      .rpc();
    log(`settled ${take} event(s) → ${sig.slice(0, 10)}…`);
  } catch (e: any) {
    log("consume_events failed:", e?.message ?? e);
  }
}

async function main() {
  const env = loadEnv();
  console.log("rpc    :", process.env.RPC_URL ?? "localnet");
  console.log("market :", MARKET.toBase58());
  console.log("cranker:", env.payer.publicKey.toBase58());

  for (;;) {
    try {
      const n = await drainRequests(env);
      await drainEvents(env);
      if (n === 0) await new Promise((r) => setTimeout(r, 1500));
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
