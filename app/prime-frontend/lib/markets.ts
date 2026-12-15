"use client";

/**
 * Market registry.
 *
 * Markets are discovered from the program itself (`program.account.market.all`)
 * rather than a hard-coded list, so anything listed through `initialize_market`
 * shows up in the terminal and the Studio without a redeploy. Only the oracle
 * account is derived locally: Pyth's push-oracle PDA for a feed id.
 */

import { PublicKey } from "@solana/web3.js";
import devnet from "./devnet.json";
import { connection, getProgram, PROGRAM_ID, type MarketRef } from "./perp";

export const PYTH_PUSH_PROGRAM = new PublicKey(
  "pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT"
);

/** Pyth push-oracle feed account: seeds = [u16 shard, 32-byte feed id]. */
export function priceFeedPda(feedId: string, shard = 0): PublicKey {
  const shardBuf = Buffer.alloc(2);
  shardBuf.writeUInt16LE(shard, 0);
  return PublicKey.findProgramAddressSync(
    [shardBuf, Buffer.from(feedId, "hex")],
    PYTH_PUSH_PROGRAM
  )[0];
}

export type MarketMeta = {
  address: string;
  pair: string;
  baseMint: string;
  quoteMint: string;
  requestQueue: string;
  eventQueue: string;
  bids: string;
  asks: string;
  feedId: string;
  feedAccount: string;
  /** True when the market has no Pyth feed and prices off its own book. */
  bookPriced: boolean;
  initialBps: number;
  maintenanceBps: number;
  /** Sandbox leverage cap, scaled by 10_000 (20_000 == 2x). */
  maxLeverageBps: number;
  /** Circuit-breaker band in bps (0 disables). */
  circuitBreakerBps: number;
  /** On-chain open-interest cap in USDC (0 = unlimited legacy account). */
  maxOpenInterestUsd: number;
  /** On-chain per-trader notional cap in USDC (0 = unlimited). */
  maxPositionUsd: number;
  /** True when the market no longer accepts new exposure. */
  closeOnly: boolean;
  lastPrice: number;
  lastOraclePrice: number;
  sequence: number;
  /** Base-quantity open interest scaled 1e6 (0 = no open positions). */
  openInterest: number;
  /** Unix seconds of the last fill (0 = never traded). */
  lastTradedTs: number;
  /** How many on-chain listings share this pair in the collapsed view. */
  listings: number;
};

export type FeedInfo = {
  id: string;
  symbol: string;
  name: string;
  blurb: string;
  /** Notional cap the Studio advertises for this market, in USDC. */
  capacity: number;
};

/**
 * Feeds this deployment's Pyth entitlement can verify. A listed market whose
 * feed is not pushed yet simply has no mark price until a keeper pushes it.
 */
export const FEED_CATALOG: FeedInfo[] = [
  {
    id: "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d",
    symbol: "SOL",
    name: "Solana",
    blurb: "The benchmark market. Deepest book, tightest spread.",
    capacity: 2_000_000,
  },
  {
    id: "0bbf28e9a841a1cc788f6a361b17ca072d0ea3098a1e5df1c3922d06719579ff",
    symbol: "PYTH",
    name: "Pyth Network",
    blurb: "Long-tail listing: the oracle's own token, live on devnet.",
    capacity: 250_000,
  },
  {
    id: "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43",
    symbol: "BTC",
    name: "Bitcoin",
    blurb: "Blue-chip feed. One command to list, no governance vote.",
    capacity: 1_000_000,
  },
  {
    id: "ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace",
    symbol: "ETH",
    name: "Ether",
    blurb: "Same engine, different feed id, independent risk.",
    capacity: 1_000_000,
  },
  {
    id: "c9d8b075a5c69303365ae23633d4e085199bf5c520a3b90fed1322a0342ffc33",
    symbol: "WBTC",
    name: "Wrapped BTC",
    blurb: "A second BTC feed, its own market and its own insurance.",
    capacity: 500_000,
  },
];

export function feedSymbol(feedId: string) {
  return (
    FEED_CATALOG.find((f) => f.id.toLowerCase() === feedId.toLowerCase())
      ?.symbol ?? `${feedId.slice(0, 4)}…`
  );
}

export function feedCapacity(feedId: string) {
  return (
    FEED_CATALOG.find((f) => f.id.toLowerCase() === feedId.toLowerCase())
      ?.capacity ?? 100_000
  );
}

export const CANONICAL_MARKET = devnet.market;

/**
 * Allocated size of a Market account on the current layout (8-byte
 * discriminator + 426-byte struct, including the risk-cap fields). Legacy
 * accounts must be grown with `migrate_market` before they show up here.
 */
export const MARKET_ACCOUNT_SIZE = 434;

function metaFromAccount(publicKey: PublicKey, a: any): MarketMeta {
  const feedId = Buffer.from((a.oraclePriceFeed as PublicKey).toBytes()).toString(
    "hex"
  );
  const bookPriced = (a.oraclePriceFeed as PublicKey).equals(PublicKey.default);
  return {
    address: publicKey.toBase58(),
    pair: a.pair as string,
    baseMint: (a.baseMint as PublicKey).toBase58(),
    quoteMint: (a.quoteMint as PublicKey).toBase58(),
    requestQueue: (a.requestQueue as PublicKey).toBase58(),
    eventQueue: (a.eventQueue as PublicKey).toBase58(),
    bids: (a.bids as PublicKey).toBase58(),
    asks: (a.asks as PublicKey).toBase58(),
    feedId,
    feedAccount: bookPriced
      ? PublicKey.default.toBase58()
      : priceFeedPda(feedId).toBase58(),
    bookPriced,
    initialBps: Number(a.initialMarginRate),
    maintenanceBps: Number(a.maintainenceMargin),
    maxLeverageBps: Number(a.maxLeverageBps),
    circuitBreakerBps: Number(a.circuitBreakerBps),
    maxOpenInterestUsd: Number(a.maxOpenInterest ?? 0) / 1e6,
    maxPositionUsd: Number(a.maxPositionNotional ?? 0) / 1e6,
    closeOnly: isCloseOnly(a.status),
    lastPrice: Number(a.lastPrice) / 1e9,
    lastOraclePrice: Number(a.lastOraclePrice) / 1e9,
    sequence: Number(a.sequence),
    openInterest: Number(a.openInterest ?? 0) / 1e6,
    lastTradedTs: Number(a.lastTradedTs ?? 0),
    listings: 1,
  };
}

/** Pick the listing that best represents a pair in the market switcher. */
function preferListing(a: MarketMeta, b: MarketMeta): MarketMeta {
  // The market pinned in devnet.json is the canonical one for its pair.
  if (a.address === CANONICAL_MARKET) return a;
  if (b.address === CANONICAL_MARKET) return b;
  // An active listing beats a dead test/legacy account.
  const aActive = a.openInterest > 0 || a.lastPrice > 0;
  const bActive = b.openInterest > 0 || b.lastPrice > 0;
  if (aActive !== bActive) return aActive ? a : b;
  // Then the most recently traded, then the newest listing.
  if (a.lastTradedTs !== b.lastTradedTs) {
    return a.lastTradedTs > b.lastTradedTs ? a : b;
  }
  if (a.sequence !== b.sequence) return a.sequence > b.sequence ? a : b;
  return a.address <= b.address ? a : b;
}

/** Anchor decodes fieldless enums as `{ active: {} }`; tolerate raw strings. */
function isCloseOnly(status: unknown): boolean {
  if (!status) return false;
  if (typeof status === "string") return status === "closeOnly";
  return Object.prototype.hasOwnProperty.call(status, "closeOnly");
}

/**
 * One entry per pair for the trading UI. Permissionless listing means the same
 * pair can exist on several base mints; showing every one turns the market
 * switcher into noise. Collapse by pair and keep the most useful listing:
 * the canonical market first, then one with open interest, then the most
 * recently traded, then the newest. Pass `pin` to keep a specific listing
 * visible (for example the one in `/app?market=...`).
 *
 * Use `fetchAllMarkets` when every on-chain listing must be shown.
 */
export async function fetchMarkets(pin?: string): Promise<MarketMeta[]> {
  const groups = new Map<string, MarketMeta[]>();
  for (const m of await fetchAllMarkets()) {
    const key = m.pair.toUpperCase();
    const group = groups.get(key);
    if (group) group.push(m);
    else groups.set(key, [m]);
  }
  const list: MarketMeta[] = [];
  for (const group of groups.values()) {
    const pinned = pin ? group.find((m) => m.address === pin) : undefined;
    const chosen = pinned ?? group.reduce(preferListing);
    list.push({ ...chosen, listings: group.length });
  }
  return list.sort((a, b) =>
    a.pair === "SOL-PERP" ? -1 : b.pair === "SOL-PERP" ? 1 : a.pair.localeCompare(b.pair)
  );
}

/** Every on-chain listing, uncollapsed. */
export async function fetchAllMarkets(): Promise<MarketMeta[]> {
  const program = getProgram();
  const all = (await program.account.market.all([
    { dataSize: MARKET_ACCOUNT_SIZE },
  ])) as any[];
  const byAddress = new Map<string, MarketMeta>();
  for (const { publicKey, account } of all) {
    const meta = metaFromAccount(publicKey, account);
    byAddress.set(meta.address, meta);
  }
  return [...byAddress.values()];
}

export async function fetchMarket(address: string): Promise<MarketMeta | null> {
  const program = getProgram();
  const info = await connection.getAccountInfo(new PublicKey(address));
  if (!info) return null;
  const account = program.coder.accounts.decode("market", info.data);
  return metaFromAccount(new PublicKey(address), account);
}

/** Narrow a discovered market to the addresses the Anchor client needs. */
export function toMarketRef(m: MarketMeta): MarketRef {
  return {
    address: new PublicKey(m.address),
    pair: m.pair,
    baseMint: new PublicKey(m.baseMint),
    quoteMint: new PublicKey(m.quoteMint),
    requestQueue: new PublicKey(m.requestQueue),
    eventQueue: new PublicKey(m.eventQueue),
    bids: new PublicKey(m.bids),
    asks: new PublicKey(m.asks),
    feedAccount: new PublicKey(m.feedAccount),
    bookPriced: m.bookPriced,
  };
}

export function marketExplorer(address: string) {
  return `https://explorer.solana.com/address/${address}?cluster=devnet`;
}

export function programExplorer() {
  return `https://explorer.solana.com/address/${PROGRAM_ID.toBase58()}?cluster=devnet`;
}

export function priceDecimals(n: number) {
  if (!Number.isFinite(n) || n <= 0) return 2;
  if (n >= 1000) return 1;
  if (n >= 100) return 2;
  if (n >= 1) return 3;
  if (n >= 0.1) return 4;
  return 6;
}

export function fmtPrice(n: number, d = priceDecimals(n)) {
  return n.toLocaleString("en-US", {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  });
}
