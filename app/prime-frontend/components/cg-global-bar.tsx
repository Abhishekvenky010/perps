"use client";

import { useCoinGeckoGlobal } from "@/lib/coingecko";

const compactUsd = (n: number) =>
  `$${n.toLocaleString("en-US", {
    notation: "compact",
    maximumFractionDigits: 2,
  })}`;

/**
 * Slim market-wide context strip powered by CoinGecko /global. Renders nothing
 * when the route is unavailable so the page degrades cleanly. Display only.
 */
export function CgGlobalBar({
  className = "",
  bare = false,
}: {
  className?: string;
  /** Skip the landing-page container so app pages can align it themselves. */
  bare?: boolean;
}) {
  const g = useCoinGeckoGlobal();
  if (!g || g.totalMarketCapUsd === null) return null;

  const chg = g.marketCapChange24hPct;
  const up = (chg ?? 0) >= 0;

  return (
    <div
      className={`border-y border-white/[0.06] bg-white/[0.012] ${className}`}
    >
      <div
        className={`${
          bare ? "" : "pp-wrap "
        }flex flex-wrap items-center gap-x-5 gap-y-1.5 py-2.5 text-[11px]`}
      >
        <span className="inline-flex items-center gap-1.5 text-[10px] uppercase tracking-[0.14em] text-white/35">
          <span className="h-1.5 w-1.5 rounded-full bg-[#22f26c]" />
          CoinGecko market context
        </span>
        <span className="flex items-center gap-1.5 whitespace-nowrap">
          <span className="text-white/35">total mcap</span>
          <span className="pp-mono text-white/75">
            {compactUsd(g.totalMarketCapUsd)}
          </span>
        </span>
        {g.totalVolume24hUsd !== null && (
          <span className="hidden items-center gap-1.5 whitespace-nowrap sm:flex">
            <span className="text-white/35">24h vol</span>
            <span className="pp-mono text-white/70">
              {compactUsd(g.totalVolume24hUsd)}
            </span>
          </span>
        )}
        {chg !== null && (
          <span className="flex items-center gap-1.5 whitespace-nowrap">
            <span className="text-white/35">24h</span>
            <span
              className={`pp-mono ${up ? "text-[#2ee6a8]" : "text-[#ff5f7d]"}`}
            >
              {up ? "▲" : "▼"} {Math.abs(chg).toFixed(2)}%
            </span>
          </span>
        )}
        {g.btcDominancePct !== null && (
          <span className="hidden items-center gap-1.5 whitespace-nowrap md:flex">
            <span className="text-white/35">BTC dom</span>
            <span className="pp-mono text-white/70">
              {g.btcDominancePct.toFixed(1)}%
            </span>
          </span>
        )}
        {g.ethDominancePct !== null && (
          <span className="hidden items-center gap-1.5 whitespace-nowrap lg:flex">
            <span className="text-white/35">ETH dom</span>
            <span className="pp-mono text-white/70">
              {g.ethDominancePct.toFixed(1)}%
            </span>
          </span>
        )}
        <a
          href="https://www.coingecko.com/en/api"
          target="_blank"
          rel="noreferrer"
          className="ml-auto shrink-0 text-[10px] text-white/30 transition-colors hover:text-[#22f26c]/80"
        >
          Data by CoinGecko ↗
        </a>
      </div>
    </div>
  );
}
