"use client";

/**
 * Permissionless crank helpers.
 *
 * The repo ships `keeper/cranker.ts`, but it is not privileged: it is just a
 * wallet that sends these same two instructions. The control room exposes them
 * so anyone can match a queued request or settle an event without running the
 * bot.
 */

import { ComputeBudgetProgram, PublicKey } from "@solana/web3.js";
import { BN } from "@coral-xyz/anchor";
import {
  ASKS,
  BASE_MINT,
  BIDS,
  CONFIG,
  connection,
  EVENT_QUEUE,
  FEED_ACCOUNT,
  getProgram,
  MARKET,
  PAIR,
  QUOTE_MINT,
  REQUEST_QUEUE,
  userPdas,
  type WalletLike,
} from "./perp";
import { readQueue } from "./control";

const HEADER = 8;
const QUEUE_HEADER = 32;
const REQUEST_SIZE = 64;
const EVENT_SIZE = 136;
const FILL_EVENT = 0;
const CANCEL_EVENT = 1;

export type CrankResult =
  | { empty: true }
  | { empty: false; signature: string; detail: string; signers: string[] };

/** Pop the head request and match it against the slab. */
export async function processNextRequest(
  wallet: WalletLike
): Promise<CrankResult> {
  const info = await connection.getAccountInfo(REQUEST_QUEUE);
  if (!info) throw new Error("request queue account not found");
  const q = readQueue(info.data);
  if (q.count === 0) return { empty: true };

  const slot = HEADER + QUEUE_HEADER + (q.head % q.capacity) * REQUEST_SIZE;
  const owner = new PublicKey(info.data.subarray(slot + 16, slot + 48));
  const program = getProgram(wallet);

  const signature: string = await program.methods
    .processRequest(PAIR)
    .accounts({
      signer: wallet.publicKey,
      config: CONFIG,
      baseMint: BASE_MINT,
      quoteMint: QUOTE_MINT,
      market: MARKET,
      requestQueue: REQUEST_QUEUE,
      eventQueue: EVENT_QUEUE,
      bids: BIDS,
      asks: ASKS,
      openOrdersAccount: userPdas(owner).openOrders,
      priceUpdate: FEED_ACCOUNT,
    })
    .preInstructions([
      ComputeBudgetProgram.setComputeUnitLimit({ units: 600_000 }),
    ])
    .rpc();

  return {
    empty: false,
    signature,
    detail: `matched a request from ${owner.toBase58().slice(0, 4)}…${owner
      .toBase58()
      .slice(-4)}`,
    signers: [owner.toBase58()],
  };
}

/** Settle up to 16 queued fills/cancels into positions and balances. */
export async function settleEvents(wallet: WalletLike): Promise<CrankResult> {
  const info = await connection.getAccountInfo(EVENT_QUEUE);
  if (!info) throw new Error("event queue account not found");
  const q = readQueue(info.data);
  if (q.count === 0) return { empty: true };

  const take = Math.min(q.count, 16);
  const people = new Map<string, PublicKey>();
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
      const owner = new PublicKey(info.data.subarray(entry + 32, entry + 64));
      people.set(owner.toBase58(), owner);
    }
  }

  const remaining = [...people.values()].flatMap((owner) => {
    const pdas = userPdas(owner);
    return [
      { pubkey: pdas.userAccount, isWritable: true, isSigner: false },
      { pubkey: pdas.userPosition, isWritable: true, isSigner: false },
      { pubkey: pdas.openOrders, isWritable: true, isSigner: false },
    ];
  });

  const program = getProgram(wallet);
  const signature: string = await program.methods
    .consumeEvents(new BN(take))
    .accounts({
      cranker: wallet.publicKey,
      market: MARKET,
      eventQueue: EVENT_QUEUE,
      baseMint: BASE_MINT,
      quoteMint: QUOTE_MINT,
    })
    .remainingAccounts(remaining)
    .preInstructions([
      ComputeBudgetProgram.setComputeUnitLimit({ units: 1_000_000 }),
    ])
    .rpc();

  return {
    empty: false,
    signature,
    detail: `settled ${take} event${take === 1 ? "" : "s"} for ${
      people.size
    } account${people.size === 1 ? "" : "s"}`,
    signers: [...people.keys()],
  };
}
