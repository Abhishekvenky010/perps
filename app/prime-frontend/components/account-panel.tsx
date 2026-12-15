"use client";

import { useState } from "react";

const fmt = (n: number, d = 2) =>
  n.toLocaleString(undefined, {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  });

const px = (n: number) => (n >= 1000 ? 1 : n >= 100 ? 2 : n >= 1 ? 3 : n >= 0.1 ? 4 : 6);

export type Snapshot = {
  market: {
    oraclePrice: number;
    lastPrice: number;
    openInterest: number;
    initialMarginBps: number;
    maintenanceBps: number;
    sequence: number;
  };
  userAccount: { total: number; available: number; locked: number } | null;
  position: {
    quantity: number;
    collateral: number;
    entryPrice: number;
  } | null;
  openOrders: {
    index: number;
    side: "bid" | "ask";
    position: "long" | "short";
    quantity: number;
    limitPrice: number;
    lockedMargin: number;
    clientOrderId: number;
    status: number;
  }[];
  vaultBalance: number;
  walletBalance: number;
};

export function AccountPanel({
  snapshot,
  pair = "SOL-PERP",
  oraclePrice,
  maintenanceBps,
  connected,
  busy,
  paused = false,
  onClose,
  onDeposit,
  onWithdraw,
  onFaucet,
}: {
  snapshot: Snapshot | null;
  pair?: string;
  oraclePrice: number;
  maintenanceBps: number;
  connected: boolean;
  busy: boolean;
  /** The market's price feed is stale, so the program will reject a close. */
  paused?: boolean;
  onClose: () => void;
  onDeposit: (amount: number) => void;
  onWithdraw: (amount: number) => void;
  onFaucet: () => void;
}) {
  const [amount, setAmount] = useState("100");
  const ua = snapshot?.userAccount;
  const pos = snapshot?.position;

  const mark = oraclePrice || snapshot?.market.oraclePrice || 0;
  const qty = pos?.quantity ?? 0;
  const entry = pos?.entryPrice ?? 0;
  const margin = pos?.collateral ?? 0;
  const pnl = qty !== 0 ? (mark - entry) * qty : 0;
  const equity = margin + pnl;
  const notional = Math.abs(qty) * mark;
  const roe = margin > 0 ? (pnl / margin) * 100 : 0;
  const m = maintenanceBps / 10_000;
  const liq =
    qty > 0
      ? (qty * entry - margin) / (qty * (1 - m))
      : qty < 0
      ? (margin + Math.abs(qty) * entry) / (Math.abs(qty) * (1 + m))
      : 0;
  const health = notional > 0 ? (equity / (notional * m)) * 100 : 0;

  return (
    <div className="flex flex-col gap-4">
      <section className="rounded-2xl border border-white/[0.07] bg-[#0e1015] p-4">
        <header className="mb-3 flex items-center justify-between">
          <h2 className="text-[13px] font-semibold text-white/90">Collateral</h2>
          <span className="text-[11px] text-white/35">
            vault ${fmt(snapshot?.vaultBalance ?? 0, 0)}
          </span>
        </header>

        <div className="grid grid-cols-3 gap-2 text-center">
          <Stat label="Total" value={ua?.total} />
          <Stat label="Available" value={ua?.available} accent />
          <Stat label="Locked" value={ua?.locked} />
        </div>

        <div className="mt-4 flex items-center gap-2">
          <div className="flex flex-1 items-center rounded-lg border border-white/[0.09] bg-black/40 px-2.5">
            <input
              value={amount}
              onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))}
              inputMode="decimal"
              className="pp-mono h-9 w-full bg-transparent text-sm outline-none"
              placeholder="0.00"
            />
            <span className="text-[10px] text-white/35">USDC</span>
          </div>
          <button
            disabled={!connected || busy}
            onClick={() => onDeposit(Number(amount) || 0)}
            className="h-9 rounded-lg bg-white/[0.08] px-3 text-xs font-semibold text-white/90 hover:bg-white/[0.13] disabled:opacity-40"
          >
            Deposit
          </button>
          <button
            disabled={!connected || busy}
            onClick={() => onWithdraw(Number(amount) || 0)}
            className="h-9 rounded-lg bg-white/[0.04] px-3 text-xs font-semibold text-white/70 hover:bg-white/[0.08] disabled:opacity-40"
          >
            Withdraw
          </button>
        </div>
        <div className="mt-1.5 flex items-center justify-between text-[10px] text-white/35">
          <span>Wallet balance</span>
          <span className="pp-mono text-white/55">
            ${fmt(snapshot?.walletBalance ?? 0)} USDC
          </span>
        </div>
        <button
          disabled={!connected || busy}
          onClick={onFaucet}
          className="mt-2 w-full rounded-lg border border-dashed border-[#22f26c]/25 py-2 text-[11px] font-medium text-[#5ef2a2]/80 hover:bg-[#22f26c]/5 disabled:opacity-40"
        >
          Devnet faucet · 10,000 USDC + 1 SOL
        </button>
      </section>

      <section className="rounded-2xl border border-white/[0.07] bg-[#0e1015] p-4">
        <header className="mb-3 flex items-center justify-between">
          <h2 className="text-[13px] font-semibold text-white/90">Position</h2>
          {qty !== 0 && (
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                qty > 0
                  ? "bg-[#22f26c]/10 text-[#5ef2a2]"
                  : "bg-[#ff5f7d]/10 text-[#ff8fa3]"
              }`}
            >
              {qty > 0 ? "LONG" : "SHORT"}
            </span>
          )}
        </header>

        {qty === 0 ? (
          <p className="py-6 text-center text-xs text-white/35">
            No open position. Place an order to open one.
          </p>
        ) : (
          <>
            <div className="mb-3 flex items-baseline justify-between">
              <div className="pp-mono text-2xl font-semibold">
                {fmt(Math.abs(qty), 4)}{" "}
                <span className="text-sm font-normal text-white/35">
                  {pair.split("-")[0]}
                </span>
              </div>
              <div
                className={`pp-mono text-right text-sm font-semibold ${
                  pnl >= 0 ? "text-[#22f26c]" : "text-[#ff5f7d]"
                }`}
              >
                {pnl >= 0 ? "+" : ""}${fmt(pnl)}
                <div className="text-[10px] font-normal opacity-70">
                  {roe >= 0 ? "+" : ""}
                  {fmt(roe)}% ROE
                </div>
              </div>
            </div>

            <dl className="space-y-1.5 text-xs">
              <Row label="Entry" value={`$${fmt(entry, px(entry))}`} />
              <Row label="Mark" value={`$${fmt(mark, px(mark))}`} />
              <Row label="Margin" value={`$${fmt(margin)}`} />
              <Row label="Notional" value={`$${fmt(notional)}`} />
              <Row
                label="Liquidation"
                value={`$${fmt(liq, px(liq))}`}
                tone="rose"
              />
            </dl>

            <div className="mt-3">
              <div className="mb-1 flex justify-between text-[10px] text-white/35">
                <span>Health</span>
                <span className="pp-mono">{Math.max(0, health).toFixed(0)}%</span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-white/[0.04]">
                <div
                  className={`h-full rounded-full ${
                    health > 150
                      ? "bg-[#22f26c]"
                      : health > 110
                      ? "bg-amber-400"
                      : "bg-[#ff5f7d]"
                  }`}
                  style={{ width: `${Math.min(100, Math.max(2, health / 2))}%` }}
                />
              </div>
            </div>

            <button
              disabled={busy || paused}
              onClick={onClose}
              title={paused ? "Price feed is stale; the program rejects closes" : undefined}
              className="mt-4 h-10 w-full rounded-lg border border-white/[0.09] bg-white/[0.04] text-xs font-semibold text-white/85 hover:border-rose-500/40 hover:bg-[#ff5f7d]/10 hover:text-rose-200 disabled:opacity-40"
            >
              {paused ? "Close paused — stale feed" : "Close position at market"}
            </button>
          </>
        )}
      </section>
    </div>
  );
}

function Stat({
  label,
  value,
  accent,
}: {
  label: string;
  value?: number;
  accent?: boolean;
}) {
  return (
    <div className="rounded-lg bg-white/[0.03] py-2">
      <div className="text-[10px] uppercase tracking-wide text-white/35">
        {label}
      </div>
      <div
        className={`pp-mono mt-0.5 text-sm font-semibold ${
          accent ? "text-[#5ef2a2]" : "text-white/85"
        }`}
      >
        ${fmt(value ?? 0)}
      </div>
    </div>
  );
}

function Row({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone?: "rose" | "emerald";
}) {
  return (
    <div className="flex items-center justify-between">
      <dt className="text-white/35">{label}</dt>
      <dd
        className={`pp-mono font-medium ${
          tone === "rose"
            ? "text-[#ff8fa3]"
            : tone === "emerald"
            ? "text-[#5ef2a2]"
            : "text-white/85"
        }`}
      >
        {value}
      </dd>
    </div>
  );
}
