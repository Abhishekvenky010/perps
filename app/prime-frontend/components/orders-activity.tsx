"use client";

import { useState } from "react";
import type { Activity, OpenOrder } from "@/lib/perp";

const fmt = (n: number, d = 2) =>
  n.toLocaleString("en-US", {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  });

function ago(ts: number | null) {
  if (!ts) return "—";
  const s = Math.max(0, Math.floor(Date.now() / 1000) - ts);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  return `${Math.floor(s / 3600)}h`;
}

const tone = (label: string | null) => {
  if (!label) return "text-white/40 border-white/10";
  if (label === "place order" || label === "deposit" || label === "withdraw")
    return "text-[#5ef2a2] border-[#22f26c]/20";
  if (label === "liquidate" || label === "close position")
    return "text-[#ff8fa3] border-[#ff5f7d]/20";
  return "text-white/60 border-white/10";
};

export function OrdersActivity({
  orders,
  activity,
  pair = "SOL-PERP",
  busy,
  onCancel,
  className = "",
}: {
  orders: OpenOrder[];
  activity: Activity[];
  pair?: string;
  busy: boolean;
  onCancel: (clientOrderId: number) => void;
  className?: string;
}) {
  const [tab, setTab] = useState<"orders" | "activity">("activity");

  return (
    <section
      className={`flex flex-col overflow-hidden rounded-2xl border border-white/[0.07] bg-[#0e1015] ${className}`}
    >
      <header className="flex items-center justify-between border-b border-white/[0.06] pr-3">
        <div className="flex">
          <button
            onClick={() => setTab("activity")}
            className={`relative px-4 py-3 text-[12px] font-medium transition-colors ${
              tab === "activity" ? "text-white" : "text-white/40 hover:text-white/70"
            }`}
          >
            On-chain activity
            {tab === "activity" && (
              <span className="absolute inset-x-3 bottom-0 h-px bg-[#22f26c]" />
            )}
          </button>
          <button
            onClick={() => setTab("orders")}
            className={`relative px-4 py-3 text-[12px] font-medium transition-colors ${
              tab === "orders" ? "text-white" : "text-white/40 hover:text-white/70"
            }`}
          >
            Open orders
            <span className="pp-mono ml-1.5 text-[10px] text-white/35">
              {orders.length}
            </span>
            {tab === "orders" && (
              <span className="absolute inset-x-3 bottom-0 h-px bg-[#22f26c]" />
            )}
          </button>
        </div>
        <span className="hidden text-[10px] text-white/25 sm:block">
          {tab === "activity" ? "program instructions" : "resting on the book"}
        </span>
      </header>

      {tab === "orders" ? (
        orders.length === 0 ? (
          <div className="flex flex-1 items-center justify-center px-5 py-14 text-center text-[12px] text-white/30">
            No resting orders.
          </div>
        ) : (
          <ul className="divide-y divide-white/[0.05]">
            {orders.map((o) => (
              <li
                key={o.index}
                className="grid grid-cols-[auto_1fr_1fr_1fr_auto] items-center gap-3 px-4 py-2.5 text-[11.5px]"
              >
                <span
                  className={`rounded px-1.5 py-0.5 text-[9.5px] font-semibold uppercase tracking-wide ${
                    o.side === "bid"
                      ? "bg-[#22f26c]/10 text-[#5ef2a2]"
                      : "bg-[#ff5f7d]/10 text-[#ff8fa3]"
                  }`}
                >
                  {o.side === "bid" ? "buy" : "sell"}
                </span>
                <span className="pp-mono text-white/80">
                  ${fmt(o.limitPrice, o.limitPrice >= 1 ? 3 : 6)}
                </span>
                <span className="pp-mono text-right text-white/55">
                  {fmt(o.quantity, 3)} {pair.split("-")[0]}
                </span>
                <span className="pp-mono text-right text-white/35">
                  ${fmt(o.lockedMargin)} margin
                </span>
                <button
                  disabled={busy}
                  onClick={() => onCancel(o.clientOrderId)}
                  className="rounded-md border border-white/10 px-2 py-1 text-[10px] text-white/50 transition-colors hover:border-[#ff5f7d]/40 hover:text-[#ff8fa3] disabled:opacity-40"
                >
                  cancel
                </button>
              </li>
            ))}
          </ul>
        )
      ) : activity.length === 0 ? (
        <div className="flex flex-1 items-center justify-center px-5 py-14 text-center text-[12px] text-white/30">
          Waiting for the next program transaction…
        </div>
      ) : (
        <ul className="divide-y divide-white/[0.05]">
          {activity.map((a) => (
            <li key={a.signature} className="flex items-center gap-3 px-4 py-2">
              <span
                className={`w-[112px] shrink-0 rounded border px-1.5 py-0.5 text-center text-[9.5px] font-medium uppercase tracking-[0.05em] ${tone(
                  a.instruction
                )}`}
              >
                {a.instruction ?? "instruction"}
              </span>
              {a.fills.length > 0 ? (
                <span className="pp-mono min-w-0 flex-1 truncate text-[11px] text-white/55">
                  {a.fills
                    .slice(0, 2)
                    .map((f) => `$${fmt(f.price)} × ${fmt(f.quantity, 2)}`)
                    .join("  ·  ")}
                  {a.fills.length > 2 && (
                    <span className="text-white/25"> +{a.fills.length - 2}</span>
                  )}
                </span>
              ) : (
                <span className="pp-mono min-w-0 flex-1 truncate text-[11px] text-white/30">
                  {a.signature}
                </span>
              )}
              <span className="pp-mono w-8 shrink-0 text-right text-[10.5px] text-white/30">
                {ago(a.blockTime)}
              </span>
              <a
                href={`https://explorer.solana.com/tx/${a.signature}?cluster=devnet`}
                target="_blank"
                rel="noreferrer"
                className="shrink-0 text-[11px] text-white/25 transition-colors hover:text-[#22f26c]"
                aria-label="open on explorer"
              >
                ↗
              </a>
            </li>
          ))}
        </ul>
      )}

      <div className="mt-auto flex items-center gap-2 border-t border-white/[0.06] px-4 py-2 text-[10px] text-white/25">
        <span className="live-dot h-1 w-1 rounded-full bg-[#22f26c]" />
        read from the program&apos;s own accounts and transaction logs
      </div>
    </section>
  );
}
