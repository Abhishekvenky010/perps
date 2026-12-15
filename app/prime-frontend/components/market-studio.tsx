"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { PublicKey } from "@solana/web3.js";
import { connection, decodePriceUpdate, getProgram } from "@/lib/perp";
import ListMarketForm from "@/components/list-market-form";
import { TokenBadge, baseSymbol } from "@/components/token-badge";
import { CgSparkline } from "@/components/cg-sparkline";
import { CgGlobalBar } from "@/components/cg-global-bar";
import {
  useCoinGeckoMarkets,
  useCoinGeckoTrending,
  type CgMarket,
} from "@/lib/coingecko";
import {
  FEED_CATALOG,
  feedCapacity,
  fetchMarkets,
  fmtPrice,
  marketExplorer,
  type MarketMeta,
} from "@/lib/markets";

type Stat = {
  mark: number;
  positions: number;
  openInterest: number;
  feedLive: boolean;
};

const fmtUsd = (n: number) =>
  n.toLocaleString("en-US", {
    notation: n >= 100_000 ? "compact" : "standard",
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  });

function ListingCard({
  pair,
  meta,
  image,
  cg,
  mark,
  positions,
  openInterest,
  maxLeverage,
  circuitBreakerBps,
  sandbox,
}: {
  pair: string;
  meta: MarketMeta;
  image?: string;
  cg?: CgMarket;
  mark: number;
  positions: number;
  openInterest: number;
  maxLeverage: number;
  circuitBreakerBps: number;
  sandbox: boolean;
}) {
  // Prefer the on-chain guardrail once it is configured; fall back to the
  // catalogue estimate for legacy accounts migrated with zero caps.
  const capacity =
    meta.maxOpenInterestUsd > 0
      ? meta.maxOpenInterestUsd
      : feedCapacity(meta.feedId);
  const used = capacity > 0 ? Math.min(100, (openInterest / capacity) * 100) : 0;
  return (
    <div className="pp-card flex flex-col p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <TokenBadge pair={pair} size={24} image={image} />
            <h3 className="text-[16px] font-semibold tracking-tight">{pair}</h3>
            <span
              className={`rounded px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-[0.08em] ${
                sandbox
                  ? "bg-[#ffb347]/10 text-[#ffb347]"
                  : "bg-[#22f26c]/10 text-[#22f26c]"
              }`}
            >
              {sandbox ? "pre-market" : "major"}
            </span>
            {meta.bookPriced && (
              <span className="rounded bg-[#8f7bff]/10 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-[0.08em] text-[#b9a8ff]">
                book
              </span>
            )}
            {meta.closeOnly && (
              <span className="rounded bg-[#ff5c5c]/10 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-[0.08em] text-[#ff8f8f]">
                close-only
              </span>
            )}
          </div>
          <p className="pp-mono mt-1 text-[10px] text-white/30">
            {meta.address.slice(0, 6)}…{meta.address.slice(-4)} ·{" "}
            {meta.bookPriced
              ? "order-book priced"
              : `feed ${meta.feedId.slice(0, 6)}…`}
          </p>
          {cg && (
            <div className="mt-1.5 space-y-1">
              <p className="pp-mono flex flex-wrap items-center gap-x-2 text-[10px] text-white/35">
                <span className="text-[#22f26c]/60">CoinGecko</span>
                <span className="text-white/55">${fmtPrice(cg.price)}</span>
                <span
                  className={
                    cg.change24h >= 0 ? "text-[#2ee6a8]" : "text-[#ff5f7d]"
                  }
                >
                  {cg.change24h >= 0 ? "▲" : "▼"}{" "}
                  {Math.abs(cg.change24h).toFixed(2)}% 24h
                </span>
                {typeof cg.change7d === "number" && (
                  <span
                    className={
                      cg.change7d >= 0 ? "text-[#2ee6a8]" : "text-[#ff5f7d]"
                    }
                  >
                    {cg.change7d >= 0 ? "▲" : "▼"}{" "}
                    {Math.abs(cg.change7d).toFixed(2)}% 7d
                  </span>
                )}
                {cg.rank > 0 && <span>#{cg.rank}</span>}
              </p>
              {((cg.sparkline7d?.length ?? 0) > 1 ||
                (cg.marketCap ?? 0) > 0) && (
                <p className="flex items-center gap-x-2 text-[9.5px] text-white/30">
                  {cg.sparkline7d && cg.sparkline7d.length > 1 && (
                    <CgSparkline
                      points={cg.sparkline7d}
                      width={58}
                      height={18}
                      up={(cg.change7d ?? cg.change24h) >= 0}
                    />
                  )}
                  {(cg.marketCap ?? 0) > 0 && (
                    <span className="pp-mono">mcap ${fmtUsd(cg.marketCap!)}</span>
                  )}
                  {(cg.volume24h ?? 0) > 0 && (
                    <span className="pp-mono">vol ${fmtUsd(cg.volume24h!)}</span>
                  )}
                </p>
              )}
            </div>
          )}
        </div>
        <div className="text-right">
          <div className="text-[9px] uppercase tracking-[0.1em] text-white/30">
            mark
          </div>
          <div className="pp-mono mt-0.5 text-[15px] text-white/85">
            {mark > 0 ? `$${fmtPrice(mark)}` : "—"}
          </div>
        </div>
      </div>

      <dl className="mt-4 grid grid-cols-3 gap-2 border-y border-white/[0.06] py-3">
        <div>
          <dt className="text-[9px] uppercase tracking-[0.08em] text-white/30">
            max lev
          </dt>
          <dd className="pp-mono mt-0.5 text-[12px] text-white/70">
            {maxLeverage}x
          </dd>
        </div>
        <div>
          <dt className="text-[9px] uppercase tracking-[0.08em] text-white/30">
            breaker
          </dt>
          <dd className="pp-mono mt-0.5 text-[12px] text-white/70">
            {circuitBreakerBps > 0 ? `${circuitBreakerBps / 100}%` : "off"}
          </dd>
        </div>
        <div>
          <dt className="text-[9px] uppercase tracking-[0.08em] text-white/30">
            positions
          </dt>
          <dd className="pp-mono mt-0.5 text-[12px] text-white/70">
            {positions}
          </dd>
        </div>
      </dl>

      <div className="mt-3">
        <div className="flex items-center justify-between text-[10px] text-white/35">
          <span>capacity used</span>
          <span className="pp-mono">
            ${fmtUsd(openInterest)} / ${fmtUsd(capacity)}
          </span>
        </div>
        <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-white/[0.06]">
          <div
            className={`h-full rounded-full ${
              sandbox ? "bg-[#ffb347]" : "bg-[#22f26c]"
            }`}
            style={{ width: `${Math.max(used, 1)}%` }}
          />
        </div>
      </div>

      <div className="mt-4 flex items-center justify-between gap-2">
        <a
          href={marketExplorer(meta.address)}
          target="_blank"
          rel="noreferrer"
          className="text-[10.5px] text-white/35 transition-colors hover:text-white/70"
        >
          on-chain account ↗
        </a>
        <div className="flex items-center gap-2">
          <Link
            href={`/liquidity?market=${meta.address}`}
            className="text-[10.5px] text-white/35 transition-colors hover:text-white/80"
          >
            quote
          </Link>
          <Link
            href={`/app?market=${meta.address}`}
            className="rounded-lg border border-white/[0.09] px-2.5 py-1 text-[10.5px] text-white/65 transition-colors hover:border-[#22f26c]/35 hover:text-white"
          >
            Trade →
          </Link>
        </div>
      </div>
    </div>
  );
}

export default function MarketStudio() {
  const [markets, setMarkets] = useState<MarketMeta[]>([]);
  const cgMarkets = useCoinGeckoMarkets(markets.map((m) => m.pair));
  const cgTrending = useCoinGeckoTrending();
  const [stats, setStats] = useState<Record<string, Stat>>({});
  const [error, setError] = useState<string | null>(null);
  const [selectedFeed, setSelectedFeed] = useState("");
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const list = await fetchMarkets();
        if (!alive) return;
        // Live listings first: a dead test market at $0 should not sit above a
        // market that is actually trading. `sort` is stable, so ties keep the
        // pair ordering from the registry.
        setMarkets(
          [...list].sort((a, b) => {
            const live = (m: MarketMeta) =>
              m.openInterest > 0 || m.lastPrice > 0 || m.lastOraclePrice > 0;
            return Number(live(b)) - Number(live(a));
          })
        );
        const program = getProgram();
        const next: Record<string, Stat> = {};
        await Promise.all(
          list.map(async (m) => {
            const [positions, feedInfo] = await Promise.all([
              program.account.userPosition
                .all([{ memcmp: { offset: 8, bytes: m.address } }])
                .catch(() => []),
              connection
                .getAccountInfo(new PublicKey(m.feedAccount))
                .catch(() => null),
            ]);
            // Book-priced markets have no feed: the last trade is the mark
            // (feedAccount is the zero-feed placeholder). Reading the
            // system program account as a Pyth feed would always fail.
            let mark = m.bookPriced ? m.lastPrice : m.lastOraclePrice;
            if (!m.bookPriced && feedInfo) {
              try {
                mark = decodePriceUpdate(feedInfo.data).price;
              } catch {
                /* keep the last program price */
              }
            }
            let openInterest = 0;
            let open = 0;
            for (const { account } of positions as any[]) {
              const qty = Math.abs(Number(account.quantity) / 1e6);
              if (qty === 0) continue;
              open += 1;
              openInterest += qty * mark;
            }
            next[m.address] = {
              mark,
              positions: open,
              openInterest,
              feedLive: m.bookPriced ? m.lastPrice > 0 : !!feedInfo,
            };
          })
        );
        if (!alive) return;
        setStats(next);
        setError(null);
      } catch (e: any) {
        if (alive) setError(e?.message ?? "Failed to read markets");
      }
    };
    tick();
    const id = setInterval(tick, 15_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [reloadKey]);

  const listed = useMemo(
    () => new Set(markets.map((m) => m.feedId.toLowerCase())),
    [markets]
  );
  const listedPairs = useMemo(
    () => new Set(markets.map((m) => m.pair.toUpperCase())),
    [markets]
  );

  const pickFeed = (feedId: string) => {
    setSelectedFeed(feedId);
    document
      .getElementById("list-market")
      ?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <div className="min-h-screen">
      <div className="mx-auto w-full max-w-[1320px] px-4 pb-12 pt-4 sm:px-6">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] pb-3.5">
          <div className="flex items-center gap-3">
            <Link
              href="/"
              className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-[#22f26c] text-[13px] font-black text-black"
              aria-label="Paradoxical home"
            >
              P
            </Link>
            <div>
              <div className="flex items-center gap-2">
                <Link
                  href="/"
                  className="text-[14px] font-semibold tracking-tight hover:text-white"
                >
                  Paradoxical
                </Link>
                <span className="rounded-full border border-white/10 px-1.5 py-0.5 text-[9px] uppercase tracking-[0.1em] text-white/40">
                  market studio
                </span>
              </div>
              <p className="text-[10.5px] text-white/35">
                permissionless listings · on-chain sandbox caps
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Link
              href="/create"
              className="rounded-full border border-[#ffb347]/25 bg-[#ffb347]/[0.06] px-3 py-1.5 text-[11px] text-[#ffc77a] transition-colors hover:bg-[#ffb347]/10"
            >
              Create token
            </Link>
            <Link
              href="/liquidity"
              className="rounded-full border border-white/[0.08] bg-white/[0.02] px-3 py-1.5 text-[11px] text-white/55 transition-colors hover:text-white"
            >
              Liquidity
            </Link>
            <Link
              href="/control"
              className="rounded-full border border-white/[0.08] bg-white/[0.02] px-3 py-1.5 text-[11px] text-white/55 transition-colors hover:text-white"
            >
              Control room
            </Link>
            <Link
              href="/app"
              className="rounded-full bg-[#22f26c] px-3 py-1.5 text-[11px] font-semibold text-black"
            >
              Terminal
            </Link>
          </div>
        </header>

        <CgGlobalBar bare className="mt-4 rounded-xl" />

        <section className="grid gap-8 py-10 lg:grid-cols-[1.15fr_0.85fr] lg:items-end">
          <div>
            <p className="pp-eyebrow">Permissionless listings</p>
            <h1 className="pp-display mt-5">
              List anything.
              <br />
              <em>Risk bounded by default.</em>
            </h1>
            <p className="pp-lead mt-5 max-w-[34rem]">
              Anyone can create a market from a Pyth feed or launch a new token
              in the book-priced Pre-Market Sandbox. No admin key or governance
              queue: leverage caps and circuit breakers are stored in the
              market account itself.
            </p>
          </div>
          <div className="rounded-2xl border border-white/[0.07] bg-white/[0.015] p-5">
            <div className="text-[10px] uppercase tracking-[0.14em] text-white/30">
              listing is one wallet signature
            </div>
            <ul className="mt-3 space-y-2 text-[11.5px] leading-relaxed text-white/45">
              <li>· pick a Pyth feed or use a token mint without an oracle</li>
              <li>· set the on-chain leverage cap and circuit breaker</li>
              <li>· your wallet pays rent; queues and books are PDAs</li>
            </ul>
            <p className="mt-3 border-t border-white/[0.06] pt-3 text-[11px] leading-relaxed text-white/35">
              Book-priced markets use their last filled limit order as the
              mark. The cranker and liquidator discover new listings while
              running; no admin key, governance queue, or redeploy is needed.
            </p>
          </div>
        </section>

        <section id="list-market" className="scroll-mt-6">
          <ListMarketForm
            listedPairs={listedPairs}
            selectedFeed={selectedFeed}
            onSelectFeed={setSelectedFeed}
            onListed={() => setReloadKey((k) => k + 1)}
          />
        </section>

        {error && (
          <p className="mt-4 rounded-xl border border-[#ff5f7d]/25 bg-[#1a0d12] px-4 py-3 text-[12px] text-[#ffc2ce]">
            {error}
          </p>
        )}

        <section>
          <div className="flex items-end justify-between gap-4">
            <h2 className="text-[15px] font-semibold tracking-tight">
              Live markets
              <span className="pp-mono ml-2 text-[11px] font-normal text-white/35">
                {markets.length}
              </span>
            </h2>
            <span className="text-[10.5px] text-white/30">
              decoded from program accounts · refreshes every 15s
            </span>
          </div>

          <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {markets.map((m) => {
              const maxLeverage = m.maxLeverageBps / 10_000;
              const stat = stats[m.address];
              return (
                <ListingCard
                  key={m.address}
                  pair={m.pair}
                  meta={m}
                  image={cgMarkets[baseSymbol(m.pair)]?.image}
                  cg={cgMarkets[baseSymbol(m.pair)]}
                  mark={stat?.mark ?? (m.bookPriced ? m.lastPrice : m.lastOraclePrice)}
                  positions={stat?.positions ?? 0}
                  openInterest={stat?.openInterest ?? 0}
                  maxLeverage={maxLeverage}
                  circuitBreakerBps={m.circuitBreakerBps}
                  sandbox={maxLeverage <= 2}
                />
              );
            })}
          </div>
        </section>

        {cgTrending.length > 0 && (
          <section className="mt-12">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2 className="text-[15px] font-semibold tracking-tight">
                  Trending on CoinGecko
                </h2>
                <p className="mt-1 text-[11.5px] text-white/35">
                  What the market is searching for right now. Create any token in
                  Token Studio and list its perp here — reference data only.
                </p>
              </div>
              <a
                href="https://www.coingecko.com/en/highlights/trending-crypto"
                target="_blank"
                rel="noreferrer"
                className="text-[10.5px] text-white/30 transition-colors hover:text-[#22f26c]/80"
              >
                Data by CoinGecko ↗
              </a>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-7">
              {cgTrending.map((c) => (
                <div
                  key={c.id}
                  className="flex items-center gap-2.5 rounded-xl border border-white/[0.06] bg-white/[0.012] px-3 py-2.5"
                >
                  {c.image ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={c.image}
                      alt=""
                      className="h-6 w-6 shrink-0 rounded-full object-cover"
                      loading="lazy"
                    />
                  ) : (
                    <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-white/[0.06] text-[9px] font-bold text-white/50">
                      {c.symbol.slice(0, 2) || "?"}
                    </span>
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1">
                      <span className="truncate text-[12px] font-semibold">
                        {c.symbol || c.name}
                      </span>
                      {c.rank > 0 && (
                        <span className="pp-mono text-[9px] text-white/25">
                          #{c.rank}
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 flex items-center justify-between gap-1 text-[10px]">
                      <span className="pp-mono text-white/45">
                        {c.price != null ? `$${fmtPrice(c.price)}` : "—"}
                      </span>
                      {c.change24h != null && (
                        <span
                          className={`pp-mono ${
                            c.change24h >= 0
                              ? "text-[#2ee6a8]"
                              : "text-[#ff5f7d]"
                          }`}
                        >
                          {c.change24h >= 0 ? "▲" : "▼"}{" "}
                          {Math.abs(c.change24h).toFixed(1)}%
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        <section className="mt-12">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="text-[15px] font-semibold tracking-tight">
                Feed catalog
              </h2>
              <p className="mt-1 text-[11.5px] text-white/35">
                Verifiable Pyth feeds on this deployment. Unlisted feeds can be
                launched permissionlessly.
              </p>
            </div>
            <span className="text-[10.5px] text-white/30">
              {listed.size} feed{listed.size === 1 ? "" : "s"} already live
            </span>
          </div>

          <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {FEED_CATALOG.map((feed) => {
              const isListed = listed.has(feed.id.toLowerCase());
              const pair = `${feed.symbol}-PERP`;
              return (
                <div
                  key={feed.id}
                  className="flex flex-col rounded-xl border border-white/[0.06] bg-white/[0.012] p-4"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <TokenBadge
                        pair={feed.symbol}
                        size={20}
                        image={cgMarkets[feed.symbol]?.image}
                      />
                      <span className="text-[14px] font-semibold">
                        {feed.symbol}
                      </span>
                      <span className="text-[11.5px] text-white/35">
                        {feed.name}
                      </span>
                    </div>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[9px] uppercase tracking-[0.08em] ${
                        isListed
                          ? "bg-[#22f26c]/10 text-[#22f26c]"
                          : "bg-white/[0.06] text-white/35"
                      }`}
                    >
                      {isListed ? "listed" : "not listed"}
                    </span>
                  </div>
                  <p className="mt-2 flex-1 text-[11.5px] leading-relaxed text-white/40">
                    {feed.blurb}
                  </p>
                  {isListed ? (
                    <p className="pp-mono mt-3 text-[10px] text-white/25">
                      {feed.id.slice(0, 10)}…{feed.id.slice(-6)}
                    </p>
                  ) : (
                    <button
                      onClick={() => pickFeed(feed.id)}
                      className="mt-3 rounded-lg border border-[#22f26c]/25 bg-[#22f26c]/[0.04] px-2.5 py-1.5 text-left text-[10.5px] text-[#9ef5be] transition-colors hover:bg-[#22f26c]/10 hover:text-white"
                    >
                      List {pair} in the studio →
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        <footer className="mt-12 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-4 text-[10.5px] text-white/30">
          <span>
            caps are protocol state, not UI policy —{" "}
            <span className="pp-mono text-white/45">
              Market.max_leverage_bps
            </span>{" "}
            /{" "}
            <span className="pp-mono text-white/45">
              Market.circuit_breaker_bps
            </span>
          </span>
          <span>devnet only · not audited</span>
        </footer>
      </div>
    </div>
  );
}
