"use client";

import { useEffect, useState } from "react";
import { baseSymbol } from "@/components/token-badge";

/**
 * Display-only enrichment from CoinGecko (logos, names, spot reference price,
 * 24h change and market-cap rank for KNOWN catalog assets). The browser only
 * ever talks to our /api/coingecko route — the API key stays server-side. Any
 * failure degrades silently to the gradient letter badges; settlement prices
 * never come from here.
 */
export type CgMarket = {
  image: string;
  name: string;
  price: number;
  rank: number;
  change24h: number;
};

const cache = new Map<string, Promise<Record<string, CgMarket>>>();

function load(symbols: string[]): Promise<Record<string, CgMarket>> {
  const key = symbols.join(",");
  let pending = cache.get(key);
  if (!pending) {
    pending = fetch(`/api/coingecko?symbols=${encodeURIComponent(key)}`)
      .then(async (r) => {
        if (!r.ok) throw new Error(`coingecko ${r.status}`);
        const body = await r.json();
        return (body.markets ?? {}) as Record<string, CgMarket>;
      })
      .catch(() => {
        cache.delete(key);
        return {} as Record<string, CgMarket>;
      });
    cache.set(key, pending);
  }
  return pending;
}

const KNOWN = new Set(["SOL", "BTC", "ETH", "WBTC", "PYTH"]);

/** Logo/price enrichment keyed by BASE symbol (SOL, BTC, …). */
export function useCoinGeckoMarkets(
  pairsOrSymbols: string[]
): Record<string, CgMarket> {
  const symbols = [...new Set(pairsOrSymbols.map(baseSymbol))]
    .filter((s) => KNOWN.has(s))
    .sort()
    .join(",");
  const [markets, setMarkets] = useState<Record<string, CgMarket>>({});

  useEffect(() => {
    if (!symbols) return;
    let alive = true;
    load(symbols.split(",")).then((data) => {
      if (alive) setMarkets(data);
    });
    return () => {
      alive = false;
    };
  }, [symbols]);

  return markets;
}
