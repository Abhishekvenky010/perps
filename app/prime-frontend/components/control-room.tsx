"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useWallet } from "@solana/wallet-adapter-react";
import { WalletMultiButton } from "@solana/wallet-adapter-react-ui";
import {
  fetchActivity,
  type Activity,
  type WalletLike,
} from "@/lib/perp";
import {
  fetchControl,
  stressAt,
  stressCurve,
  walletLabel,
  type ControlSnapshot,
  type PositionRisk,
  type StressResult,
} from "@/lib/control";
import { processNextRequest, settleEvents } from "@/lib/crank";

const usd = (n: number, d = 0) =>
  n.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  });

const num = (n: number, d = 2) =>
  n.toLocaleString("en-US", {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  });

const signed = (n: number, d = 2) =>
  `${n > 0 ? "+" : ""}${num(n, d)}`;

const pct = (n: number, d = 1) => `${n > 0 ? "+" : ""}${n.toFixed(d)}%`;

const short = (s: string) => `${s.slice(0, 4)}…${s.slice(-4)}`;

const healthLabel = (h: number) => {
  if (!Number.isFinite(h)) return "∞";
  if (h >= 100) return ">10,000%";
  return `${(h * 100).toFixed(0)}%`;
};

const ageLabel = (ts: number | null) => {
  if (!ts) return "—";
  const s = Math.max(0, Math.floor(Date.now() / 1000) - ts);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  return `${Math.floor(s / 3600)}h ago`;
};

const humanError = (e: any) =>
  e?.error?.errorMessage ??
  e?.logs?.slice(-1)?.[0] ??
  e?.message ??
  "Transaction failed";

type Note = { kind: "ok" | "err" | "info"; text: string; sig?: string } | null;

export default function ControlRoom() {
  const { publicKey, signTransaction, signAllTransactions } = useWallet();
  const wallet: WalletLike | null = useMemo(() => {
    if (!publicKey || !signTransaction || !signAllTransactions) return null;
    return { publicKey, signTransaction, signAllTransactions };
  }, [publicKey, signTransaction, signAllTransactions]);

  const [snapshot, setSnapshot] = useState<ControlSnapshot | null>(null);
  const [activity, setActivity] = useState<Activity[]>([]);
  const [stress, setStress] = useState(0);
  const [busy, setBusy] = useState<"match" | "settle" | null>(null);
  const [note, setNote] = useState<Note>(null);
  const alive = useRef(true);

  const refresh = useCallback(async () => {
    try {
      const next = await fetchControl();
      if (alive.current) setSnapshot(next);
    } catch (e) {
      console.error("control", e);
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    refresh();
    const id = setInterval(refresh, 6000);
    return () => {
      alive.current = false;
      clearInterval(id);
    };
  }, [refresh]);

  const loadActivity = useCallback(async () => {
    try {
      const next = await fetchActivity(7);
      if (alive.current) setActivity(next);
    } catch (e) {
      console.error("activity", e);
    }
  }, []);

  useEffect(() => {
    loadActivity();
    const id = setInterval(loadActivity, 15_000);
    return () => clearInterval(id);
  }, [loadActivity]);

  useEffect(() => {
    if (!note) return;
    const id = setTimeout(() => setNote(null), 9000);
    return () => clearTimeout(id);
  }, [note]);

  const mark = snapshot?.oracle.price ?? 0;
  const simMark = mark * (1 + stress / 100);
  const result = useMemo(
    () => (snapshot ? stressAt(snapshot, simMark) : null),
    [snapshot, simMark]
  );
  const curve = useMemo(
    () => (snapshot ? stressCurve(snapshot, 25) : []),
    [snapshot]
  );

  const crank = async (kind: "match" | "settle") => {
    if (!wallet) return;
    setBusy(kind);
    setNote(null);
    try {
      const res =
        kind === "match"
          ? await processNextRequest(wallet)
          : await settleEvents(wallet);
      if (res.empty) {
        setNote({
          kind: "info",
          text:
            kind === "match"
              ? "Request queue is empty — another wallet already matched it."
              : "Event queue is empty — fills are already settled.",
        });
      } else {
        setNote({
          kind: "ok",
          text: `You ${res.detail}.`,
          sig: res.signature,
        });
      }
      await Promise.all([refresh(), loadActivity()]);
    } catch (e: any) {
      setNote({ kind: "err", text: humanError(e) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="min-h-screen">
      <div className="mx-auto w-full max-w-[1400px] px-4 pb-12 pt-4 sm:px-6">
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
                  control room
                </span>
              </div>
              <p className="text-[10.5px] text-white/35">
                every number decoded from devnet accounts
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <Link
              href="/app"
              className="hidden rounded-full border border-white/[0.08] bg-white/[0.02] px-3 py-1.5 text-[11px] text-white/55 transition-colors hover:text-white sm:block"
            >
              ← Terminal
            </Link>
            <a
              href="https://github.com/Abhishekvenky010/perps"
              target="_blank"
              rel="noreferrer"
              className="hidden text-[11px] text-white/40 transition-colors hover:text-white sm:block"
            >
              GitHub
            </a>
            <WalletMultiButton />
          </div>
        </header>

        <div className="mt-7 flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="pp-eyebrow">Control room</div>
            <h1 className="mt-2 text-[clamp(26px,3.4vw,40px)] font-semibold leading-[1.05] tracking-[-0.03em]">
              Drag the market.
              <span className="text-white/35"> Watch the margin engine.</span>
            </h1>
            <p className="mt-2 max-w-[56ch] text-[13px] leading-relaxed text-white/45">
              A live stress test over the exchange&apos;s real positions, the
              exact oracle checks the program runs, and the two instructions
              anyone can send to run it.
            </p>
          </div>
          <div className="flex items-center gap-2 rounded-full border border-white/[0.08] bg-white/[0.02] px-3 py-1.5">
            <span
              className={`live-dot h-1.5 w-1.5 rounded-full ${
                snapshot && snapshot.oracle.age < 60
                  ? "bg-[#22f26c]"
                  : "bg-amber-400"
              }`}
            />
            <span className="pp-mono text-[10.5px] text-white/50">
              {snapshot
                ? `oracle ${snapshot.oracle.age}s · seq ${snapshot.market.sequence}`
                : "reading devnet…"}
            </span>
          </div>
        </div>

        {!snapshot ? (
          <div className="mt-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {Array.from({ length: 8 }).map((_, i) => (
              <div
                key={i}
                className="h-24 animate-pulse rounded-2xl border border-white/[0.05] bg-white/[0.02]"
              />
            ))}
          </div>
        ) : (
          <>
            <KpiStrip snapshot={snapshot} />

            <div className="mt-3 grid gap-3 xl:grid-cols-12">
              <section className="rounded-2xl border border-white/[0.07] bg-[#0e1015] xl:col-span-8">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-white/[0.06] px-4 py-3.5">
                  <div>
                    <h2 className="text-[13px] font-semibold text-white/90">
                      Stress lab
                    </h2>
                    <p className="mt-0.5 text-[10.5px] text-white/35">
                      hypothetical mark · same maintenance math as{" "}
                      <span className="pp-mono">risk.rs</span>
                    </p>
                  </div>
                  <div className="flex items-center gap-1">
                    {[-10, -5, 0, 5, 10].map((v) => (
                      <button
                        key={v}
                        onClick={() => setStress(v)}
                        className={`rounded-md border px-2 py-1 text-[10px] transition-colors ${
                          stress === v
                            ? "border-[#22f26c]/40 bg-[#22f26c]/10 text-[#5ef2a2]"
                            : "border-white/[0.08] text-white/45 hover:border-white/20 hover:text-white"
                        }`}
                      >
                        {v === 0 ? "oracle" : `${v > 0 ? "+" : ""}${v}%`}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid gap-4 px-4 pb-2 pt-4 sm:grid-cols-[1fr_auto] sm:items-end">
                  <div>
                    <div className="flex items-baseline gap-3">
                      <span className="pp-mono text-[34px] font-medium leading-none tracking-tight">
                        {usd(simMark, 2)}
                      </span>
                      <span
                        className={`pp-mono rounded-full px-2 py-0.5 text-[11px] ${
                          stress > 0
                            ? "bg-[#2ee6a8]/10 text-[#2ee6a8]"
                            : stress < 0
                            ? "bg-[#ff5f7d]/10 text-[#ff8fa3]"
                            : "bg-white/[0.06] text-white/45"
                        }`}
                      >
                        {pct(stress)}
                      </span>
                    </div>
                    <p className="mt-1.5 text-[11px] text-white/35">
                      Pyth mark{" "}
                      <span className="pp-mono text-white/55">
                        {usd(mark, 2)}
                      </span>{" "}
                      · change the mark, not the positions
                    </p>
                  </div>

                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    <Tile
                      label="Liquidatable"
                      value={`${result?.liquidatable ?? 0}`}
                      sub={`of ${snapshot.positions.length} positions`}
                      tone={
                        (result?.liquidatable ?? 0) > 0 ? "down" : "up"
                      }
                    />
                    <Tile
                      label="Loss beyond margin"
                      value={usd(result?.badDebt ?? 0, 0)}
                      sub="shortfall at this mark"
                      tone={(result?.badDebt ?? 0) > 0 ? "down" : "flat"}
                    />
                    <Tile
                      label="Liquidation fees"
                      value={usd(result?.fees ?? 0, 2)}
                      sub="if liquidated · 0.5%"
                      tone="flat"
                    />
                    <Tile
                      label="Insurance covers"
                      value={
                        (result?.badDebt ?? 0) > 0
                          ? `${((snapshot.balances.insurance /
                              Math.max(1, result?.badDebt ?? 0)) *
                              100
                            ).toFixed(0)}%`
                          : "—"
                      }
                      sub={usd(snapshot.balances.insurance, 0)}
                      tone="flat"
                    />
                  </div>
                </div>

                <div className="px-3">
                  <input
                    type="range"
                    min={-25}
                    max={25}
                    step={0.5}
                    value={stress}
                    onChange={(e) => setStress(Number(e.target.value))}
                    className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-white/10 accent-[#ff5f7d]"
                    aria-label="Simulated mark change"
                  />
                  <div className="mt-1 flex justify-between px-1 text-[9px] text-white/25">
                    <span>−25%</span>
                    <span>−10%</span>
                    <span>oracle</span>
                    <span>+10%</span>
                    <span>+25%</span>
                  </div>
                </div>

                <div className="mt-2 px-1">
                  <CascadeChart
                    curve={curve}
                    stress={stress}
                    mark={mark}
                  />
                </div>

                <div className="border-t border-white/[0.06]">
                  <PositionTable
                    positions={result?.positions ?? []}
                    stress={stress}
                    mark={simMark}
                  />
                </div>
              </section>

              <div className="flex flex-col gap-3 xl:col-span-4">
                <OracleCard
                  oracle={snapshot.oracle}
                  onRefresh={refresh}
                />
                <SolvencyCard snapshot={snapshot} />
              </div>
            </div>

            <CrankConsole
              snapshot={snapshot}
              activity={activity}
              wallet={wallet}
              busy={busy}
              note={note}
              onCrank={crank}
              onDismiss={() => setNote(null)}
            />

            <p className="mt-4 text-center text-[10.5px] leading-relaxed text-white/20">
              No admin key, no backend and no indexer in this page. Data is read
              with <span className="pp-mono">getProgramAccounts</span>, risk is
              recomputed in the browser, and both crank buttons are ordinary
              signed transactions.
            </p>
          </>
        )}
      </div>
    </div>
  );
}

function KpiStrip({ snapshot }: { snapshot: ControlSnapshot }) {
  const { balances, exposure } = snapshot;
  const gross = Math.max(exposure.longs + exposure.shorts, 1);
  const longShare = (exposure.longs / gross) * 100;
  const backed = balances.vault / Math.max(1, balances.userCollateral);

  return (
    <div className="mt-6 grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6">
      <Kpi label="Vault" value={usd(balances.vault, 0)} sub="USDC backing" />
      <Kpi
        label="Insurance"
        value={usd(balances.insurance, 0)}
        sub="bad-debt buffer"
      />
      <Kpi
        label="Open interest"
        value={usd(exposure.grossNotional, 0)}
        sub={`${snapshot.positions.length} positions · ${num(
          exposure.grossQty,
          2
        )} SOL`}
      />
      <Kpi
        label="Net exposure"
        value={`${signed(exposure.netQty, 2)} SOL`}
        sub={`${exposure.longs} long / ${exposure.shorts} short`}
        bar={
          <div className="mt-2 flex h-1 overflow-hidden rounded-full bg-[#ff5f7d]/40">
            <div
              className="bg-[#2ee6a8]"
              style={{ width: `${longShare}%` }}
            />
          </div>
        }
      />
      <Kpi
        label="Oracle"
        value={usd(snapshot.oracle.price, 2)}
        sub={`Pyth · ${snapshot.oracle.age}s · ±${usd(
          snapshot.oracle.conf,
          2
        )}`}
      />
      <Kpi
        label="Crank queue"
        value={`${snapshot.queues.requests} req`}
        sub={`${snapshot.queues.events} events · ${backed.toFixed(2)}x backed`}
      />
    </div>
  );
}

function Kpi({
  label,
  value,
  sub,
  bar,
}: {
  label: string;
  value: string;
  sub: string;
  bar?: React.ReactNode;
}) {
  return (
    <div className="rounded-2xl border border-white/[0.07] bg-[#0e1015] px-3.5 py-3">
      <div className="text-[9px] uppercase tracking-[0.12em] text-white/30">
        {label}
      </div>
      <div className="pp-mono mt-1.5 text-[17px] leading-none tracking-tight text-white/90">
        {value}
      </div>
      <div className="mt-1.5 truncate text-[10px] text-white/30">{sub}</div>
      {bar}
    </div>
  );
}

function Tile({
  label,
  value,
  sub,
  tone,
}: {
  label: string;
  value: string;
  sub: string;
  tone: "up" | "down" | "flat";
}) {
  return (
    <div className="rounded-xl border border-white/[0.06] bg-white/[0.02] px-2.5 py-2">
      <div className="text-[8.5px] uppercase tracking-[0.1em] text-white/30">
        {label}
      </div>
      <div
        className={`pp-mono mt-1 text-[14px] leading-none ${
          tone === "down"
            ? "text-[#ff8fa3]"
            : tone === "up"
            ? "text-[#5ef2a2]"
            : "text-white/85"
        }`}
      >
        {value}
      </div>
      <div className="mt-1 truncate text-[9px] text-white/25">{sub}</div>
    </div>
  );
}

function CascadeChart({
  curve,
  stress,
  mark,
}: {
  curve: StressResult[];
  stress: number;
  mark: number;
}) {
  if (!curve.length) return null;
  const W = 700;
  const H = 176;
  const pad = { l: 6, r: 6, t: 18, b: 22 };
  const innerW = W - pad.l - pad.r;
  const innerH = H - pad.t - pad.b;

  const maxLiq = Math.max(1, ...curve.map((c) => c.liquidatedNotional));
  const maxDebt = Math.max(1, ...curve.map((c) => c.badDebt));
  const x = (delta: number) => pad.l + ((delta + 25) / 50) * innerW;
  const yBar = (v: number) => H - pad.b - (v / maxLiq) * innerH;
  const yDebt = (v: number) => H - pad.b - (v / maxDebt) * innerH;
  const barW = (innerW / curve.length) * 0.72;

  const line = curve
    .map((c, i) => `${i === 0 ? "M" : "L"}${x(c.deltaPct)},${yDebt(c.badDebt)}`)
    .join(" ");

  const at = curve.reduce((best, c) =>
    Math.abs(c.deltaPct - stress) < Math.abs(best.deltaPct - stress) ? c : best
  );

  return (
    <div className="relative">
      <div className="flex items-center gap-4 px-2 pb-1 text-[9px] text-white/30">
        <span className="flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-sm bg-[#ff5f7d]/70" />
          liquidated notional
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-0.5 w-3 rounded-full bg-amber-300/80" />
          bad debt
        </span>
        <span className="ml-auto hidden sm:block">
          oracle {usd(mark, 2)}
        </span>
      </div>

      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full"
        role="img"
        aria-label="Liquidation cascade under a hypothetical price move"
      >
        {[0.25, 0.5, 0.75, 1].map((f) => (
          <line
            key={f}
            x1={pad.l}
            x2={W - pad.r}
            y1={pad.t + innerH * (1 - f)}
            y2={pad.t + innerH * (1 - f)}
            stroke="rgba(255,255,255,0.04)"
            strokeWidth="1"
          />
        ))}

        {curve.map((c) => {
          if (c.liquidatedNotional <= 0) return null;
          const h = Math.max(1, H - pad.b - yBar(c.liquidatedNotional));
          return (
            <rect
              key={c.deltaPct}
              x={x(c.deltaPct) - barW / 2}
              y={H - pad.b - h}
              width={barW}
              height={h}
              rx="1"
              fill={
                c.badDebt > 0
                  ? "rgba(255,95,125,0.75)"
                  : "rgba(255,95,125,0.38)"
              }
            />
          );
        })}

        <path
          d={line}
          fill="none"
          stroke="rgba(252,211,77,0.8)"
          strokeWidth="1.5"
        />

        <line
          x1={x(0)}
          x2={x(0)}
          y1={pad.t}
          y2={H - pad.b}
          stroke="rgba(255,255,255,0.16)"
          strokeDasharray="2 3"
        />
        <line
          x1={x(stress)}
          x2={x(stress)}
          y1={pad.t}
          y2={H - pad.b}
          stroke="rgba(34,242,108,0.7)"
          strokeDasharray="3 3"
        />
        <circle
          cx={x(stress)}
          cy={yDebt(at.badDebt)}
          r="3"
          fill="#22f26c"
        />

        <text
          x={pad.l}
          y={H - 5}
          fill="rgba(255,255,255,0.22)"
          fontSize="8"
          fontFamily="monospace"
        >
          −25%
        </text>
        <text
          x={x(0)}
          y={H - 5}
          fill="rgba(255,255,255,0.3)"
          fontSize="8"
          fontFamily="monospace"
          textAnchor="middle"
        >
          oracle
        </text>
        <text
          x={W - pad.r}
          y={H - 5}
          fill="rgba(255,255,255,0.22)"
          fontSize="8"
          fontFamily="monospace"
          textAnchor="end"
        >
          +25%
        </text>
        <text
          x={W - pad.r}
          y={pad.t - 6}
          fill="rgba(255,255,255,0.28)"
          fontSize="8"
          fontFamily="monospace"
          textAnchor="end"
        >
          max {usd(maxLiq, 0)} liquidated
        </text>
      </svg>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-white/[0.05] bg-white/[0.02] px-3 py-2 text-[10px] text-white/35">
        <span>
          at{" "}
          <span className="pp-mono text-white/70">{pct(stress)}</span> ·{" "}
          <span
            className={
              at.liquidatable > 0 ? "text-[#ff8fa3]" : "text-[#5ef2a2]"
            }
          >
            {at.liquidatable} liquidatable
          </span>
        </span>
        <span>
          liquidated{" "}
          <span className="pp-mono text-white/70">
            {usd(at.liquidatedNotional, 0)}
          </span>
        </span>
        <span>
          bad debt{" "}
          <span className="pp-mono text-amber-300/80">
            {usd(at.badDebt, 0)}
          </span>
        </span>
        <span className="ml-auto hidden sm:block">
          losses are capped at posted margin
        </span>
      </div>
    </div>
  );
}

function PositionTable({
  positions,
  stress,
  mark,
}: {
  positions: PositionRisk[];
  stress: number;
  mark: number;
}) {
  if (!positions.length) {
    return (
      <div className="px-4 py-8 text-center text-[11.5px] text-white/30">
        No open positions. Place an order in the terminal to populate the stress
        test.
      </div>
    );
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[660px] text-left">
        <thead>
          <tr className="text-[9px] uppercase tracking-[0.1em] text-white/25">
            <th className="px-4 py-2 font-normal">Account</th>
            <th className="px-2 py-2 font-normal">Side</th>
            <th className="px-2 py-2 text-right font-normal">Size</th>
            <th className="px-2 py-2 text-right font-normal">Entry</th>
            <th className="px-2 py-2 text-right font-normal">Liq. price</th>
            <th className="px-2 py-2 text-right font-normal">To liq.</th>
            <th className="px-2 py-2 font-normal">Maintenance</th>
            <th className="px-4 py-2 text-right font-normal">State</th>
          </tr>
        </thead>
        <tbody className="pp-mono text-[11px]">
          {positions.map((p) => {
            const distance = (p.liquidationPrice / (mark || 1) - 1) * 100;
            const usage = Number.isFinite(p.health)
              ? Math.min(100, 100 / Math.max(p.health, 0.0001))
              : 0;
            const state = p.liquidatable
              ? { text: "liquidatable", cls: "bg-[#ff5f7d]/15 text-[#ff8fa3]" }
              : p.health < 1.6
              ? { text: "at risk", cls: "bg-amber-400/10 text-amber-300" }
              : { text: "healthy", cls: "bg-[#22f26c]/10 text-[#5ef2a2]" };
            return (
              <tr
                key={p.pubkey}
                className={`border-t border-white/[0.05] ${
                  p.liquidatable ? "bg-[#ff5f7d]/[0.04]" : ""
                }`}
              >
                <td className="px-4 py-2 text-white/70">
                  {p.label === short(p.owner) ? (
                    <span className="text-white/45">{p.label}</span>
                  ) : (
                    <span className="text-[#5ef2a2]/80">{p.label}</span>
                  )}
                  <span className="ml-2 text-[9px] text-white/25">
                    {short(p.owner)}
                  </span>
                </td>
                <td className="px-2 py-2">
                  <span
                    className={
                      p.side === "long" ? "text-[#5ef2a2]" : "text-[#ff8fa3]"
                    }
                  >
                    {p.side}
                  </span>
                </td>
                <td className="px-2 py-2 text-right text-white/65">
                  {num(Math.abs(p.quantity), 3)}
                </td>
                <td className="px-2 py-2 text-right text-white/45">
                  {usd(p.entryPrice, 2)}
                </td>
                <td className="px-2 py-2 text-right text-white/65">
                  {p.liquidationPrice > 0 ? usd(p.liquidationPrice, 2) : "—"}
                </td>
                <td
                  className={`px-2 py-2 text-right ${
                    Math.abs(distance) < 10
                      ? "text-[#ff8fa3]"
                      : "text-white/35"
                  }`}
                >
                  {p.liquidationPrice > 0 ? `${distance.toFixed(1)}%` : "—"}
                </td>
                <td className="px-2 py-2">
                  <div className="flex items-center gap-2">
                    <div className="h-1 w-16 overflow-hidden rounded-full bg-white/[0.07]">
                      <div
                        className={`h-full ${
                          p.liquidatable
                            ? "bg-[#ff5f7d]"
                            : p.health < 1.6
                            ? "bg-amber-400"
                            : "bg-[#22f26c]/70"
                        }`}
                        style={{ width: `${usage}%` }}
                      />
                    </div>
                    <span className="text-[9.5px] text-white/40">
                      {healthLabel(p.health)}
                    </span>
                  </div>
                </td>
                <td className="px-4 py-2 text-right">
                  <span
                    className={`rounded-full px-2 py-0.5 text-[9px] uppercase tracking-[0.06em] ${state.cls}`}
                  >
                    {state.text}
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {stress !== 0 && (
        <div className="px-4 py-2 text-[9.5px] text-white/25">
          Hypothetical mark {pct(stress)} from oracle. Nothing has been
          liquidated.
        </div>
      )}
    </div>
  );
}

function OracleCard({
  oracle,
  onRefresh,
}: {
  oracle: ControlSnapshot["oracle"];
  onRefresh: () => void;
}) {
  const checks = [
    {
      ok: oracle.checks.owner,
      label: "Account owner",
      value: oracle.ownerLabel,
    },
    {
      ok: oracle.checks.feedId,
      label: "Feed id",
      value: "ef0d8b6f…b56d",
    },
    {
      ok: oracle.checks.fresh,
      label: "Freshness",
      value: `${oracle.age}s ≤ ${60}s`,
    },
    {
      ok: oracle.checks.confidence,
      label: "Confidence",
      value: `±${usd(oracle.conf, 2)} · ${oracle.confBps.toFixed(
        1
      )} bps ≤ 100`,
    },
    {
      ok: oracle.checks.positive,
      label: "Positive price",
      value: usd(oracle.price, 2),
    },
  ];

  return (
    <section className="rounded-2xl border border-white/[0.07] bg-[#0e1015] px-4 py-3.5">
      <header className="flex items-start justify-between gap-2">
        <div>
          <h2 className="text-[13px] font-semibold text-white/90">
            Oracle attestation
          </h2>
          <p className="mt-0.5 text-[10.5px] text-white/35">
            the program&apos;s own checks, live
          </p>
        </div>
        <span className="rounded-full bg-[#22f26c]/10 px-2 py-0.5 text-[9px] uppercase tracking-[0.08em] text-[#5ef2a2]">
          PriceUpdateV2
        </span>
      </header>

      <ul className="mt-3 space-y-2">
        {checks.map((c) => (
          <li key={c.label} className="flex items-start justify-between gap-3">
            <span className="flex items-center gap-1.5 text-[10.5px] text-white/35">
              <span
                className={`grid h-3.5 w-3.5 place-items-center rounded-full text-[8px] ${
                  c.ok
                    ? "bg-[#22f26c]/15 text-[#5ef2a2]"
                    : "bg-[#ff5f7d]/15 text-[#ff8fa3]"
                }`}
              >
                {c.ok ? "✓" : "✕"}
              </span>
              {c.label}
            </span>
            <span className="pp-mono text-right text-[10px] text-white/60">
              {c.value}
            </span>
          </li>
        ))}
      </ul>

      <div className="mt-3 flex items-center justify-between border-t border-white/[0.06] pt-2.5">
        <a
          href={`https://explorer.solana.com/address/${oracle.account}?cluster=devnet`}
          target="_blank"
          rel="noreferrer"
          className="pp-mono text-[9.5px] text-white/30 hover:text-white/60"
        >
          {short(oracle.account)} · {oracle.ownerLabel} ↗
        </a>
        <button
          onClick={onRefresh}
          className="rounded-md border border-white/[0.08] px-2 py-0.5 text-[9.5px] text-white/45 hover:border-white/20 hover:text-white"
        >
          re-read
        </button>
      </div>
    </section>
  );
}

function SolvencyCard({ snapshot }: { snapshot: ControlSnapshot }) {
  const { vault, insurance, userCollateral } = snapshot.balances;
  const surplus = vault - userCollateral;
  const coverage = userCollateral > 0 ? vault / userCollateral : Infinity;
  const liabilitiesShare =
    vault > 0 ? Math.min(100, (userCollateral / vault) * 100) : 0;

  return (
    <section className="rounded-2xl border border-white/[0.07] bg-[#0e1015] px-4 py-3.5">
      <header className="flex items-start justify-between gap-2">
        <div>
          <h2 className="text-[13px] font-semibold text-white/90">
            Solvency
          </h2>
          <p className="mt-0.5 text-[10.5px] text-white/35">
            vault assets vs user claims
          </p>
        </div>
        <span
          className={`rounded-full px-2 py-0.5 text-[9px] uppercase tracking-[0.08em] ${
            coverage >= 1
              ? "bg-[#22f26c]/10 text-[#5ef2a2]"
              : "bg-[#ff5f7d]/15 text-[#ff8fa3]"
          }`}
        >
          {Number.isFinite(coverage) ? `${coverage.toFixed(2)}x` : "—"}
        </span>
      </header>

      <div className="mt-3 flex h-2 overflow-hidden rounded-full bg-white/[0.06]">
        <div
          className="h-full bg-[#22f26c]/60"
          style={{ width: `${liabilitiesShare}%` }}
        />
        <div className="h-full flex-1 bg-white/[0.08]" />
      </div>
      <div className="mt-1 flex justify-between text-[9px] text-white/25">
        <span>user claims</span>
        <span>surplus</span>
      </div>

      <dl className="mt-3 space-y-1.5 text-[10.5px]">
        <Row label="Vault assets" value={usd(vault, 0)} />
        <Row label="User collateral" value={usd(userCollateral, 0)} />
        <Row
          label="Surplus"
          value={usd(surplus, 0)}
          tone={surplus >= 0 ? "up" : "down"}
        />
        <Row label="Insurance fund" value={usd(insurance, 0)} />
        <Row
          label="Bad-debt cover"
          value={`${usd(insurance, 0)} buffer`}
          tone="flat"
        />
      </dl>

      <p className="mt-3 border-t border-white/[0.06] pt-2.5 text-[9.5px] leading-relaxed text-white/25">
        Positions are isolated, so a trader can lose at most the margin posted.
        The insurance fund absorbs gaps that jump through a liquidation.
      </p>
    </section>
  );
}

function Row({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone?: "up" | "down" | "flat";
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <dt className="text-white/30">{label}</dt>
      <dd
        className={`pp-mono ${
          tone === "up"
            ? "text-[#5ef2a2]"
            : tone === "down"
            ? "text-[#ff8fa3]"
            : "text-white/65"
        }`}
      >
        {value}
      </dd>
    </div>
  );
}

function CrankConsole({
  snapshot,
  activity,
  wallet,
  busy,
  note,
  onCrank,
  onDismiss,
}: {
  snapshot: ControlSnapshot;
  activity: Activity[];
  wallet: WalletLike | null;
  busy: "match" | "settle" | null;
  note: Note;
  onCrank: (kind: "match" | "settle") => void;
  onDismiss: () => void;
}) {
  const { queues } = snapshot;
  const known = [
    "7iLMjQwa9AohCWTpd2bsS1GAP4YCzYQpEmaALUFd8qu8",
    "2T3kUxTrmKrCgN3UHt9cY3YLrPgHmAQKdrsffDsUEvxE",
    "24Fh1QHh9HRUBYojuYAcqSyfoymoAAN4rzpxceyAoUkq",
    "HTxNBH1qp4UX9aPzHaMWhoKGXfihUomLARDmXAzi5vPh",
  ];
  const operators = new Set(
    activity.map((a) => a.signer).filter((s): s is string => Boolean(s))
  );
  const external = [...operators].filter((s) => !known.includes(s)).length;

  return (
    <section className="mt-3 rounded-2xl border border-white/[0.07] bg-[#0e1015]">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-white/[0.06] px-4 py-3.5">
        <div>
          <h2 className="text-[13px] font-semibold text-white/90">
            Crank console
          </h2>
          <p className="mt-0.5 text-[10.5px] text-white/35">
            the two instructions that move the exchange — no privileged sender
          </p>
        </div>
        <span className="rounded-full border border-white/10 px-2 py-0.5 text-[9px] uppercase tracking-[0.08em] text-white/35">
          permissionless
        </span>
      </div>

      <div className="grid gap-4 px-4 py-4 lg:grid-cols-12">
        <div className="lg:col-span-4">
          <QueueGauge
            label="Request queue"
            count={queues.requests}
            capacity={queues.requestCapacity}
            tone="accent"
          />
          <QueueGauge
            label="Event queue"
            count={queues.events}
            capacity={queues.eventCapacity}
            tone="amber"
            className="mt-3"
          />
          <p className="mt-3 text-[9.5px] leading-relaxed text-white/25">
            A fill is two steps: matching the queued request, then settling the
            event into positions and balances.
          </p>
        </div>

        <div className="flex flex-col gap-2 lg:col-span-4">
          <button
            disabled={!wallet || busy !== null}
            onClick={() => onCrank("match")}
            className="flex items-center justify-between gap-3 rounded-xl border border-[#22f26c]/30 bg-[#22f26c]/10 px-3.5 py-3 text-left transition-colors hover:bg-[#22f26c]/15 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <span>
              <span className="block text-[12px] font-semibold text-[#5ef2a2]">
                {busy === "match" ? "Matching…" : "Match next request"}
              </span>
              <span className="mt-0.5 block text-[9.5px] text-white/35">
                calls <span className="pp-mono">process_request</span> as your
                wallet
              </span>
            </span>
            <span className="pp-mono text-[10px] text-white/30">
              {queues.requests > 0 ? `${queues.requests} queued` : "empty"}
            </span>
          </button>

          <button
            disabled={!wallet || busy !== null}
            onClick={() => onCrank("settle")}
            className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.1] bg-white/[0.03] px-3.5 py-3 text-left transition-colors hover:border-white/20 hover:bg-white/[0.05] disabled:cursor-not-allowed disabled:opacity-40"
          >
            <span>
              <span className="block text-[12px] font-semibold text-white/85">
                {busy === "settle" ? "Settling…" : "Settle events"}
              </span>
              <span className="mt-0.5 block text-[9.5px] text-white/35">
                calls <span className="pp-mono">consume_events</span> up to 16 at
                a time
              </span>
            </span>
            <span className="pp-mono text-[10px] text-white/30">
              {queues.events > 0 ? `${queues.events} queued` : "empty"}
            </span>
          </button>

          {!wallet && (
            <p className="px-1 text-[10px] text-white/30">
              Connect a wallet to crank. It needs a little devnet SOL for the
              fee.
            </p>
          )}

          {note && (
            <div
              className={`rounded-lg border px-3 py-2 text-[10.5px] ${
                note.kind === "ok"
                  ? "border-[#22f26c]/25 bg-[#22f26c]/[0.06] text-[#9df8c1]"
                  : note.kind === "err"
                  ? "border-[#ff5f7d]/25 bg-[#ff5f7d]/[0.06] text-[#ffb3c0]"
                  : "border-white/10 bg-white/[0.03] text-white/55"
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <span>{note.text}</span>
                <button
                  onClick={onDismiss}
                  className="shrink-0 text-white/30 hover:text-white/70"
                >
                  ✕
                </button>
              </div>
              {note.sig && (
                <a
                  href={`https://explorer.solana.com/tx/${note.sig}?cluster=devnet`}
                  target="_blank"
                  rel="noreferrer"
                  className="pp-mono mt-1 inline-block text-[9.5px] text-[#5ef2a2] hover:underline"
                >
                  {note.sig.slice(0, 16)}… ↗
                </a>
              )}
            </div>
          )}
        </div>

        <div className="lg:col-span-4">
          <div className="flex items-center justify-between text-[9px] uppercase tracking-[0.1em] text-white/25">
            <span>Recent program activity</span>
            <span className="pp-mono normal-case tracking-normal text-white/30">
              {operators.size} wallet{operators.size === 1 ? "" : "s"}
            </span>
          </div>
          <ul className="mt-2 space-y-1.5">
            {activity.length === 0 && (
              <li className="text-[10px] text-white/25">Waiting for devnet…</li>
            )}
            {activity.map((a) => (
              <li
                key={a.signature}
                className="flex items-center justify-between gap-2 text-[10px]"
              >
                <span className="min-w-0 truncate text-white/45">
                  {a.instruction ?? "program call"}
                </span>
                <span className="flex shrink-0 items-center gap-2">
                  <span
                    className={`pp-mono ${
                      a.signer && known.includes(a.signer)
                        ? "text-white/35"
                        : "text-[#5ef2a2]/70"
                    }`}
                  >
                    {a.signer
                      ? known.includes(a.signer)
                        ? walletLabel(a.signer)
                        : short(a.signer)
                      : "—"}
                  </span>
                  <span className="text-white/20">{ageLabel(a.blockTime)}</span>
                  <a
                    href={`https://explorer.solana.com/tx/${a.signature}?cluster=devnet`}
                    target="_blank"
                    rel="noreferrer"
                    className="text-white/20 hover:text-white/60"
                    aria-label="Open transaction"
                  >
                    ↗
                  </a>
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-[9.5px] leading-relaxed text-white/25">
            {external > 0
              ? "Wallets outside the demo scripts are already cranking."
              : "The bots are ordinary wallets. The program never checks who signs."}
          </p>
        </div>
      </div>
    </section>
  );
}

function QueueGauge({
  label,
  count,
  capacity,
  tone,
  className = "",
}: {
  label: string;
  count: number;
  capacity: number;
  tone: "accent" | "amber";
  className?: string;
}) {
  const pctFull = capacity > 0 ? Math.min(100, (count / capacity) * 100) : 0;
  return (
    <div className={className}>
      <div className="flex items-baseline justify-between">
        <span className="text-[9px] uppercase tracking-[0.1em] text-white/30">
          {label}
        </span>
        <span className="pp-mono text-[11px] text-white/70">
          {count}
          <span className="text-[9px] text-white/25"> / {capacity}</span>
        </span>
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-white/[0.06]">
        <div
          className={`h-full ${
            tone === "accent" ? "bg-[#22f26c]/70" : "bg-amber-300/70"
          }`}
          style={{ width: `${Math.max(pctFull, count > 0 ? 3 : 0)}%` }}
        />
      </div>
    </div>
  );
}
