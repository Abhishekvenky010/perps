"use client";

import { useEffect, useState } from "react";
import { baseSymbol } from "@/components/token-badge";
import { CG_KNOWN } from "@/lib/cg-catalog";

/**
 * Display-only enrichment from CoinGecko. The browser only ever talks to our
 * own /api/coingecko routes — the API key stays server-side. Any failure
 * degrades silently to the local gradient badges / hidden panels. Settlement
 * prices never come from here: majors settle on Pyth, book-priced markets on
 * their last trade.
 */
export type CgMarket = {
  image: string;
  name: string;
  price: number;
  rank: number;
  change24h: number;
  change7d?: number | null;
  change30d?: number | null;
  marketCap?: number;
  volume24h?: number;
  high24h?: number | null;
  low24h?: number | null;
  ath?: number | null;
  athChangePct?: number | null;
  sparkline7d?: number[];
  lastUpdated?: string | null;
};

export type CgGlobal = {
  totalMarketCapUsd: number | null;
  totalVolume24hUsd: number | null;
  marketCapChange24hPct: number | null;
  btcDominancePct: number | null;
  ethDominancePct: number | null;
  activeCryptocurrencies: number | null;
  markets: number | null;
  updatedAt: number | null;
};

export type CgTrendingCoin = {
  id: string;
  name: string;
  symbol: string;
  image: string;
  rank: number;
  price: number | null;
  change24h: number | null;
};

const pending = new Map<string, Promise<any>>();

function loadJson<T>(url: string): Promise<T | null> {
  let request = pending.get(url);
  if (!request) {
    request = fetch(url)
      .then(async (r) => {
        if (!r.ok) throw new Error(`coingecko ${r.status}`);
        return (await r.json()) as T;
      })
      .catch(() => {
        pending.delete(url);
        return null;
      });
    pending.set(url, request);
  }
  return request as Promise<T | null>;
}

/** Logo/quote/7d-sparkline enrichment keyed by BASE symbol (SOL, BTC, …). */
export function useCoinGeckoMarkets(
  pairsOrSymbols: string[]
): Record<string, CgMarket> {
  const symbols = [...new Set(pairsOrSymbols.map(baseSymbol))]
    .filter((s) => CG_KNOWN.has(s))
    .sort()
    .join(",");
  const [markets, setMarkets] = useState<Record<string, CgMarket>>({});

  useEffect(() => {
    if (!symbols) return;
    let alive = true;
    loadJson<{ markets?: Record<string, CgMarket> }>(
      `/api/coingecko?symbols=${encodeURIComponent(symbols)}`
    ).then((body) => {
      if (alive && body?.markets) setMarkets(body.markets);
    });
    return () => {
      alive = false;
    };
  }, [symbols]);

  return markets;
}

/** Market-wide context from CoinGecko /global (display only). */
export function useCoinGeckoGlobal(): CgGlobal | null {
  const [data, setData] = useState<CgGlobal | null>(null);

  useEffect(() => {
    let alive = true;
    loadJson<CgGlobal>("/api/coingecko/global").then((body) => {
      if (alive && body && typeof body.totalMarketCapUsd === "number") {
        setData(body);
      }
    });
    return () => {
      alive = false;
    };
  }, []);

  return data;
}

/** Trending coins from CoinGecko /search/trending (listing inspiration). */
export function useCoinGeckoTrending(): CgTrendingCoin[] {
  const [coins, setCoins] = useState<CgTrendingCoin[]>([]);

  useEffect(() => {
    let alive = true;
    loadJson<{ coins?: CgTrendingCoin[] }>("/api/coingecko/trending").then(
      (body) => {
        if (alive && Array.isArray(body?.coins)) setCoins(body.coins);
      }
    );
    return () => {
      alive = false;
    };
  }, []);

  return coins;
}
