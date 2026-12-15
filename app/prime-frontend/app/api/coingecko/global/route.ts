import { NextResponse } from "next/server";
import { CG_GLOBAL_TTL_MS } from "@/lib/cg-catalog";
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
 * CoinGecko /global — market-wide context strip (total market cap, 24h
 * volume, BTC/ETH dominance, market-cap change, active coin count).
 * Display-only macro context for the landing page, terminal and Market
 * Studio; never used for settlement or risk calculations.
 */

type CgGlobalResponse = {
  data?: {
    active_cryptocurrencies?: number;
    markets?: number;
    total_market_cap?: Record<string, number>;
    total_volume?: Record<string, number>;
    market_cap_percentage?: Record<string, number>;
    market_cap_change_percentage_24h_usd?: number;
    updated_at?: number;
  };
};

const cache = createTtlCache<Record<string, unknown>>();

export async function GET(req: Request) {
  try {
    if (rateLimited("global", req, 30)) {
      return NextResponse.json({ error: "rate limited" }, { status: 429 });
    }
    const apiKey = envValue("COINGECKO_API_KEY");
    if (!apiKey) {
      return NextResponse.json(
        { error: "COINGECKO_API_KEY is not configured" },
        { status: 503 }
      );
    }
    let data = cache.get("global", CG_GLOBAL_TTL_MS);
    if (!data) {
      const body = await cgFetch<CgGlobalResponse>("/global", apiKey);
      const d = body.data ?? {};
      data = {
        totalMarketCapUsd: num(d.total_market_cap?.usd),
        totalVolume24hUsd: num(d.total_volume?.usd),
        marketCapChange24hPct: num(d.market_cap_change_percentage_24h_usd),
        btcDominancePct: num(d.market_cap_percentage?.btc),
        ethDominancePct: num(d.market_cap_percentage?.eth),
        activeCryptocurrencies: num(d.active_cryptocurrencies),
        markets: num(d.markets),
        updatedAt: num(d.updated_at),
      };
      cache.set("global", data);
    }
    return NextResponse.json(data);
  } catch (e: any) {
    return NextResponse.json(
      { error: e?.message ?? "coingecko global fetch failed" },
      { status: 502 }
    );
  }
}
