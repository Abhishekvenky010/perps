import { NextResponse } from "next/server";
import { CG_TRENDING_TTL_MS } from "@/lib/cg-catalog";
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
 * CoinGecko /search/trending — the top trending coins on CoinGecko.
 * Shown in Market Studio as listing inspiration for the long tail (a token
 * trending on CoinGecko can be created in Token Studio and listed as an
 * order-book priced perp). Display-only, never settlement data.
 */

type CgTrendingResponse = {
  coins?: Array<{
    item?: {
      id?: string;
      name?: string;
      symbol?: string;
      thumb?: string;
      small?: string;
      market_cap_rank?: number | null;
      data?: {
        price?: number | string;
        price_change_percentage_24h?: Record<string, number>;
      };
    };
  }>;
};

type TrendingCoin = {
  id: string;
  name: string;
  symbol: string;
  image: string;
  rank: number;
  price: number | null;
  change24h: number | null;
};

const cache = createTtlCache<TrendingCoin[]>();

export async function GET(req: Request) {
  try {
    if (rateLimited("trending", req, 30)) {
      return NextResponse.json({ error: "rate limited" }, { status: 429 });
    }
    const apiKey = envValue("COINGECKO_API_KEY");
    if (!apiKey) {
      return NextResponse.json(
        { error: "COINGECKO_API_KEY is not configured" },
        { status: 503 }
      );
    }
    let coins = cache.get("trending", CG_TRENDING_TTL_MS);
    if (!coins) {
      const body = await cgFetch<CgTrendingResponse>(
        "/search/trending",
        apiKey
      );
      coins = (body.coins ?? [])
        .map(({ item }) => item)
        .filter((item): item is NonNullable<typeof item> => !!item?.id)
        .slice(0, 7)
        .map((item) => ({
          id: item.id!,
          name: item.name ?? item.id!,
          symbol: (item.symbol ?? "").toUpperCase(),
          image: item.thumb ?? item.small ?? "",
          rank: num(item.market_cap_rank) ?? 0,
          price: num(item.data?.price),
          change24h: num(item.data?.price_change_percentage_24h?.usd),
        }));
      cache.set("trending", coins);
    }
    return NextResponse.json({ coins });
  } catch (e: any) {
    return NextResponse.json(
      { error: e?.message ?? "coingecko trending fetch failed" },
      { status: 502 }
    );
  }
}
