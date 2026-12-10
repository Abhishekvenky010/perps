"use client";

/**
 * Permissionless market listing from the browser.
 *
 * `initialize_market` does not need an admin key: the connected wallet pays
 * rent and becomes the market's creator-of-record through the transaction
 * signature. The queues, books and market account are PDAs derived from the
 * base mint, so the app can show the new market immediately without a deploy
 * or a backend write.
 */

import {
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
} from "@solana/web3.js";
import {
  MINT_SIZE,
  TOKEN_PROGRAM_ID,
  createInitializeMintInstruction,
} from "@solana/spl-token";
import {
  BN,
  CONFIG,
  PROGRAM_ID,
  QUOTE_MINT,
  connection,
  getProgram,
  signAndSend,
  type WalletLike,
} from "./perp";

export const SYSTEM_PROGRAM = new PublicKey("11111111111111111111111111111111");

export const marketPdas = {
  market: (base: PublicKey, quote: PublicKey = QUOTE_MINT) =>
    PublicKey.findProgramAddressSync(
      [Buffer.from("market"), base.toBuffer(), quote.toBuffer()],
      PROGRAM_ID
    )[0],
  requestQueue: (market: PublicKey) =>
    PublicKey.findProgramAddressSync(
      [Buffer.from("request_queue"), market.toBuffer()],
      PROGRAM_ID
    )[0],
  eventQueue: (market: PublicKey) =>
    PublicKey.findProgramAddressSync(
      [Buffer.from("event_queue"), market.toBuffer()],
      PROGRAM_ID
    )[0],
  bids: (market: PublicKey) =>
    PublicKey.findProgramAddressSync(
      [Buffer.from("bids"), market.toBuffer()],
      PROGRAM_ID
    )[0],
  asks: (market: PublicKey) =>
    PublicKey.findProgramAddressSync(
      [Buffer.from("asks"), market.toBuffer()],
      PROGRAM_ID
    )[0],
};

export type ListMarketInput = {
  pair: string;
  /** 64 hex chars, or empty when `bookPriced` lists without an oracle. */
  feedId: string;
  /** Price off the order book instead of Pyth (new-token sandbox mode). */
  bookPriced?: boolean;
  /** Leave empty to mint a fresh 6-decimal base mint for this market. */
  baseMint?: string;
  /** Maximum leverage in multiples (2, 5, 10). */
  maxLeverage: number;
  /** Single-step oracle move that trips the breaker, in bps. */
  breakerBps: number;
  maintenanceBps?: number;
  /** Total open-interest cap in USDC (defaults: $1M oracle, $250k book). */
  maxOpenInterestUsd?: number;
  /** Per-trader notional cap in USDC (defaults: $100k oracle, $25k book). */
  maxPositionUsd?: number;
};

export type ListMarketResult = {
  market: string;
  baseMint: string;
  signatures: string[];
  /** True when the market account already existed, so nothing was sent. */
  existing: boolean;
  /** True when this call created the base mint. */
  createdMint: boolean;
};

function assertFeedId(feedId: string) {
  if (!/^[0-9a-fA-F]{64}$/.test(feedId)) {
    throw new Error("Pyth feed id must be 64 hex characters");
  }
}

async function buildMintTransaction(
  wallet: WalletLike,
  mint: Keypair,
  decimals = 6
): Promise<Transaction> {
  const rent = await connection.getMinimumBalanceForRentExemption(MINT_SIZE);
  return new Transaction().add(
    SystemProgram.createAccount({
      fromPubkey: wallet.publicKey,
      newAccountPubkey: mint.publicKey,
      lamports: rent,
      space: MINT_SIZE,
      programId: TOKEN_PROGRAM_ID,
    }),
    createInitializeMintInstruction(
      mint.publicKey,
      decimals,
      wallet.publicKey,
      null,
      TOKEN_PROGRAM_ID
    )
  );
}

export async function listMarket(
  wallet: WalletLike,
  input: ListMarketInput
): Promise<ListMarketResult> {
  const bookPriced = !!input.bookPriced;
  if (bookPriced) {
    // The on-chain program only allows 2x when there is no oracle.
    if (input.maxLeverage !== 2) {
      throw new Error("Book-priced markets are capped at 2x");
    }
  } else {
    assertFeedId(input.feedId);
  }
  const pair = input.pair.trim().toUpperCase();
  // Market.pair is #[max_len(15)] on-chain; a 16th char fails initialize.
  if (!/^[A-Z0-9][A-Z0-9-]{1,14}$/.test(pair)) {
    throw new Error("Pair must be 2–15 characters: letters, digits, hyphen");
  }
  if (![2, 5, 10].includes(input.maxLeverage)) {
    throw new Error("Leverage cap must be 2x, 5x or 10x");
  }
  if (
    !Number.isFinite(input.breakerBps) ||
    input.breakerBps < 100 ||
    input.breakerBps > 5_000
  ) {
    throw new Error("Circuit breaker must be between 1% and 50%");
  }
  if (bookPriced && input.breakerBps > 2_000) {
    // The program caps order-book breakers at 20% (2000 bps).
    throw new Error("Book-priced circuit breaker must be at most 20%");
  }

  // On-chain risk caps, in USDC. Book-priced listings have tighter hard
  // ceilings on-chain; mirror them here so the user sees a clear error before
  // paying for a transaction.
  const defaultOiUsd = bookPriced ? 250_000 : 1_000_000;
  const defaultPosUsd = bookPriced ? 25_000 : 100_000;
  const maxOiUsd = input.maxOpenInterestUsd ?? defaultOiUsd;
  const maxPosUsd = input.maxPositionUsd ?? defaultPosUsd;
  const oiCeiling = bookPriced ? 250_000 : 10_000_000;
  const posCeiling = bookPriced ? 25_000 : 1_000_000;
  if (
    !Number.isFinite(maxOiUsd) ||
    maxOiUsd <= 0 ||
    maxOiUsd > oiCeiling ||
    !Number.isFinite(maxPosUsd) ||
    maxPosUsd <= 0 ||
    maxPosUsd > posCeiling ||
    maxPosUsd > maxOiUsd
  ) {
    throw new Error(
      `Risk caps must satisfy 0 < position <= OI, OI <= $${oiCeiling.toLocaleString()}, position <= $${posCeiling.toLocaleString()}`
    );
  }

  const mint = input.baseMint?.trim() ? null : Keypair.generate();
  const baseMint = mint ? mint.publicKey : new PublicKey(input.baseMint!);
  if (!mint) {
    const baseInfo = await connection.getAccountInfo(baseMint);
    if (!baseInfo) {
      throw new Error(`Base mint ${baseMint.toBase58()} was not found on devnet`);
    }
    if (!baseInfo.owner.equals(TOKEN_PROGRAM_ID)) {
      throw new Error("Base mint must be an SPL Token mint");
    }
  }

  const market = marketPdas.market(baseMint);
  if (await connection.getAccountInfo(market)) {
    return {
      market: market.toBase58(),
      baseMint: baseMint.toBase58(),
      signatures: [],
      existing: true,
      createdMint: false,
    };
  }

  const txs: Transaction[] = [];
  if (mint) txs.push(await buildMintTransaction(wallet, mint));

  const program = getProgram(wallet);
  const maxLeverageBps = input.maxLeverage * 10_000;
  // Initial margin = 1 / cap so the cap is actually reachable, e.g. 2x → 5000.
  const initialBps = Math.floor(10_000 / input.maxLeverage);
  const initTx: Transaction = await program.methods
    .initializeMarket(
      pair,
      bookPriced
        ? PublicKey.default
        : new PublicKey(Buffer.from(input.feedId, "hex")),
      new BN(0),
      new BN(10_000),
      new BN(initialBps),
      new BN(input.maintenanceBps ?? 500),
      baseMint,
      QUOTE_MINT,
      new BN(1),
      new BN(1),
      new BN(maxLeverageBps),
      new BN(input.breakerBps),
      new BN(Math.round(maxOiUsd * 1_000_000)),
      new BN(Math.round(maxPosUsd * 1_000_000))
    )
    .accounts({
      signer: wallet.publicKey,
      market,
      config: CONFIG,
      baseMint,
      quoteMint: QUOTE_MINT,
      requestQueue: marketPdas.requestQueue(market),
      eventQueue: marketPdas.eventQueue(market),
      bids: marketPdas.bids(market),
      asks: marketPdas.asks(market),
      systemProgram: SYSTEM_PROGRAM,
    })
    .transaction();
  initTx.feePayer = wallet.publicKey;
  txs.push(initTx);

  const signatures = await signAndSend(wallet, txs, mint ? [mint] : []);

  return {
    market: market.toBase58(),
    baseMint: baseMint.toBase58(),
    signatures,
    existing: false,
    createdMint: !!mint,
  };
}
