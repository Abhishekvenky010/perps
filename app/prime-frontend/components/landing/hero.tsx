"use client";

import Link from "next/link";
import { ArrowRight, ArrowUpRight, Scale, ServerOff, ShieldCheck } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { getOracle, getVaultBalance, marketMeta, type Oracle } from "@/lib/live";
import { appendTick, loadTicks, type Tick } from "@/lib/history";
import { Symbol } from "@/components/symbol";
import { CgSparkline } from "@/components/cg-sparkline";
import { useCoinGeckoMarkets } from "@/lib/coingecko";

const fmt = (n: number, d = 2) =>
  n.toLocaleString("en-US", {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  });

function Sparkline({ points, up }: { points: number[]; up: boolean }) {
  const width = 460;
  const height = 116;
  if (points.length < 2) {
    return (
      <div className="flex h-[116px] items-center justify-center text-[11px] text-white/30">
        reading the oracle…
      </div>
    );
  }

  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = Math.max(max - min, 0.0001);
  // A freshly loaded page has almost no spread; draw a centred line instead of
  // pinning it to the bottom of the box.
  const flat = span < Math.max(max * 0.0004, 0.005);
  const x = (i: number) => (i / (points.length - 1)) * width;
  const y = (p: number) =>
    flat ? height / 2 : 8 + (1 - (p - min) / span) * (height - 20);
  const line = points.map((p, i) => `${x(i)},${y(p)}`).join(" L ");
  const stroke = up ? "#22f26c" : "#ff5f7d";

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      className="h-[116px] w-full"
    >
      <defs>
        <linearGradient id="hero-fill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={stroke} stopOpacity="0.2" />
          <stop offset="100%" stopColor={stroke} stopOpacity="0" />
        </linearGradient>
      </defs>
      {flat ? (
        <line
          x1="0"
          x2={width}
          y1={y(points[0])}
          y2={y(points[0])}
          stroke={stroke}
          strokeOpacity="0.5"
          strokeWidth="1.5"
          strokeDasharray="3 5"
        />
      ) : (
        <path
          d={`M 0,${height} L ${line} L ${width},${height} Z`}
          fill="url(#hero-fill)"
        />
      )}
      <path d={`M ${line}`} fill="none" stroke={stroke} strokeWidth="1.75" />
      <circle
        cx={x(points.length - 1)}
        cy={y(points[points.length - 1])}
        r="3"
        fill={stroke}
      />
    </svg>
  );
}

export function Hero() {
  const cgMarkets = useCoinGeckoMarkets(["SOL-PERP"]);
  const cgSol = cgMarkets.SOL;
  const [oracle, setOracle] = useState<Oracle | null>(null);
  const [ticks, setTicks] = useState<Tick[]>([]);
  const [vault, setVault] = useState<number | null>(null);
  const [age, setAge] = useState(0);
  const [failed, setFailed] = useState(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    // Seeding from storage has to happen after hydration; the server markup
    // cannot know what this browser observed.
    const seeded = loadTicks("sol-perp");
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (seeded.length > 1) setTicks(seeded);

    const readOracle = async () => {
      try {
        const o = await getOracle();
        if (!alive.current) return;
        setOracle(o);
        setTicks((h) => appendTick("sol-perp", h, o.price));
        setAge(Math.max(0, Math.floor(Date.now() / 1000) - o.publishTime));
        setFailed(false);
      } catch {
        if (alive.current) setFailed(true);
      }
    };

    const readVault = async () => {
      try {
        const v = await getVaultBalance();
        if (alive.current) setVault(v);
      } catch {
        /* ignore */
      }
    };

    readOracle();
    readVault();
    const a = setInterval(readOracle, 8_000);
    const b = setInterval(readVault, 30_000);
    const tick = setInterval(
      () =>
        setOracle((o) => {
          if (o) setAge(Math.max(0, Math.floor(Date.now() / 1000) - o.publishTime));
          return o;
        }),
      1_000
    );

    return () => {
      alive.current = false;
      clearInterval(a);
      clearInterval(b);
      clearInterval(tick);
    };
  }, []);

  const history = ticks.map((t) => t.p);
  const price = oracle?.price ?? history[history.length - 1] ?? 0;
  const ready = history.length >= 3;
  const up = ready ? price >= history[0] : true;
  const delta = ready ? price - history[0] : 0;
  const deltaPct = ready ? (delta / history[0]) * 100 : 0;
  const short = useMemo(
    () => `${marketMeta.programId.slice(0, 4)}…${marketMeta.programId.slice(-4)}`,
    []
  );

  return (
    <section className="relative overflow-hidden">
      <div className="pp-glow" />
      <div className="absolute inset-0 pp-grid-bg" />

      <div className="pp-wrap relative grid items-center gap-14 py-16 lg:grid-cols-[1.02fr_0.98fr] lg:py-24">
        <div>
          <p className="pp-eyebrow">
            <span className="relative flex h-1.5 w-1.5">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#22f26c] opacity-60" />
              <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-[#22f26c]" />
            </span>
            {failed ? "Reading devnet…" : "Live on Solana devnet"}
          </p>

          <h1 className="pp-display mt-6">
            Paradoxical: order books
            <br />
            for the <em>long tail.</em>
          </h1>

          <p className="pp-lead mt-6 max-w-[30rem]">
            Create a token, list its perp, and let supply and demand price it.
            Majors settle on Pyth; brand-new tokens trade against
            creator-seeded quotes — the first cross sets the mark. No AMM, no
            listing committee: 2x leverage, circuit breakers, isolated margin.
          </p>

          <div className="mt-8 flex flex-wrap items-center gap-3">
            <Link href="/app" className="pp-btn pp-btn-primary">
              Launch the terminal
              <ArrowRight size={16} strokeWidth={2.5} aria-hidden />
            </Link>
            <a
              href={`https://explorer.solana.com/address/${marketMeta.programId}?cluster=devnet`}
              target="_blank"
              rel="noreferrer"
              className="pp-btn"
            >
              Read the program
              <ArrowUpRight size={15} className="text-white/40" aria-hidden />
            </a>
          </div>

          <div className="mt-9 flex flex-wrap gap-x-6 gap-y-2 text-[12px] text-white/40">
            <span className="inline-flex items-center gap-1.5">
              <ServerOff size={13} className="text-white/30" /> No backend
            </span>
            <span className="text-white/15">/</span>
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck size={13} className="text-white/30" /> No relayer custody
            </span>
            <span className="text-white/15">/</span>
            <span className="inline-flex items-center gap-1.5">
              <Scale size={13} className="text-white/30" /> Supply &amp; demand pricing
            </span>
          </div>
        </div>

        {/* Live market panel */}
        <div className="pp-card relative overflow-hidden p-0">
            <div className="flex items-center justify-between border-b border-white/[0.06] px-5 py-3.5">
              <div className="flex items-center gap-2">
                <Symbol image={cgMarkets.SOL?.image} />
            </div>
            <span className="flex items-center gap-1.5 text-[10px] uppercase tracking-[0.14em] text-white/35">
              <span className="live-dot h-1 w-1 rounded-full bg-[#22f26c]" />
              live
            </span>
          </div>

          <div className="px-5 pt-5">
            <div className="flex items-end justify-between gap-3">
              <div>
                <div className="text-[10px] uppercase tracking-[0.14em] text-white/35">
                  Pyth mark
                </div>
                <div className="pp-mono mt-1 text-[34px] font-medium leading-none tracking-tight">
                  {oracle ? `$${fmt(price)}` : "—"}
                </div>
              </div>
              <div
                className={`pp-mono pb-0.5 text-[12.5px] font-medium ${
                  up ? "text-[#2ee6a8]" : "text-[#ff5f7d]"
                }`}
              >
                {ready
                  ? `${up ? "▲" : "▼"} $${fmt(Math.abs(delta))} (${fmt(
                      Math.abs(deltaPct),
                      2
                    )}%)`
                  : "reading ticks"}
              </div>
            </div>

            <Sparkline points={history} up={up} />
          </div>

          {cgSol && (
            <div className="flex items-center justify-between gap-3 border-t border-white/[0.06] px-5 py-2.5">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-white/35">
                <span className="text-[#22f26c]/60">CoinGecko</span>
                <span className="pp-mono text-white/60">
                  ${fmt(cgSol.price)}
                </span>
                <span
                  className={`pp-mono ${
                    cgSol.change24h >= 0 ? "text-[#2ee6a8]" : "text-[#ff5f7d]"
                  }`}
                >
                  {cgSol.change24h >= 0 ? "▲" : "▼"}{" "}
                  {Math.abs(cgSol.change24h).toFixed(2)}% 24h
                </span>
                {cgSol.rank > 0 && (
                  <span className="pp-mono">rank #{cgSol.rank}</span>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {cgSol.sparkline7d && cgSol.sparkline7d.length > 1 && (
                  <CgSparkline
                    points={cgSol.sparkline7d}
                    width={64}
                    height={20}
                    up={(cgSol.change7d ?? cgSol.change24h) >= 0}
                  />
                )}
                <span className="text-[9px] uppercase tracking-[0.12em] text-white/25">
                  7d ref
                </span>
              </div>
            </div>
          )}

          <dl className="grid grid-cols-2 divide-x divide-white/[0.06] border-t border-white/[0.06]">
            <div className="px-5 py-3.5">
              <dt className="text-[10px] uppercase tracking-[0.12em] text-white/35">
                Oracle confidence
              </dt>
              <dd className="pp-mono mt-1 text-[13px]">
                ±${oracle ? fmt(oracle.conf) : "—"}
              </dd>
            </div>
            <div className="px-5 py-3.5">
              <dt className="text-[10px] uppercase tracking-[0.12em] text-white/35">
                Vault TVL
              </dt>
              <dd className="pp-mono mt-1 text-[13px]">
                {vault === null ? "—" : `$${fmt(vault, 0)}`}
              </dd>
            </div>
            <div className="px-5 py-3.5">
              <dt className="text-[10px] uppercase tracking-[0.12em] text-white/35">
                Updated
              </dt>
              <dd className="pp-mono mt-1 text-[13px]">
                {oracle ? `${age}s ago` : "—"}
              </dd>
            </div>
            <div className="px-5 py-3.5">
              <dt className="text-[10px] uppercase tracking-[0.12em] text-white/35">
                Max leverage
              </dt>
              <dd className="pp-mono mt-1 text-[13px]">10x</dd>
            </div>
          </dl>

          <div className="flex items-center justify-between border-t border-white/[0.06] bg-black/20 px-5 py-2.5 text-[10.5px] text-white/35">
            <span className="pp-mono">program {short}</span>
            <Link href="/markets" className="pp-mono transition-colors hover:text-white/70">
              also live: APP-PERP · book-priced →
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}
