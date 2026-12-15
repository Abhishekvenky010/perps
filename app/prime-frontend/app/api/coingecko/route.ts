import { NextResponse } from "next/server";
import {
  CG_IDS,
  CG_MARKETS_TTL_MS,
} from "@/lib/cg-catalog";
import {
  cgFetch,
  createTtlCache,
  envValue,
  num,
  rateLimited,
} from "@/lib/coingecko-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * CoinGecko /coins/markets enrichment for KNOWN catalog assets (logo, name,
 * spot reference price, 24h/7d/30d change, market cap, 24h volume, rank and
 * 7-day sparkline) — display only.
 *
 * Prices here never settle anything: settlement is Pyth (majors) or the last
 * trade (book-priced markets). The API key lives server-side only; the browser
 * never sees it. Responses are cached in-memory for 10 minutes — CoinGecko
 * demo limits are tight and reference data doesn't change minute to minute.
 */

type CgMarketRow = {
  id: string;
  symbol: string;
  name: string;
  image: string;
  current_price: number;
  market_cap: number;
  market_cap_rank: number;
  total_volume: number;
  high_24h: number | null;
  low_24h: number | null;
  ath: number | null;
  ath_change_percentage: number | null;
  price_change_percentage_24h: number | null;
  price_change_percentage_24h_in_currency?: number | null;
  price_change_percentage_7d_in_currency?: number | null;
  price_change_percentage_30d_in_currency?: number | null;
  last_updated?: string;
  sparkline_in_7d?: { price?: number[] };
};

const cache = createTtlCache<CgMarketRow[]>();

async function fetchMarkets(apiKey: string, ids: string[]) {
  const qs = new URLSearchParams({
    vs_currency: "usd",
    ids: ids.join(","),
    per_page: String(ids.length),
    page: "1",
    sparkline: "true",
    price_change_percentage: "24h,7d,30d",
  }).toString();
  const body = await cgFetch<CgMarketRow[]>(`/coins/markets?${qs}`, apiKey);
  if (!Array.isArray(body)) throw new Error("unexpected CoinGecko response");
  return body;
}

export async function GET(req: Request) {
  try {
    if (rateLimited("markets", req, 30)) {
      return NextResponse.json({ error: "rate limited" }, { status: 429 });
    }
    const apiKey = envValue("COINGECKO_API_KEY");
    if (!apiKey) {
      return NextResponse.json(
        { error: "COINGECKO_API_KEY is not configured" },
        { status: 503 }
      );
    }
    const raw = new URL(req.url).searchParams.get("symbols") ?? "";
    const requested = raw
      .split(",")
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean)
      .slice(0, 12);
    // Unknown symbols (app-created tokens) are ignored, not an error: the
    // client sends every market's base symbol and only catalog assets get
    // enrichment. 400 only when nothing usable was requested.
    const symbols = [...new Set(requested.filter((s) => s in CG_IDS))];
    if (!symbols.length) {
      return NextResponse.json(
        { error: `no known symbols; catalog: ${Object.keys(CG_IDS).join(",")}` },
        { status: 400 }
      );
    }

    const ids = symbols.map((s) => CG_IDS[s]);
    const cacheKey = [...ids].sort().join(",");
    let rows = cache.get(cacheKey, CG_MARKETS_TTL_MS);
    if (!rows) {
      rows = await fetchMarkets(apiKey, ids);
      cache.set(cacheKey, rows);
    }

    const byId = new Map(rows.map((r) => [r.id, r]));
    const out: Record<string, unknown> = {};
    for (const sym of symbols) {
      const row = byId.get(CG_IDS[sym]);
      if (!row) continue;
      out[sym] = {
        image: row.image,
        name: row.name,
        price: num(row.current_price) ?? 0,
        rank: num(row.market_cap_rank) ?? 0,
        change24h:
          num(row.price_change_percentage_24h_in_currency) ??
          num(row.price_change_percentage_24h) ??
          0,
        change7d: num(row.price_change_percentage_7d_in_currency),
        change30d: num(row.price_change_percentage_30d_in_currency),
        marketCap: num(row.market_cap) ?? 0,
        volume24h: num(row.total_volume) ?? 0,
        high24h: num(row.high_24h),
        low24h: num(row.low_24h),
        ath: num(row.ath),
        athChangePct: num(row.ath_change_percentage),
        sparkline7d: Array.isArray(row.sparkline_in_7d?.price)
          ? row.sparkline_in_7d!.price!.filter(
              (p): p is number => typeof p === "number" && Number.isFinite(p)
            )
          : [],
        lastUpdated: row.last_updated ?? null,
      };
    }
    return NextResponse.json({ markets: out });
  } catch (e: any) {
    return NextResponse.json(
      { error: e?.message ?? "coingecko fetch failed" },
      { status: 502 }
    );
  }
}
