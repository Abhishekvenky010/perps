"use client";

import type { Book, BookLevel } from "@/lib/perp";

const fmt = (n: number, d = 2) =>
  n.toLocaleString("en-US", {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  });

const px = (n: number) => (n >= 1000 ? 1 : n >= 100 ? 2 : n >= 1 ? 3 : n >= 0.1 ? 4 : 6);

const LEVELS = 7;

function Level({
  level,
  cumulative,
  max,
  side,
}: {
  level: BookLevel;
  cumulative: number;
  max: number;
  side: "bid" | "ask";
}) {
  const width = Math.min(100, Math.max(2, (cumulative / max) * 100));
  return (
    <div className="relative grid grid-cols-[1.1fr_1fr_1fr] items-center px-3 py-[3.5px] text-[11.5px]">
      <span
        aria-hidden
        className="absolute inset-y-[1px] right-0 rounded-l-[3px]"
        style={{
          width: `${width}%`,
          background:
            side === "ask" ? "rgba(255,95,125,0.075)" : "rgba(34,242,108,0.075)",
        }}
      />
      <span
        className={`pp-mono relative ${
          side === "ask" ? "text-[#ff8fa3]" : "text-[#5ef2a2]"
        }`}
      >
        {fmt(level.price, px(level.price))}
      </span>
      <span className="pp-mono relative text-right text-white/70">
        {fmt(level.quantity, 3)}
      </span>
      <span className="pp-mono relative text-right text-white/30">
        {fmt(cumulative, 2)}
      </span>
    </div>
  );
}

export function OrderBook({
  book,
  mark,
  className = "",
}: {
  book: Book;
  mark: number;
  className?: string;
}) {
  const asks = book.asks.slice(0, LEVELS);
  const bids = book.bids.slice(0, LEVELS);

  const askRows: { level: BookLevel; cumulative: number }[] = [];
  let askCum = 0;
  for (const level of asks) {
    askCum += level.quantity;
    askRows.push({ level, cumulative: askCum });
  }

  const bidRows: { level: BookLevel; cumulative: number }[] = [];
  let bidCum = 0;
  for (const level of bids) {
    bidCum += level.quantity;
    bidRows.push({ level, cumulative: bidCum });
  }

  const max = Math.max(1, askCum, bidCum);
  const bestBid = bids[0]?.price ?? 0;
  const bestAsk = asks[0]?.price ?? 0;
  const spread = bestAsk > 0 && bestBid > 0 ? bestAsk - bestBid : 0;
  const spreadBps =
    bestAsk > 0 && bestBid > 0 ? (spread / ((bestAsk + bestBid) / 2)) * 10_000 : 0;
  const empty = asks.length === 0 && bids.length === 0;

  return (
    <section
      className={`flex flex-col overflow-hidden rounded-2xl border border-white/[0.07] bg-[#0e1015] ${className}`}
    >
      <header className="flex items-center justify-between border-b border-white/[0.06] px-4 py-3">
        <div className="flex items-center gap-2">
          <h2 className="text-[12.5px] font-semibold text-white/90">Order book</h2>
          <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[9px] uppercase tracking-[0.08em] text-white/40">
            slab
          </span>
        </div>
        <span className="text-[10px] text-white/30">size · total</span>
      </header>

      <div className="grid grid-cols-[1.1fr_1fr_1fr] px-3 pb-1 pt-2.5 text-[9.5px] uppercase tracking-[0.08em] text-white/30">
        <span>Price</span>
        <span className="text-right">Size</span>
        <span className="text-right">Total</span>
      </div>

      {empty ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-1.5 px-5 py-16 text-center">
          <span className="live-dot h-1.5 w-1.5 rounded-full bg-[#22f26c]" />
          <p className="text-[12px] text-white/50">No resting orders</p>
          <p className="text-[10.5px] text-white/25">
            the demo maker requotes every few seconds
          </p>
        </div>
      ) : (
        <>
          <div className="flex flex-col py-0.5">
            {[...askRows].reverse().map(({ level, cumulative }) => (
              <Level
                key={`a-${level.price}`}
                level={level}
                cumulative={cumulative}
                max={max}
                side="ask"
              />
            ))}
          </div>

          <div className="flex items-center justify-between border-y border-white/[0.06] bg-white/[0.02] px-3 py-2">
            <div className="pp-mono text-[15px] font-medium text-white/95">
              ${fmt(mark, px(mark))}
            </div>
            <div className="text-right">
              <div className="text-[9px] uppercase tracking-[0.08em] text-white/30">
                spread
              </div>
              <div className="pp-mono text-[10.5px] text-white/55">
                ${fmt(spread, px(spread))} · {spreadBps.toFixed(1)} bps
              </div>
            </div>
          </div>

          <div className="flex flex-col py-0.5">
            {bidRows.map(({ level, cumulative }) => (
              <Level
                key={`b-${level.price}`}
                level={level}
                cumulative={cumulative}
                max={max}
                side="bid"
              />
            ))}
          </div>
        </>
      )}

      <div className="mt-auto flex items-center justify-between border-t border-white/[0.06] px-4 py-2 text-[10px] text-white/30">
        <span>
          {bids.length} bid · {asks.length} ask
        </span>
        <span className="pp-mono">live from program accounts</span>
      </div>
    </section>
  );
}
