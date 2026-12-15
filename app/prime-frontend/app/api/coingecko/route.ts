import { NextResponse } from "next/server";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * CoinGecko /coins/markets enrichment for KNOWN catalog assets (logos, names,
 * spot price, 24h change, market-cap rank) — display only.
 * Prices here never settle anything: settlement is Pyth (majors) or the last
 * trade (book-priced markets). The API key lives server-side only; the
 * browser never sees it. Responses are cached in-memory for 10 minutes —
 * CoinGecko demo limits are tight and logos don't change minute to minute.
 */

// Our catalog symbols → CoinGecko coin ids. Allowlist: anything else 400s.
const CG_IDS: Record<string, string> = {
  SOL: "solana",
  BTC: "bitcoin",
  ETH: "ethereum",
  WBTC: "wrapped-bitcoin",
  PYTH: "pyth-network",
};

function envValue(key: string): string | undefined {
  if (process.env[key]) return process.env[key];
  for (const file of [
    path.resolve(process.cwd(), "../../.env"),
    path.resolve(process.cwd(), ".env"),
  ]) {
    if (!existsSync(file)) continue;
    const line = readFileSync(file, "utf8")
      .split("\n")
      .find((l) => l.trim().startsWith(`${key}=`));
    if (line) {
      return line
        .slice(line.indexOf("=") + 1)
        .trim()
        .replace(/^["']|["']$/g, "");
    }
  }
  return undefined;
}

type CgMarket = {
  id: string;
  symbol: string;
  name: string;
  image: string;
  current_price: number;
  market_cap_rank: number;
  price_change_percentage_24h: number;
};

const cache = new Map<string, { at: number; data: CgMarket[] }>();
const CACHE_TTL_MS = 10 * 60_000;

const hits = new Map<string, number[]>();
function rateLimited(req: Request, limit: number, windowMs = 60_000): boolean {
  const ip =
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    req.headers.get("x-real-ip") ??
    "local";
  const now = Date.now();
  const arr = (hits.get(ip) ?? []).filter((t) => now - t < windowMs);
  if (arr.length >= limit) return true;
  arr.push(now);
  hits.set(ip, arr);
  return false;
}

async function fetchMarkets(apiKey: string, ids: string[]): Promise<CgMarket[]> {
  const qs = `vs_currency=usd&ids=${ids.join(",")}&per_page=${ids.length}&page=1&sparkline=false&price_change_percentage=24h`;
  // Demo keys work on api.coingecko.com with x-cg-demo-api-key; try the Pro
  // host/header as fallback in case the configured key is a Pro key.
  const attempts: Array<[string, string]> = [
    ["https://api.coingecko.com/api/v3", "x-cg-demo-api-key"],
    ["https://pro-api.coingecko.com/api/v3", "x-cg-pro-api-key"],
  ];
  let lastError = "";
  for (const [base, header] of attempts) {
    const res = await fetch(`${base}/coins/markets?${qs}`, {
      headers: { [header]: apiKey, accept: "application/json" },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      lastError = `CoinGecko HTTP ${res.status}`;
      continue;
    }
    const body = await res.json();
    if (Array.isArray(body)) return body as CgMarket[];
    lastError = body?.status?.error_message ?? "unexpected CoinGecko response";
  }
  throw new Error(lastError || "CoinGecko request failed");
}

export async function GET(req: Request) {
  try {
    if (rateLimited(req, 30)) {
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
    const symbols = raw
      .split(",")
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean)
      .slice(0, 12);
    // Unknown symbols (app-created tokens) are ignored, not an error: the
    // client sends every market's base symbol and only catalog assets get
    // enrichment. 400 only when nothing usable was requested.
    const known = symbols.filter((s) => s in CG_IDS);
    if (!known.length) {
      return NextResponse.json(
        { error: `no known symbols; catalog: ${Object.keys(CG_IDS).join(",")}` },
        { status: 400 }
      );
    }
    symbols.length = 0;
    symbols.push(...known);

    const ids = symbols.map((s) => CG_IDS[s]);
    const cacheKey = ids.join(",");
    const hit = cache.get(cacheKey);
    let rows: CgMarket[];
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
      rows = hit.data;
    } else {
      rows = await fetchMarkets(apiKey, ids);
      cache.set(cacheKey, { at: Date.now(), data: rows });
    }

    const byId = new Map(rows.map((r) => [r.id, r]));
    const out: Record<string, unknown> = {};
    for (const sym of symbols) {
      const row = byId.get(CG_IDS[sym]);
      if (row) {
        out[sym] = {
          image: row.image,
          name: row.name,
          price: row.current_price,
          rank: row.market_cap_rank,
          change24h: row.price_change_percentage_24h,
        };
      }
    }
    return NextResponse.json({ markets: out });
  } catch (e: any) {
    return NextResponse.json(
      { error: e?.message ?? "coingecko fetch failed" },
      { status: 502 }
    );
  }
}
