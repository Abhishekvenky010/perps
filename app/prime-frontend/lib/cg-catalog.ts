/**
 * CoinGecko catalog allowlist shared by the server route and the client hook.
 * Only these base symbols are enriched; any app-created token is ignored and
 * falls back to the local gradient badge. Display enrichment only — never used
 * for settlement.
 */
export const CG_IDS: Record<string, string> = {
  SOL: "solana",
  BTC: "bitcoin",
  ETH: "ethereum",
  WBTC: "wrapped-bitcoin",
  PYTH: "pyth-network",
};

export const CG_KNOWN = new Set(Object.keys(CG_IDS));

/** Base-URL/header pairs tried in order: demo host first, Pro host fallback. */
export const CG_BASES: Array<[string, string]> = [
  ["https://api.coingecko.com/api/v3", "x-cg-demo-api-key"],
  ["https://pro-api.coingecko.com/api/v3", "x-cg-pro-api-key"],
];

/** Minimum time between upstream calls for the same cache key. */
export const CG_MARKETS_TTL_MS = 10 * 60_000;
export const CG_GLOBAL_TTL_MS = 5 * 60_000;
export const CG_TRENDING_TTL_MS = 10 * 60_000;
