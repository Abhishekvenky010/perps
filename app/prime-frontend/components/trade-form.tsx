"use client";

import { useMemo, useState } from "react";

const fmt = (n: number, d = 2) =>
  n.toLocaleString("en-US", {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  });

export function TradeForm({
  oraclePrice,
  available,
  maintenanceBps,
  initialBps,
  disabled,
  busy,
  onTrade,
}: {
  oraclePrice: number;
  available: number;
  maintenanceBps: number;
  initialBps: number;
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
  const [leverage, setLeverage] = useState(5);
  const [limit, setLimit] = useState("");

  const marginNum = Number(margin) || 0;
  const limitNum = Number(limit) || 0;
  const entry =
    type === "limit" && limitNum > 0 ? limitNum : oraclePrice;
  const notional = marginNum * leverage;
  const size = entry > 0 ? notional / entry : 0;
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
    marginNum >= minMargin &&
    marginNum <= available + 1e-9 &&
    (type === "market" || limitNum > 0);

  const pumpLimit = (bps: number) => {
    const base = oraclePrice;
    if (!base) return;
    setLimit((base * (1 + bps / 10_000)).toFixed(2));
  };

  return (
    <div className="flex flex-col gap-3.5">
      <div className="grid grid-cols-2 gap-2 rounded-xl bg-white/[0.04] p-1">
        <button
          onClick={() => setSide("long")}
          className={`rounded-lg py-2.5 text-[12.5px] font-semibold transition ${
            side === "long"
              ? "bg-[#22f26c]/15 text-[#5ef2a2] ring-1 ring-[#22f26c]/35"
              : "text-white/40 hover:text-white/70"
          }`}
        >
          Long
        </button>
        <button
          onClick={() => setSide("short")}
          className={`rounded-lg py-2.5 text-[12.5px] font-semibold transition ${
            side === "short"
              ? "bg-[#ff5f7d]/15 text-[#ff8fa3] ring-1 ring-[#ff5f7d]/35"
              : "text-white/40 hover:text-white/70"
          }`}
        >
          Short
        </button>
      </div>

      <div className="flex items-center gap-1 text-[11px]">
        {(["market", "limit"] as const).map((t) => (
          <button
            key={t}
            onClick={() => {
              setType(t);
              if (t === "limit" && !limit && oraclePrice > 0) {
                setLimit(oraclePrice.toFixed(2));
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
          {type === "market" ? "crosses the book now" : "rests in the slab"}
        </span>
      </div>

      {type === "limit" && (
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
              placeholder={oraclePrice ? fmt(oraclePrice) : "0.00"}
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
          <span>Leverage</span>
          <span className="pp-mono text-white/85">{leverage}x</span>
        </div>
        <input
          type="range"
          min={1}
          max={10}
          step={1}
          value={leverage}
          onChange={(e) => setLeverage(Number(e.target.value))}
          className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-white/10 accent-[#22f26c]"
        />
        <div className="mt-1 flex justify-between text-[10px] text-white/25">
          {[1, 2, 5, 10].map((l) => (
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
          label={type === "limit" ? "Limit price" : "Entry (Pyth mark)"}
          value={`$${fmt(entry)}`}
        />
        <Row
          label="Position size"
          value={`${fmt(size, 4)} SOL`}
          accent={side === "long" ? "emerald" : "rose"}
        />
        <Row label="Notional" value={`$${fmt(notional)}`} />
        <Row
          label="Est. liquidation"
          value={liq > 0 ? `$${fmt(liq)}` : "—"}
          accent="rose"
        />
        <Row
          label="Maintenance"
          value={`${(maintenanceBps / 100).toFixed(2)}% · ${leverage}x`}
        />
      </dl>

      {!disabled && marginNum > available && (
        <p className="text-[11px] text-[#ff8fa3]">
          Margin exceeds available collateral. Deposit more USDC first.
        </p>
      )}
      {marginNum > 0 && marginNum < minMargin && (
        <p className="text-[11px] text-amber-300/90">
          Below the initial margin for {leverage}x — raise margin or lower
          leverage.
        </p>
      )}

      <button
        disabled={!valid || busy}
        onClick={() =>
          onTrade(
            side,
            marginNum,
            leverage,
            type === "limit" ? limitNum : undefined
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
          : `${side === "long" ? "Long" : "Short"} SOL-PERP ${
              type === "limit" ? "· limit" : ""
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
