"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { fetchControl, stressAt, type ControlSnapshot } from "@/lib/control";

const usd = (n: number, d = 0) =>
  n.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  });

export function ControlTeaser() {
  const [snap, setSnap] = useState<ControlSnapshot | null>(null);

  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const next = await fetchControl();
        if (alive) setSnap(next);
      } catch (e) {
        console.error("control teaser", e);
      }
    };
    tick();
    const id = setInterval(tick, 20_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  const at = snap ? stressAt(snap, snap.oracle.price * 0.9) : null;
  const share =
    at && snap && snap.positions.length > 0
      ? Math.round((at.liquidatable / snap.positions.length) * 100)
      : 0;

  return (
    <section id="control" className="pp-wrap py-20">
      <div className="grid items-center gap-10 lg:grid-cols-[1.02fr_0.98fr]">
        <div>
          <p className="pp-eyebrow">Control room</p>
          <h2 className="pp-headline mt-4">
            Run the exchange.
            <br />
            Don&apos;t just use it.
          </h2>
          <p className="pp-lead mt-4">
            Most perp demos show you a chart and hide the risk engine. Here it
            is: move the mark across the live book, check every oracle
            assertion, and send the matching or settlement instruction from
            your own wallet.
          </p>

          <ul className="mt-7 space-y-3.5">
            {[
              [
                "stress lab",
                "Drag the Pyth mark across every open position and watch liquidations and bad debt appear.",
              ],
              [
                "oracle attestation",
                "Owner, feed id, 60s freshness and the 100 bps confidence band — the program's checks, live.",
              ],
              [
                "crank console",
                "Match the next queued request and settle events yourself. No operator key exists.",
              ],
            ].map(([tag, body]) => (
              <li key={tag} className="flex gap-3">
                <span className="mt-0.5 h-fit rounded border border-white/10 bg-white/[0.03] px-1.5 py-0.5 text-[9px] uppercase tracking-[0.1em] text-white/40">
                  {tag}
                </span>
                <span className="max-w-[46ch] text-[12.5px] leading-relaxed text-white/45">
                  {body}
                </span>
              </li>
            ))}
          </ul>

          <div className="mt-8 flex flex-wrap gap-3">
            <Link href="/control" className="pp-btn pp-btn-primary pp-btn-sm">
              Open the control room
            </Link>
            <Link href="/app" className="pp-btn pp-btn-sm">
              Trade instead
            </Link>
          </div>
        </div>

        <div className="pp-card relative overflow-hidden p-0">
          <div className="flex items-center justify-between border-b border-white/[0.06] px-5 py-3.5">
            <div>
              <div className="text-[10px] uppercase tracking-[0.12em] text-white/35">
                Live scenario
              </div>
              <div className="mt-0.5 text-[12px] font-medium text-white/80">
                If SOL drops 10%
              </div>
            </div>
            <span className="flex items-center gap-1.5 rounded-full border border-white/10 px-2 py-1 text-[9px] text-white/40">
              <span className="live-dot h-1 w-1 rounded-full bg-[#22f26c]" />
              devnet positions
            </span>
          </div>

          {!snap || !at ? (
            <div className="space-y-3 px-5 py-8">
              <div className="h-3 w-2/3 animate-pulse rounded bg-white/[0.06]" />
              <div className="h-9 w-1/2 animate-pulse rounded bg-white/[0.05]" />
              <div className="h-16 animate-pulse rounded-lg bg-white/[0.03]" />
            </div>
          ) : (
            <>
              <div className="px-5 pb-5 pt-5">
                <div className="flex items-baseline gap-2">
                  <span className="pp-mono text-[38px] leading-none tracking-tight">
                    {at.liquidatable}
                  </span>
                  <span className="text-[12px] text-white/40">
                    of {snap.positions.length} positions liquidatable
                  </span>
                </div>
                <div className="mt-3 flex items-center gap-2">
                  <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/[0.06]">
                    <div
                      className="h-full rounded-full bg-[#ff5f7d]"
                      style={{ width: `${Math.max(share, 2)}%` }}
                    />
                  </div>
                  <span className="pp-mono text-[10px] text-white/35">
                    {share}%
                  </span>
                </div>

                <dl className="mt-5 grid grid-cols-3 gap-3 border-t border-white/[0.06] pt-4">
                  <div>
                    <dt className="text-[9px] uppercase tracking-[0.1em] text-white/25">
                      Notional
                    </dt>
                    <dd className="pp-mono mt-1 text-[12.5px] text-white/75">
                      {usd(at.liquidatedNotional, 0)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[9px] uppercase tracking-[0.1em] text-white/25">
                      Bad debt
                    </dt>
                    <dd className="pp-mono mt-1 text-[12.5px] text-amber-300/80">
                      {usd(at.badDebt, 0)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[9px] uppercase tracking-[0.1em] text-white/25">
                      Insurance
                    </dt>
                    <dd className="pp-mono mt-1 text-[12.5px] text-white/75">
                      {usd(snap.balances.insurance, 0)}
                    </dd>
                  </div>
                </dl>

                <div className="mt-5 flex items-center justify-between rounded-lg border border-white/[0.06] bg-white/[0.02] px-3 py-2">
                  <span className="text-[10px] text-white/35">
                    Crank queue
                  </span>
                  <span className="pp-mono text-[10.5px] text-white/65">
                    {snap.queues.requests} requests · {snap.queues.events} events
                  </span>
                </div>
              </div>
              <div className="flex items-center justify-between border-t border-white/[0.06] px-5 py-2.5 text-[9.5px] text-white/25">
                <span>
                  mark {usd(snap.oracle.price, 2)} →{" "}
                  {usd(snap.oracle.price * 0.9, 2)}
                </span>
                <span>same math as risk.rs</span>
              </div>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
