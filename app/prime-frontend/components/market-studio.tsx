"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { PublicKey } from "@solana/web3.js";
import { connection, decodePriceUpdate, getProgram } from "@/lib/perp";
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
  mark,
  positions,
  openInterest,
  maxLeverage,
  circuitBreakerBps,
  sandbox,
}: {
  pair: string;
  meta: MarketMeta;
  mark: number;
  positions: number;
  openInterest: number;
  maxLeverage: number;
  circuitBreakerBps: number;
  sandbox: boolean;
}) {
  const capacity = feedCapacity(meta.feedId);
  const used = capacity > 0 ? Math.min(100, (openInterest / capacity) * 100) : 0;
  return (
    <div className="pp-card flex flex-col p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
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
          </div>
          <p className="pp-mono mt-1 text-[10px] text-white/30">
            {meta.address.slice(0, 6)}…{meta.address.slice(-4)} · feed{" "}
            {meta.feedId.slice(0, 6)}…
          </p>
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
        <Link
          href={`/app?market=${meta.address}`}
          className="rounded-lg border border-white/[0.09] px-2.5 py-1 text-[10.5px] text-white/65 transition-colors hover:border-[#22f26c]/35 hover:text-white"
        >
          Trade →
        </Link>
      </div>
    </div>
  );
}

export default function MarketStudio() {
  const [markets, setMarkets] = useState<MarketMeta[]>([]);
  const [stats, setStats] = useState<Record<string, Stat>>({});
  const [copied, setCopied] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const list = await fetchMarkets();
        if (!alive) return;
        setMarkets(list);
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
            let mark = m.lastOraclePrice;
            if (feedInfo) {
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
              feedLive: !!feedInfo,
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
  }, []);

  const listed = useMemo(
    () => new Set(markets.map((m) => m.feedId.toLowerCase())),
    [markets]
  );

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(text);
      setTimeout(() => setCopied(null), 1600);
    } catch {
      /* clipboard blocked; the command is still selectable */
    }
  };

  return (
    <div className="min-h-screen">
      <div className="mx-auto w-full max-w-[1320px] px-4 pb-12 pt-4 sm:px-6">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] pb-3.5">
          <div className="flex items-center gap-3">
            <Link
              href="/"
              className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-[#22f26c] text-[13px] font-black text-black"
              aria-label="perpPrime home"
            >
              P
            </Link>
            <div>
              <div className="flex items-center gap-2">
                <Link
                  href="/"
                  className="text-[14px] font-semibold tracking-tight hover:text-white"
                >
                  perpPrime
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

        <section className="grid gap-8 py-10 lg:grid-cols-[1.15fr_0.85fr] lg:items-end">
          <div>
            <p className="pp-eyebrow">Permissionless listings</p>
            <h1 className="pp-display mt-5">
              List anything.
              <br />
              <em>Risk bounded by default.</em>
            </h1>
            <p className="pp-lead mt-5 max-w-[34rem]">
              Anyone can create a market from a Pyth feed: no admin key, no
              governance queue. Every listing is born inside the Pre-Market
              Sandbox, with its leverage cap and circuit breaker stored in the
              market account itself.
            </p>
          </div>
          <div className="rounded-2xl border border-white/[0.07] bg-white/[0.015] p-5">
            <div className="text-[10px] uppercase tracking-[0.14em] text-white/30">
              listing is one instruction
            </div>
            <pre className="pp-mono mt-3 overflow-x-auto rounded-lg bg-black/40 p-3 text-[10.5px] leading-relaxed text-[#9ef5be]">
{`PAIR=BTC-PERP \\
FEED_ID=e62df6c8…415b43 \\
npx tsx scripts/launch-market.ts`}
            </pre>
            <p className="mt-3 text-[11.5px] leading-relaxed text-white/40">
              `initialize_market` derives the queues, both order books and the
              market account from the base mint. The crank discovers the new
              market automatically.
            </p>
          </div>
        </section>

        {error && (
          <p className="rounded-xl border border-[#ff5f7d]/25 bg-[#1a0d12] px-4 py-3 text-[12px] text-[#ffc2ce]">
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
                  mark={stat?.mark ?? m.lastOraclePrice}
                  positions={stat?.positions ?? 0}
                  openInterest={stat?.openInterest ?? 0}
                  maxLeverage={maxLeverage}
                  circuitBreakerBps={m.circuitBreakerBps}
                  sandbox={maxLeverage <= 2 || m.pair !== "SOL-PERP"}
                />
              );
            })}
          </div>
        </section>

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
              const cmd = `PAIR=${pair} FEED_ID=${feed.id} npx tsx scripts/launch-market.ts`;
              return (
                <div
                  key={feed.id}
                  className="flex flex-col rounded-xl border border-white/[0.06] bg-white/[0.012] p-4"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-baseline gap-2">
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
                      onClick={() => copy(cmd)}
                      className="mt-3 rounded-lg border border-white/[0.09] px-2.5 py-1.5 text-left text-[10.5px] text-white/55 transition-colors hover:border-[#22f26c]/35 hover:text-white"
                    >
                      {copied === cmd ? "command copied ✓" : "copy listing command"}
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
