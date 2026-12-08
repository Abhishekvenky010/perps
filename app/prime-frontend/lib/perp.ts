"use client";

import "./polyfill";

import { AnchorProvider, BN, Program } from "@coral-xyz/anchor";
import {
  Connection,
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
  const levels: BookLevel[] = [];
  const max = Math.min(bump, 1 + 64);
  for (let i = 1; i < max; i++) {
    const off = SLAB_HEADER + i * SLAB_NODE;
    if (off + SLAB_NODE > data.length) break;
    if (data[off] !== NODE_LEAF) continue;
    const price = Number(data.readBigUInt64LE(off + 24)) / PRICE_SCALE;
    const quantity = Number(data.readBigUInt64LE(off + 72)) / ONE;
    if (price > 0 && quantity > 0) levels.push({ price, quantity });
  }
  return levels;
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
      openInterest: Number(market.openInterest) / ONE / PRICE_SCALE,
      initialMarginBps: Number(market.initialMarginRate),
      maintenanceBps: Number(market.maintainenceMargin),
      fundingRate: Number(market.fundingRate) / 1e9,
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
  const slippage = 0.005;
  const limit = isLimit
    ? (opts.limitPrice as number)
    : side === "long"
    ? oraclePrice * (1 + slippage)
    : oraclePrice * (1 - slippage);
  // Leave 2% headroom: the program recomputes the initial-margin requirement
  // from the live mark at execution, which can differ slightly from the quote
  // the user saw. Without the buffer a 10x order can fail by a few units.
  const size = (marginUsdc * leverage * 0.98) / (isLimit ? limit : oraclePrice);
  const clientOrderId = Math.floor(Math.random() * 2 ** 40);

  await program.methods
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
      priceUpdate: market.feedAccount,
      systemProgram: new PublicKey("11111111111111111111111111111111"),
    })
    .rpc();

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
  await program.methods
    .closePosition()
    .accounts({
      owner: wallet.publicKey,
      userAccount,
      userPosition,
      market: market.address,
      baseMint: market.baseMint,
      config: CONFIG,
      quoteMint: market.quoteMint,
      priceUpdate: market.feedAccount,
    })
    .rpc();
}

export async function cancelOrders(
  wallet: WalletLike,
  clientOrderIds: number[],
  market: MarketRef = SOL_MARKET
) {
  const program = getProgram(wallet);
  const { userAccount, openOrders } = userPdas(wallet.publicKey, market);
  for (const id of clientOrderIds) {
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
  }
}

export async function deposit(wallet: WalletLike, amountUsdc: number) {
  const program = getProgram(wallet);
  const { userAccount } = userPdas(wallet.publicKey);
  const ata = await getAta(wallet.publicKey);
  await program.methods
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
    .rpc();
}

export async function withdraw(wallet: WalletLike, amountUsdc: number) {
  const program = getProgram(wallet);
  const { userAccount } = userPdas(wallet.publicKey);
  const ata = await getAta(wallet.publicKey);
  await program.methods
    .withdrawCollateral(new BN(Math.round(amountUsdc * ONE)))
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
    .rpc();
}

export async function getAta(owner: PublicKey) {
  const { getAssociatedTokenAddress } = await import("@solana/spl-token");
  return getAssociatedTokenAddress(QUOTE_MINT, owner);
}
