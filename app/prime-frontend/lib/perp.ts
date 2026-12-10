"use client";

import "./polyfill";

import { AnchorProvider, BN, Program } from "@coral-xyz/anchor";
import {
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  VersionedTransaction,
} from "@solana/web3.js";
import idl from "./perp_idl.json";
import devnet from "./devnet.json";

export { BN };

// Devnet by default. Point NEXT_PUBLIC_RPC_URL at Helius or another RPC for
// production traffic; the public endpoint rate-limits aggressive polling.
export const RPC_URL =
  process.env.NEXT_PUBLIC_RPC_URL ?? "https://api.devnet.solana.com";

export const connection = new Connection(RPC_URL, "confirmed");

export const PROGRAM_ID = new PublicKey(devnet.programId);
export const MARKET = new PublicKey(devnet.market);
export const CONFIG = new PublicKey(devnet.config);
export const VAULT = new PublicKey(devnet.vault);
export const INSURANCE_FUND = new PublicKey(devnet.insuranceFund);
export const QUOTE_MINT = new PublicKey(devnet.quoteMint);
export const BASE_MINT = new PublicKey(devnet.baseMint);
export const FEED_ACCOUNT = new PublicKey(devnet.feedAccount);
export const FEED_ID = devnet.feedId;
export const REQUEST_QUEUE = new PublicKey(devnet.requestQueue);
export const EVENT_QUEUE = new PublicKey(devnet.eventQueue);
export const BIDS = new PublicKey(devnet.bids);
export const ASKS = new PublicKey(devnet.asks);
export const TOKEN_PROGRAM = new PublicKey(devnet.tokenProgram);
export const PAIR = "SOL-PERP";

export const ONE = 1_000_000;
export const PRICE_SCALE = 1_000_000_000;

/** Everything a call needs to target one market. Defaults to SOL-PERP. */
export type MarketRef = {
  address: PublicKey;
  pair: string;
  baseMint: PublicKey;
  quoteMint: PublicKey;
  requestQueue: PublicKey;
  eventQueue: PublicKey;
  bids: PublicKey;
  asks: PublicKey;
  feedAccount: PublicKey;
  /** True when the last trade is the mark (no Pyth feed). */
  bookPriced: boolean;
};

export const SOL_MARKET: MarketRef = {
  address: MARKET,
  pair: PAIR,
  baseMint: BASE_MINT,
  quoteMint: QUOTE_MINT,
  requestQueue: REQUEST_QUEUE,
  eventQueue: EVENT_QUEUE,
  bids: BIDS,
  asks: ASKS,
  feedAccount: FEED_ACCOUNT,
  bookPriced: false,
};

export type WalletLike = {
  publicKey: PublicKey;
  signTransaction: <T extends Transaction | VersionedTransaction>(
    tx: T
  ) => Promise<T>;
  signAllTransactions: <T extends Transaction | VersionedTransaction>(
    txs: T[]
  ) => Promise<T[]>;
};

export function getProgram(wallet?: WalletLike | null): any {
  if (wallet?.publicKey) {
    const provider = new AnchorProvider(connection, wallet as any, {
      commitment: "confirmed",
    });
    return new Program(idl as any, provider);
  }
  return new Program(idl as any, { connection } as any);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const isBlockhashError = (e: any) =>
  /Blockhash not found/i.test(e?.message ?? String(e ?? ""));

/** Retry an Anchor .rpc() only on blockhash expiry/node-skew errors. */
async function rpcWithRetry<T>(run: () => Promise<T>): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < 3; i++) {
    try {
      return await run();
    } catch (e: any) {
      lastErr = e;
      if (!isBlockhashError(e)) throw e;
      await sleep(700);
    }
  }
  throw lastErr instanceof Error
    ? lastErr
    : new Error("Blockhash not found — please try again");
}

/**
 * Resilient single-tx send for order placement.
 *
 * Anchor's .rpc() fetches a blockhash, simulates (slow), then opens the
 * wallet popup — if the user pauses to read the request, or the RPC load
 * balancer routes the send to a node that never saw that blockhash, the
 * send dies with "Blockhash not found". Here we instead: fetch a FRESH
 * blockhash immediately before signing, preflight-simulate on it (fast,
 * unsigned) so program errors surface before the popup, sign, then send
 * with skipPreflight and poll status. BlockhashNotFound at send stage
 * retries the whole cycle with a new blockhash (safe: nothing landed).
 */
async function sendSignedTx(
  wallet: WalletLike,
  buildTx: () => Promise<Transaction>
): Promise<string> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    const tx = await buildTx();
    const { blockhash, lastValidBlockHeight } =
      await connection.getLatestBlockhash("confirmed");
    tx.feePayer = wallet.publicKey;
    tx.recentBlockhash = blockhash;

    try {
      // web3 v1.98: second arg is signers, not a config object. Unsigned
      // simulation (no signers) verifies fine and refreshes the blockhash.
      const sim: any = await connection.simulateTransaction(tx);
      if (sim.value?.err) {
        const logs: string[] = sim.value.logs ?? [];
        const code = logs.join("\n").match(/Error Code: (\w+)/)?.[1];
        throw new Error(
          code ?? `Transaction failed: ${JSON.stringify(sim.value.err)}`
        );
      }
    } catch (e: any) {
      if (isBlockhashError(e)) {
        lastErr = e;
        await sleep(700);
        continue;
      }
      throw e;
    }

    const signed = await wallet.signTransaction(tx);
    let sig: string;
    try {
      sig = await connection.sendRawTransaction(signed.serialize(), {
        skipPreflight: true,
        maxRetries: 0,
      });
    } catch (e: any) {
      if (isBlockhashError(e)) {
        lastErr = e;
        await sleep(700);
        continue;
      }
      throw e;
    }

    void lastValidBlockHeight;
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      const st: any = await connection
        .getSignatureStatus(sig)
        .then((r) => r.value)
        .catch(() => null);
      if (st?.err) {
        const txInfo = await connection
          .getTransaction(sig, {
            commitment: "confirmed",
            maxSupportedTransactionVersion: 0,
          })
          .catch(() => null);
        const logs = txInfo?.meta?.logMessages?.join("\n") ?? "";
        const code = logs.match(/Error Code: (\w+)/)?.[1];
        throw new Error(
          code ?? `Transaction failed on-chain: ${JSON.stringify(st.err)}`
        );
      }
      if (
        st?.confirmationStatus === "confirmed" ||
        st?.confirmationStatus === "finalized"
      ) {
        return sig;
      }
      await sleep(1200);
    }
    throw new Error(
      "Transaction sent but not confirmed yet — check Open orders/activity before resubmitting (a resend could duplicate the order)."
    );
  }
  throw lastErr instanceof Error
    ? lastErr
    : new Error("Blockhash not found — please try again");
}

export function userPdas(owner: PublicKey, market: MarketRef = SOL_MARKET) {
  return {
    userAccount: PublicKey.findProgramAddressSync(
      [Buffer.from("user_account"), owner.toBuffer()],
      PROGRAM_ID
    )[0],
    userPosition: PublicKey.findProgramAddressSync(
      [Buffer.from("user_position"), owner.toBuffer(), market.address.toBuffer()],
      PROGRAM_ID
    )[0],
    openOrders: PublicKey.findProgramAddressSync(
      [Buffer.from("open_orders"), owner.toBuffer(), market.address.toBuffer()],
      PROGRAM_ID
    )[0],
  };
}

export function decodePriceUpdate(data: Buffer) {
  const price = data.readBigInt64LE(73);
  const conf = data.readBigUInt64LE(81);
  const exponent = data.readInt32LE(89);
  const publishTime = Number(data.readBigInt64LE(93));
  const scale = 10n ** BigInt(Math.abs(exponent));
  const human = (v: bigint) =>
    exponent < 0 ? Number(v) / Number(scale) : Number(v) * Number(scale);
  return { price: human(price), conf: human(conf), publishTime };
}

export async function fetchOracle(market: MarketRef = SOL_MARKET) {
  // Book-priced markets have no Pyth feed: the last trade is the mark. A new
  // listing has no mark until the creator seeds liquidity, so callers should
  // treat the thrown error as "price discovery in progress".
  if (market.bookPriced || market.feedAccount.equals(PublicKey.default)) {
    const program = getProgram();
    const account: any = await program.account.market.fetch(market.address);
    const price = Number(account.lastPrice) / PRICE_SCALE;
    if (!(price > 0)) {
      throw new Error(
        "No trade yet — the creator must seed the first quote on the maker desk"
      );
    }
    return {
      price,
      conf: 0,
      publishTime: Number(account.lastTradedTs ?? 0),
    };
  }
  const info = await connection.getAccountInfo(market.feedAccount);
  if (!info) throw new Error("Pyth price account not found");
  return decodePriceUpdate(info.data);
}

const ORDER_SIZE = 56;
const ORDERS_OFFSET = 80;
const CLIENT_IDS_OFFSET = ORDERS_OFFSET + ORDER_SIZE * 64;

export type OpenOrder = {
  index: number;
  side: "bid" | "ask";
  position: "long" | "short";
  quantity: number;
  limitPrice: number;
  lockedMargin: number;
  clientOrderId: number;
  status: number;
};

export function decodeOpenOrders(data: Buffer): OpenOrder[] {
  if (data.length < CLIENT_IDS_OFFSET + 8 * 64) return [];
  const out: OpenOrder[] = [];
  for (let i = 0; i < 64; i++) {
    const base = ORDERS_OFFSET + i * ORDER_SIZE;
    const status = data[base];
    if (status !== 1 && status !== 2) continue; // PENDING / OPEN
    const clientOrderId = Number(data.readBigUInt64LE(CLIENT_IDS_OFFSET + i * 8));
    out.push({
      index: i,
      side: data[base + 1] === 0 ? "bid" : "ask",
      position: data[base + 3] === 0 ? "short" : "long",
      quantity: Number(data.readBigUInt64LE(base + 8)) / ONE,
      limitPrice: Number(data.readBigUInt64LE(base + 48)) / PRICE_SCALE,
      lockedMargin: Number(data.readBigUInt64LE(base + 40)) / ONE,
      clientOrderId,
      status,
    });
  }
  return out;
}

// ── on-chain book ────────────────────────────────────────────────────────────
// The slab is a raw bytemuck layout:
//   header @0  (root, order_count, bump_index, free_len, free_head) 40 bytes
//   node i @40 + i*128: tag@0, key(u128)@16, owner@40, quantity@72, order_id@80
// A LEAF (tag 3) is a resting order; its price is the high 64 bits of `key`.
const SLAB_HEADER = 40;
const SLAB_NODE = 128;
const NODE_LEAF = 3;

export type BookLevel = { price: number; quantity: number };
export type Book = { bids: BookLevel[]; asks: BookLevel[] };

function decodeSlabLevels(data: Buffer): BookLevel[] {
  if (data.length < SLAB_HEADER + SLAB_NODE) return [];
  const bump = Number(data.readBigUInt64LE(16));
  // Aggregate per price: several resting orders can share a level, and the
  // renderer keys rows by price.
  const byPrice = new Map<number, number>();
  const max = Math.min(bump, 1 + 64);
  for (let i = 1; i < max; i++) {
    const off = SLAB_HEADER + i * SLAB_NODE;
    if (off + SLAB_NODE > data.length) break;
    if (data[off] !== NODE_LEAF) continue;
    const price = Number(data.readBigUInt64LE(off + 24)) / PRICE_SCALE;
    const quantity = Number(data.readBigUInt64LE(off + 72)) / ONE;
    if (price > 0 && quantity > 0) {
      byPrice.set(price, (byPrice.get(price) ?? 0) + quantity);
    }
  }
  return [...byPrice.entries()].map(([price, quantity]) => ({
    price,
    quantity,
  }));
}

export async function fetchBook(
  market: MarketRef = SOL_MARKET
): Promise<Book> {
  const [bidsInfo, asksInfo] = await Promise.all([
    connection.getAccountInfo(market.bids),
    connection.getAccountInfo(market.asks),
  ]);
  const bids = bidsInfo ? decodeSlabLevels(bidsInfo.data) : [];
  const asks = asksInfo ? decodeSlabLevels(asksInfo.data) : [];
  // Best bid is the highest key, best ask the lowest.
  bids.sort((a, b) => b.price - a.price);
  asks.sort((a, b) => a.price - b.price);
  return { bids, asks };
}

// ── recent program activity ─────────────────────────────────────────────────
// Anchor writes `Program log: Instruction: <Name>` for every instruction, so we
// can label recent transactions without a backend or an indexer.
export type Activity = {
  signature: string;
  blockTime: number | null;
  instruction: string | null;
  signer: string | null;
  fills: { price: number; quantity: number }[];
};

const INSTRUCTION_LABEL: Record<string, string> = {
  PlacePerpOrder: "place order",
  ProcessRequest: "match request",
  ConsumeEvents: "settle fills",
  CancelOrder: "cancel order",
  ClosePosition: "close position",
  DepositCollateral: "deposit",
  WithdrawCollateral: "withdraw",
  LiquidatePosition: "liquidate",
  CreateOpenOrdersAccount: "open orders",
  InitializeUserPosition: "open position",
};

const instructionCache = new Map<string, string | null>();
const fillsCache = new Map<string, { price: number; quantity: number }[]>();
const signerCache = new Map<string, string | null>();

export async function fetchActivity(limit = 8): Promise<Activity[]> {
  const signatures = await connection.getSignaturesForAddress(PROGRAM_ID, {
    limit: limit + 2,
  });
  const recent = signatures.slice(0, limit);

  return Promise.all(
    recent.map(async (s) => {
      let instruction: string | null = instructionCache.get(s.signature) ?? null;
      const fills = fillsCache.get(s.signature) ?? [];
      let signer: string | null = signerCache.get(s.signature) ?? null;

      if (!instructionCache.has(s.signature)) {
        try {
          const tx = await connection.getParsedTransaction(s.signature, {
            maxSupportedTransactionVersion: 0,
            commitment: "confirmed",
          });
          // Parsed tx not visible yet (confirm lag): leave uncached so the
          // next poll refetches instead of poisoning the cache forever.
          if (!tx) throw new Error("parsed tx not available yet");
          const logs = tx?.meta?.logMessages ?? [];
          for (const line of logs) {
            const m = /^Program log: Instruction: (\w+)/.exec(line);
            if (m) {
              instruction = INSTRUCTION_LABEL[m[1]] ?? m[1];
            }
            // consume_events logs each settlement; surface it as tape data.
            const f = /^Program log: filled: price (\d+) qty (\d+)/.exec(line);
            if (f) {
              fills.push({
                price: Number(f[1]) / PRICE_SCALE,
                quantity: Number(f[2]) / ONE,
              });
            }
          }
          signer =
            tx?.transaction.message.accountKeys[0]?.pubkey?.toBase58() ?? null;
        } catch {
          instruction = null;
          signer = null;
          // Do not cache failures: the next poll retries the fetch.
          return {
            signature: s.signature,
            blockTime: s.blockTime ?? null,
            instruction,
            signer,
            fills: [],
          };
        }
        instructionCache.set(s.signature, instruction);
        fillsCache.set(s.signature, fills);
        signerCache.set(s.signature, signer);
      }

      return {
        signature: s.signature,
        blockTime: s.blockTime ?? null,
        instruction,
        signer,
        fills,
      };
    })
  );
}

export async function fetchSnapshot(
  owner?: PublicKey | null,
  marketRef: MarketRef = SOL_MARKET
) {
  const program = getProgram();
  const market: any = await program.account.market.fetch(marketRef.address);

  let userAccount: any = null;
  let position: any = null;
  let openOrders: OpenOrder[] = [];
  let vaultBalance = 0;
  let walletBalance = 0;

  // Vault TVL is public protocol state, so load it even before a wallet
  // connects.
  const vaultInfoPromise = connection
    .getTokenAccountBalance(VAULT)
    .catch(() => null);

  if (owner) {
    const { userAccount: ua, userPosition: up, openOrders: oo } = userPdas(
      owner,
      marketRef
    );
    const [uaInfo, upInfo, ooInfo, vaultInfo] = await Promise.all([
      connection.getAccountInfo(ua),
      connection.getAccountInfo(up),
      connection.getAccountInfo(oo),
      vaultInfoPromise,
    ]);
    if (uaInfo) userAccount = program.coder.accounts.decode("userAccount", uaInfo.data);
    if (upInfo) position = program.coder.accounts.decode("userPosition", upInfo.data);
    if (ooInfo) openOrders = decodeOpenOrders(ooInfo.data);
    vaultBalance = vaultInfo ? Number(vaultInfo.value.amount) / ONE : 0;
    const walletAta = await getAta(owner).catch(() => null);
    if (walletAta) {
      const ataInfo = await connection
        .getTokenAccountBalance(walletAta)
        .catch(() => null);
      if (ataInfo) walletBalance = Number(ataInfo.value.amount) / ONE;
    }
  } else {
    const vaultInfo = await vaultInfoPromise;
    vaultBalance = vaultInfo ? Number(vaultInfo.value.amount) / ONE : 0;
  }

  return {
    market: {
      pair: market.pair as string,
      oraclePrice: Number(market.lastOraclePrice) / PRICE_SCALE,
      lastPrice: Number(market.lastPrice) / PRICE_SCALE,
      // On-chain OI is base quantity (1e6 = 1 base); express it as USD
      // notional so it matches the market studio's position-scan view.
      openInterest:
        (Number(market.openInterest) / ONE) *
        (Number(market.lastPrice) / PRICE_SCALE),
      initialMarginBps: Number(market.initialMarginRate),
      maintenanceBps: Number(market.maintainenceMargin),
      // Fraction of notional per funding interval (scaled 1e6 on-chain).
      fundingRate: Number(market.fundingRate) / 1e6,
      sequence: Number(market.sequence),
    },
    userAccount: userAccount
      ? {
          total: Number(userAccount.totalCollateral) / ONE,
          available: Number(userAccount.availableCollateral) / ONE,
          locked: Number(userAccount.lockedCollateral) / ONE,
        }
      : null,
    position: position
      ? {
          quantity: Number(position.quantity) / ONE,
          collateral: Number(position.collateral) / ONE,
          entryPrice: Number(position.avgEntryPrice) / PRICE_SCALE,
        }
      : null,
    openOrders,
    vaultBalance,
    walletBalance,
  };
}

/**
 * Gross open interest for the market, read from the position accounts the
 * program owns. There are only a handful on devnet, so a client-side scan is
 * cheaper and more honest than trusting a cached number.
 */
export async function fetchOpenInterest(market: MarketRef = SOL_MARKET) {
  const program = getProgram();
  const positions = await program.account.userPosition.all([
    { memcmp: { offset: 8, bytes: market.address.toBase58() } },
  ]);
  let quantity = 0;
  let count = 0;
  for (const { account } of positions as any[]) {
    const qty = Number(account.quantity) / ONE;
    if (!qty) continue;
    count += 1;
    quantity += Math.abs(qty);
  }
  return { quantity, count };
}

export async function ensureOpenOrders(
  wallet: WalletLike,
  market: MarketRef = SOL_MARKET
) {
  const { openOrders } = userPdas(wallet.publicKey, market);
  if (await connection.getAccountInfo(openOrders)) return;
  const program = getProgram(wallet);
  await program.methods
    .createOpenOrdersAccount()
    .accounts({
      signer: wallet.publicKey,
      openOrdersAccount: openOrders,
      market: market.address,
      systemProgram: new PublicKey("11111111111111111111111111111111"),
    })
    .rpc();
}

export async function placeOrder(
  wallet: WalletLike,
  opts: {
    side: "long" | "short";
    marginUsdc: number;
    leverage: number;
    oraclePrice: number;
    /** Rest on the book at this price instead of crossing immediately. */
    limitPrice?: number;
  },
  market: MarketRef = SOL_MARKET
) {
  const program = getProgram(wallet);
  const { userAccount, userPosition, openOrders } = userPdas(
    wallet.publicKey,
    market
  );
  await ensureOpenOrders(wallet, market);

  const { side, marginUsdc, leverage, oraclePrice } = opts;
  const isLimit = typeof opts.limitPrice === "number" && opts.limitPrice > 0;
  if (market.bookPriced && !isLimit) {
    throw new Error(
      "This market is priced by its order book — use a limit price"
    );
  }
  const slippage = 0.005;
  const limit = isLimit
    ? (opts.limitPrice as number)
    : side === "long"
    ? oraclePrice * (1 + slippage)
    : oraclePrice * (1 - slippage);
  // Size against the program's worst case: the initial-margin check uses
  // max(limit, mark) for asks and the limit for bids, while the leverage
  // cap always uses the mark. Sizing by max(limit, mark) satisfies both
  // checks at any limit the user picks. Leave 2% headroom for the mark
  // moving between quote and execution.
  const sizingPrice = isLimit ? Math.max(limit, oraclePrice) : oraclePrice;
  const size = (marginUsdc * leverage * 0.98) / sizingPrice;
  const clientOrderId = Math.floor(Math.random() * 2 ** 40);

  await sendSignedTx(wallet, () =>
    program.methods
      .placePerpOrder(
        market.pair,
        new BN(Math.round(limit * PRICE_SCALE)),
        new BN(Math.round(size * ONE)),
        { [side === "long" ? "bid" : "ask"]: {} } as any,
        { [side]: {} } as any,
        new BN(Math.round(marginUsdc * ONE)),
        { [isLimit ? "limitOrder" : "marketOrder"]: {} } as any,
        new BN(clientOrderId)
      )
      .accounts({
        owner: wallet.publicKey,
        config: CONFIG,
        quoteMint: market.quoteMint,
        baseMint: market.baseMint,
        market: market.address,
        userAccount,
        userPosition,
        openOrdersAccount: openOrders,
        requestQueue: market.requestQueue,
        // The program ignores this account on book-priced markets.
        priceUpdate: market.bookPriced ? CONFIG : market.feedAccount,
        systemProgram: new PublicKey("11111111111111111111111111111111"),
      })
      .transaction()
  );

  // The request is queued on-chain; keeper/cranker.ts matches it against the
  // book and settles the fill. A limit order that does not cross rests in the
  // slab until it fills or the user cancels it. Nothing is custodial in between.
  return { size, limit, clientOrderId, resting: isLimit };
}

export async function closePosition(
  wallet: WalletLike,
  market: MarketRef = SOL_MARKET
) {
  const program = getProgram(wallet);
  const { userAccount, userPosition } = userPdas(wallet.publicKey, market);
  await rpcWithRetry(() =>
    program.methods
      .closePosition()
      .accounts({
      owner: wallet.publicKey,
      userAccount,
      userPosition,
      market: market.address,
      baseMint: market.baseMint,
      config: CONFIG,
      quoteMint: market.quoteMint,
      priceUpdate: market.bookPriced ? CONFIG : market.feedAccount,
    })
      .rpc()
  );
}

export async function cancelOrders(
  wallet: WalletLike,
  clientOrderIds: number[],
  market: MarketRef = SOL_MARKET
) {
  const program = getProgram(wallet);
  const { userAccount, openOrders } = userPdas(wallet.publicKey, market);
  let succeeded = 0;
  const failures: string[] = [];
  for (const id of clientOrderIds) {
    try {
      await program.methods
        .cancelOrder(new BN(id))
        .accounts({
          user: wallet.publicKey,
          market: market.address,
          requestQueue: market.requestQueue,
          userGlobalAccount: userAccount,
          openOrdersAccount: openOrders,
        })
        .rpc();
      succeeded++;
    } catch (e: any) {
      // e.g. the order filled between decode and send — keep cancelling rest.
      failures.push(e?.message ?? String(e));
    }
  }
  if (failures.length) {
    throw new Error(
      `${failures.length} cancel(s) failed (${succeeded} succeeded): ${failures[0]}`
    );
  }
}

export async function deposit(wallet: WalletLike, amountUsdc: number) {
  const program = getProgram(wallet);
  const { userAccount } = userPdas(wallet.publicKey);
  const ata = await getAta(wallet.publicKey);
  await rpcWithRetry(() =>
    program.methods
      .depositCollateral(new BN(Math.round(amountUsdc * ONE)))
      .accounts({
      owner: wallet.publicKey,
      userAccount,
      config: CONFIG,
      vault: VAULT,
      tokenMint: QUOTE_MINT,
      userAta: ata,
      tokenProgram: TOKEN_PROGRAM,
      associatedTokenProgram: new PublicKey(
        "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"
      ),
      systemProgram: new PublicKey("11111111111111111111111111111111"),
    })
      .rpc()
  );
}

export async function withdraw(wallet: WalletLike, amountUsdc: number) {
  const program = getProgram(wallet);
  const { userAccount } = userPdas(wallet.publicKey);
  const ata = await getAta(wallet.publicKey);
  const requested = Math.round(amountUsdc * ONE);
  const sig: string = await rpcWithRetry(() =>
    program.methods
      .withdrawCollateral(new BN(requested))
      .accounts({
      owner: wallet.publicKey,
      userAta: ata,
      userAccount,
      config: CONFIG,
      vault: VAULT,
      vaultMint: QUOTE_MINT,
      tokenProgram: TOKEN_PROGRAM,
      associatedTokenProgram: new PublicKey(
        "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"
      ),
    })
      .rpc()
  );

  // The program can pay pro-rata when the vault is undercollateralised; the
  // log line carries the exact payout. Older program versions log nothing
  // and always paid in full, hence the fallback.
  let payout = requested;
  try {
    const tx = await connection.getTransaction(sig, {
      maxSupportedTransactionVersion: 0,
      commitment: "confirmed",
    });
    for (const line of tx?.meta?.logMessages ?? []) {
      const m = line.match(/withdraw: requested (\d+) payout (\d+)/);
      if (m) payout = Number(m[2]);
    }
  } catch {
    // Fall back to the requested amount; the balance refresh will tell.
  }
  return { requestedUsdc: requested / ONE, payoutUsdc: payout / ONE };
}

export async function getAta(owner: PublicKey) {
  const { getAssociatedTokenAddress } = await import("@solana/spl-token");
  return getAssociatedTokenAddress(QUOTE_MINT, owner);
}

// ── batched maker flow ──────────────────────────────────────────────────────
// Wallets prompt once per transaction; a maker ladder needs 2–6. Build them
// all, sign in one `signAllTransactions` call, then send sequentially.

export async function signAndSend(
  wallet: WalletLike,
  txs: Transaction[],
  extraSigners: Keypair[] = []
): Promise<string[]> {
  if (!txs.length) return [];
  const signatures: string[] = [];
  const failures: string[] = [];
  // Sign+send in small chunks with a fresh blockhash each: one shared
  // blockhash for a long sequential batch expires mid-flight, and one
  // failing tx (e.g. an order filled between decode and send) must not
  // strand the rest of the batch.
  const CHUNK = 4;
  for (let start = 0; start < txs.length; start += CHUNK) {
    const chunk = txs.slice(start, start + CHUNK);
    const { blockhash, lastValidBlockHeight } =
      await connection.getLatestBlockhash("confirmed");
    for (const tx of chunk) {
      tx.feePayer = wallet.publicKey;
      tx.recentBlockhash = blockhash;
    }
    if (start === 0 && extraSigners.length) chunk[0].partialSign(...extraSigners);
    const signed = wallet.signAllTransactions
      ? await wallet.signAllTransactions(chunk)
      : await Promise.all(chunk.map((t) => wallet.signTransaction(t)));
    // Some wallets rebuild the signature list; re-add any extra signers.
    if (start === 0 && extraSigners.length) signed[0].partialSign(...extraSigners);
    for (const tx of signed) {
      try {
        let sig: string;
        try {
          sig = await connection.sendRawTransaction(tx.serialize(), {
            maxRetries: 3,
            skipPreflight: false,
          });
        } catch (e: any) {
          if (!isBlockhashError(e)) throw e;
          // Blockhash aged out / node skew: fresh blockhash + re-sign this
          // one tx (signatures cleared — the blockhash is part of the
          // signed message), then resend. Extra signers re-applied.
          const fresh = await connection.getLatestBlockhash("confirmed");
          tx.recentBlockhash = fresh.blockhash;
          tx.signatures = tx.signatures.map((sg) => ({
            signature: null,
            publicKey: sg.publicKey,
          }));
          const resigned = await wallet.signTransaction(tx);
          if (extraSigners.length && tx === signed[0]) {
            resigned.partialSign(...extraSigners);
          }
          sig = await connection.sendRawTransaction(resigned.serialize(), {
            maxRetries: 3,
            skipPreflight: false,
          });
          await connection.confirmTransaction(
            {
              signature: sig,
              blockhash: fresh.blockhash,
              lastValidBlockHeight: fresh.lastValidBlockHeight,
            },
            "confirmed"
          );
          signatures.push(sig);
          continue;
        }
        await connection.confirmTransaction(
          { signature: sig, blockhash, lastValidBlockHeight },
          "confirmed"
        );
        signatures.push(sig);
      } catch (e: any) {
        failures.push(e?.message ?? String(e));
      }
    }
  }
  if (failures.length) {
    throw new Error(
      `${failures.length}/${txs.length} transaction(s) failed (${signatures.length} succeeded): ${failures[0]}`
    );
  }
  return signatures;
}

export type QuoteLadderOptions = {
  /** Collateral locked per order, in USDC. */
  marginPerLevel: number;
  /** Per-order leverage; clamped to the market's cap before sending. */
  leverage: number;
  /** Half-spread of the innermost level, in bps. */
  spreadBps: number;
  /** Number of price levels per side (1–3). */
  levels: number;
  /** Oracle mark, used to price the ladder. */
  oraclePrice: number;
};

/**
 * Quote `levels` bids and asks around the live mark with the connected wallet.
 * Every level is a normal limit order: it locks margin, rests in the slab and
 * is matched by the cranker, exactly like a user order.
 */
export async function placeQuoteLadder(
  wallet: WalletLike,
  opts: QuoteLadderOptions,
  market: MarketRef = SOL_MARKET
) {
  if (!(opts.oraclePrice > 0)) throw new Error("No oracle price yet");
  if (!(opts.marginPerLevel > 0)) throw new Error("Margin per level must be > 0");
  if (opts.levels < 1 || opts.levels > 3) throw new Error("Levels must be 1–3");

  const program = getProgram(wallet);
  const { userAccount, userPosition, openOrders } = userPdas(
    wallet.publicKey,
    market
  );

  const marketAccount: any = await program.account.market.fetch(market.address);
  const cap = Number(marketAccount.maxLeverageBps) / 10_000;
  const leverage = Math.min(opts.leverage, cap);
  if (!(leverage >= 1)) throw new Error("Market cap is below 1x");

  // Surface insufficient collateral before the wallet popup, not after.
  const uaInfo = await connection.getAccountInfo(userAccount);
  if (!uaInfo) throw new Error("Deposit USDC first — no margin account yet");
  const ua: any = program.coder.accounts.decode("userAccount", uaInfo.data);
  const available = Number(ua.availableCollateral) / ONE;
  const needed = opts.marginPerLevel * opts.levels * 2;
  if (available + 1e-6 < needed) {
    throw new Error(
      `Need $${needed.toLocaleString()} available, have $${available.toLocaleString()}`
    );
  }

  const txs: Transaction[] = [];
  if (!(await connection.getAccountInfo(openOrders))) {
    const ix = await program.methods
      .createOpenOrdersAccount()
      .accounts({
        signer: wallet.publicKey,
        openOrdersAccount: openOrders,
        market: market.address,
        systemProgram: new PublicKey("11111111111111111111111111111111"),
      })
      .instruction();
    txs.push(new Transaction().add(ix));
  }

  const build = async (side: "long" | "short", limit: number) => {
    const margin = Math.round(opts.marginPerLevel * ONE);
    // Size each rung by max(level limit, reference mark) — the program's
    // worst-case price for its margin + leverage checks — so a ladder rung
    // far from the reference still passes placement.
    const size =
      (opts.marginPerLevel * leverage * 0.98) /
      Math.max(limit, opts.oraclePrice);
    const ix = await program.methods
      .placePerpOrder(
        market.pair,
        new BN(Math.round(limit * PRICE_SCALE)),
        new BN(Math.round(size * ONE)),
        { [side === "long" ? "bid" : "ask"]: {} } as any,
        { [side]: {} } as any,
        new BN(margin),
        { limitOrder: {} } as any,
        new BN(Math.floor(Math.random() * 2 ** 40))
      )
      .accounts({
        owner: wallet.publicKey,
        config: CONFIG,
        quoteMint: market.quoteMint,
        baseMint: market.baseMint,
        market: market.address,
        userAccount,
        userPosition,
        openOrdersAccount: openOrders,
        requestQueue: market.requestQueue,
        priceUpdate: market.bookPriced ? CONFIG : market.feedAccount,
        systemProgram: new PublicKey("11111111111111111111111111111111"),
      })
      .instruction();
    txs.push(new Transaction().add(ix));
  };

  for (let i = 0; i < opts.levels; i++) {
    const bps = opts.spreadBps * (i + 1);
    const bid = opts.oraclePrice * (1 - bps / 10_000);
    const ask = opts.oraclePrice * (1 + bps / 10_000);
    await build("long", bid);
    await build("short", ask);
  }

  const signatures = await signAndSend(wallet, txs);
  return { signatures, leverage, orders: opts.levels * 2, locked: needed };
}

/** Cancel every resting/pending order in one batched signature. */
export async function cancelAllOrders(
  wallet: WalletLike,
  market: MarketRef = SOL_MARKET
) {
  const program = getProgram(wallet);
  const { userAccount, openOrders } = userPdas(wallet.publicKey, market);
  const info = await connection.getAccountInfo(openOrders);
  if (!info) return { canceled: 0, signatures: [] as string[] };
  const orders = decodeOpenOrders(info.data);
  if (!orders.length) return { canceled: 0, signatures: [] as string[] };

  const txs: Transaction[] = [];
  for (const order of orders) {
    const ix = await program.methods
      .cancelOrder(new BN(order.clientOrderId))
      .accounts({
        user: wallet.publicKey,
        market: market.address,
        requestQueue: market.requestQueue,
        userGlobalAccount: userAccount,
        openOrdersAccount: openOrders,
      })
      .instruction();
    txs.push(new Transaction().add(ix));
  }
  const signatures = await signAndSend(wallet, txs);
  return { canceled: orders.length, signatures };
}
