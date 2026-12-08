"use client";
import { TrendingDown, TrendingUp } from "lucide-react";

import { useMemo, useState } from "react";
import { PAIR } from "@/lib/perp";

const fmt = (n: number, d = 2) =>
  n.toLocaleString("en-US", {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  });

const px = (n: number) => (n >= 1000 ? 1 : n >= 100 ? 2 : n >= 1 ? 3 : n >= 0.1 ? 4 : 6);

export function TradeForm({
  pair = PAIR,
  maxLeverage = 10,
  oraclePrice,
  available,
  maintenanceBps,
  initialBps,
  bookPriced = false,
  disabled,
  busy,
  onTrade,
}: {
  pair?: string;
  /** Market-level sandbox cap (e.g. 2 for a pre-market listing). */
  maxLeverage?: number;
  oraclePrice: number;
  available: number;
  maintenanceBps: number;
  initialBps: number;
  /** No Pyth feed: the last trade is the mark and only limits are allowed. */
  bookPriced?: boolean;
  disabled: boolean;
  busy: boolean;
  onTrade: (
    side: "long" | "short",
    margin: number,
    leverage: number,
    limitPrice?: number
  ) => void;
}) {
  const [side, setSide] = useState<"long" | "short">("long");
  const [type, setType] = useState<"market" | "limit">("market");
  const [margin, setMargin] = useState("50");
  const cap = Math.max(1, Math.min(10, Math.floor(maxLeverage)));
  const [leverage, setLeverage] = useState(5);
  const [limit, setLimit] = useState("");

  // A market can lower its on-chain cap under a live session; clamp at render
  // time instead of syncing state in an effect.
  const lev = Math.min(leverage, cap);

  // Book-priced markets have no mark until the first cross sets it. Traders
  // never choose that price: the creator sets the launch price on the maker
  // desk when seeding quotes, and this ticket stays disabled until a trade
  // exists (`oraclePrice` carries the last traded price once it does).
  const mark = oraclePrice;
  const launched = !bookPriced || mark > 0;
  const effectiveType = bookPriced ? "limit" : type;
  const marginNum = Number(margin) || 0;
  const limitNum = Number(limit) || 0;
  const effectiveLimit = limitNum > 0 ? limitNum : mark;
  const entry = effectiveType === "limit" ? effectiveLimit : mark;
  const notional = marginNum * lev;
  // Match lib/perp.ts sizing (worst-case price, 2% headroom) so the ticket
  // shows the quantity that will actually be sent.
  const sizingBase =
    effectiveType === "limit" ? Math.max(effectiveLimit, mark) : mark;
  const size = sizingBase > 0 ? (notional * 0.98) / sizingBase : 0;
  const minMargin = (notional * initialBps) / 10_000;

  const liq = useMemo(() => {
    if (!entry || size <= 0) return 0;
    const m = maintenanceBps / 10_000;
    if (side === "long") {
      // collateral + (p - entry) * q = m * p * q
      return (size * entry - marginNum) / (size * (1 - m));
    }
    // collateral + (entry - p) * q = m * p * q
    return (marginNum + size * entry) / (size * (1 + m));
  }, [entry, size, marginNum, side, maintenanceBps]);

  const valid =
    !disabled &&
    marginNum > 0 &&
    size > 0 &&
    // Pre-first-trade book markets have no mark, but a trader can still
    // cross the creator's seeded quotes: their own limit is the reference.
    (mark > 0 || (bookPriced && effectiveLimit > 0)) &&
    marginNum >= minMargin &&
    marginNum <= available + 1e-9 &&
    (effectiveType === "market" || effectiveLimit > 0);

  const pumpLimit = (bps: number) => {
    const base = mark || limitNum;
    if (!base) return;
    setLimit((base * (1 + bps / 10_000)).toFixed(2));
  };

  return (
    <div className="flex flex-col gap-3.5">
      <div className="grid grid-cols-2 gap-2 rounded-xl bg-white/[0.04] p-1">
        <button
          onClick={() => setSide("long")}
          className={`flex items-center justify-center gap-1.5 rounded-lg py-2.5 text-[12.5px] font-semibold transition ${
            side === "long"
              ? "bg-[#22f26c]/15 text-[#5ef2a2] ring-1 ring-[#22f26c]/35"
              : "text-white/40 hover:text-white/70"
          }`}
        >
          <TrendingUp size={14} strokeWidth={2.4} />
          Long
        </button>
        <button
          onClick={() => setSide("short")}
          className={`flex items-center justify-center gap-1.5 rounded-lg py-2.5 text-[12.5px] font-semibold transition ${
            side === "short"
              ? "bg-[#ff5f7d]/15 text-[#ff8fa3] ring-1 ring-[#ff5f7d]/35"
              : "text-white/40 hover:text-white/70"
          }`}
        >
          <TrendingDown size={14} strokeWidth={2.4} />
          Short
        </button>
      </div>

      {bookPriced && (
        <div className="rounded-xl border border-[#ffb347]/20 bg-[#ffb347]/[0.04] px-3 py-2.5">
          <div className="flex items-center justify-between gap-2 text-[10px] uppercase tracking-[0.1em]">
            <span className="text-[#ffc77a]">book-priced · limit only</span>
            <span className="text-white/30">
              {oraclePrice > 0 ? "last trade is the mark" : "no trade yet"}
            </span>
          </div>
          {oraclePrice <= 0 && (
            <p className="mt-2 rounded-lg border border-white/[0.07] bg-black/25 px-2.5 py-2 text-[10.5px] leading-relaxed text-white/45">
              No trades yet. The creator seeds both sides on the{" "}
              <a href="/liquidity" className="text-[#ffc77a] hover:underline">
                Maker Desk
              </a>
              ; cross those quotes with your limit price below and this fill
              sets the first mark.
            </p>
          )}
          <p className="mt-1.5 text-[10.5px] leading-relaxed text-white/35">
            No oracle: prices come from filled limit orders. Your limit either
            rests or crosses the book; the first cross becomes the official
            mark for margin, PnL and liquidations.
          </p>
        </div>
      )}

      <div className="flex items-center gap-1 text-[11px]">
        {!bookPriced &&
          (["market", "limit"] as const).map((t) => (
            <button
              key={t}
              onClick={() => {
                setType(t);
                if (t === "limit" && !limit && mark > 0) {
                  setLimit(mark.toFixed(2));
                }
              }}
              className={`rounded-md px-2 py-1 capitalize transition-colors ${
                type === t
                  ? "bg-white/[0.07] text-white/85"
                  : "text-white/35 hover:text-white/60"
              }`}
            >
              {t}
            </button>
          ))}
        <span className="ml-auto text-[10px] text-white/25">
          {effectiveType === "market" ? "crosses the book now" : "rests in the slab"}
        </span>
      </div>

      {effectiveType === "limit" && (
        <div>
          <div className="mb-1.5 flex items-center justify-between text-[11px] text-white/40">
            <span>Limit price</span>
            <div className="flex items-center gap-1">
              {[
                ["-25", -25],
                ["-5", -5],
                ["+5", 5],
                ["+25", 25],
              ].map(([label, bps]) => (
                <button
                  key={label}
                  onClick={() => pumpLimit(bps as number)}
                  className="rounded border border-white/[0.08] px-1 py-0.5 text-[9.5px] text-white/45 hover:border-white/20 hover:text-white/75"
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div className="flex items-center gap-2 rounded-xl border border-white/[0.09] bg-black/35 px-3">
            <span className="text-[11px] text-white/30">$</span>
            <input
              value={limit}
              onChange={(e) => setLimit(e.target.value.replace(/[^0-9.]/g, ""))}
              inputMode="decimal"
              className="pp-mono h-10 w-full bg-transparent text-[15px] outline-none placeholder:text-white/20"
              placeholder={mark ? fmt(mark, px(mark)) : "0.00"}
            />
            <span className="text-[10px] text-white/30">USDC</span>
          </div>
        </div>
      )}

      <div>
        <div className="mb-1.5 flex items-center justify-between text-[11px] text-white/40">
          <span>Margin</span>
          <span>
            available{" "}
            <span className="pp-mono text-white/70">{fmt(available)}</span> USDC
          </span>
        </div>
        <div className="flex items-center gap-2 rounded-xl border border-white/[0.09] bg-black/35 px-3">
          <input
            value={margin}
            onChange={(e) => setMargin(e.target.value.replace(/[^0-9.]/g, ""))}
            inputMode="decimal"
            className="pp-mono h-11 w-full bg-transparent text-lg outline-none placeholder:text-white/20"
            placeholder="0.00"
          />
          <span className="text-[11px] text-white/35">USDC</span>
          <button
            onClick={() => setMargin(String(Math.floor(available * 100) / 100))}
            className="rounded-md bg-white/[0.06] px-2 py-1 text-[11px] font-medium text-white/70 hover:bg-white/[0.1]"
          >
            MAX
          </button>
        </div>
      </div>

      <div>
        <div className="mb-1.5 flex items-center justify-between text-[11px] text-white/40">
          <span>
            Leverage
            {cap < 10 && (
              <span className="ml-1.5 rounded bg-[#ffb347]/10 px-1.5 py-0.5 text-[9px] uppercase tracking-[0.08em] text-[#ffb347]">
                sandbox {cap}x cap
              </span>
            )}
          </span>
          <span className="pp-mono text-white/85">{lev}x</span>
        </div>
        <input
          type="range"
          min={1}
          max={cap}
          step={1}
          value={lev}
          onChange={(e) => setLeverage(Number(e.target.value))}
          className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-white/10 accent-[#22f26c]"
        />
        <div className="mt-1 flex justify-between text-[10px] text-white/25">
          {[1, 2, 5, 10]
            .filter((l) => l <= cap)
            .map((l) => (
            <button
              key={l}
              onClick={() => setLeverage(l)}
              className="hover:text-white/60"
            >
              {l}x
            </button>
          ))}
        </div>
      </div>

      <dl className="space-y-2 rounded-xl border border-white/[0.06] bg-white/[0.02] p-3 text-[11.5px]">
        <Row
          label={effectiveType === "limit" ? "Limit price" : "Entry (mark)"}
          value={`$${fmt(entry, px(entry))}`}
        />
        <Row
          label="Position size"
          value={`${fmt(size, 4)} ${pair.split("-")[0]}`}
          accent={side === "long" ? "emerald" : "rose"}
        />
        <Row label="Notional" value={`$${fmt(notional)}`} />
        <Row
          label="Est. liquidation"
          value={liq > 0 ? `$${fmt(liq, px(liq))}` : "—"}
          accent="rose"
        />
        <Row
          label="Maintenance"
          value={`${(maintenanceBps / 100).toFixed(2)}% · ${lev}x`}
        />
      </dl>

      {!disabled && marginNum > available && (
        <p className="text-[11px] text-[#ff8fa3]">
          Margin exceeds available collateral. Deposit more USDC first.
        </p>
      )}
      {marginNum > 0 && marginNum < minMargin && (
        <p className="text-[11px] text-amber-300/90">
          Below the initial margin for {lev}x — raise margin or lower
          leverage.
        </p>
      )}

      <button
        disabled={!valid || busy}
        onClick={() =>
          onTrade(
            side,
            marginNum,
            lev,
            effectiveType === "limit" ? effectiveLimit : undefined
          )
        }
        className={`h-12 rounded-xl text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-40 ${
          side === "long"
            ? "bg-[#22f26c] text-black hover:bg-[#4dff8f]"
            : "bg-[#ff5f7d] text-[#1a0509] hover:bg-[#ff7f97]"
        }`}
      >
        {busy
          ? "Submitting…"
          : disabled
          ? "Connect wallet to trade"
          : !launched && limitNum <= 0
          ? "Enter a limit price to cross"
          : `${side === "long" ? "Long" : "Short"} ${pair} ${
              effectiveType === "limit" ? "· limit" : ""
            }`}
      </button>
    </div>
  );
}

function Row({
  label,
  value,
  accent,
}: {
  label: string;
  value: string;
  accent?: "emerald" | "rose";
}) {
  return (
    <div className="flex items-center justify-between">
      <dt className="text-white/35">{label}</dt>
      <dd
        className={`pp-mono font-medium ${
          accent === "emerald"
            ? "text-[#5ef2a2]"
            : accent === "rose"
            ? "text-[#ff8fa3]"
            : "text-white/85"
        }`}
      >
        {value}
      </dd>
    </div>
  );
}
