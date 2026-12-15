"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useWallet } from "@solana/wallet-adapter-react";
import { WalletButton } from "./wallet-button";
import {
  cancelAllOrders,
  deposit,
  fetchOracle,
  fetchSnapshot,
  placeQuoteLadder,
  type MarketRef,
} from "@/lib/perp";
import {
  fetchMarkets,
  fmtPrice,
  toMarketRef,
  type MarketMeta,
} from "@/lib/markets";

const inputClass =
  "h-10 w-full rounded-lg border border-white/[0.09] bg-black/35 px-3 text-[13px] outline-none placeholder:text-white/20 focus:border-[#22f26c]/40";

const fmt = (n: number, d = 2) =>
  n.toLocaleString("en-US", {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  });

export default function LiquidityPanel() {
  const params = useSearchParams();
  const initial = params.get("market");
  const { publicKey, connected, signTransaction, signAllTransactions } =
    useWallet();

  const [markets, setMarkets] = useState<MarketMeta[]>([]);
  const [address, setAddress] = useState<string>(initial ?? "");
  const [oracle, setOracle] = useState<number>(0);
  const [reference, setReference] = useState<string>("1.00");
  const [snap, setSnap] = useState<any>(null);
  const [loading, setLoading] = useState(true);

  const [marginPerLevel, setMarginPerLevel] = useState("25");
  const [levels, setLevels] = useState(3);
  const [spreadBps, setSpreadBps] = useState("25");
  const [leverage, setLeverage] = useState("2");
  const [depositAmount, setDepositAmount] = useState("250");

  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastTx, setLastTx] = useState<string[]>([]);

  const market: MarketMeta | null = useMemo(
    () => markets.find((m) => m.address === address) ?? markets[0] ?? null,
    [markets, address]
  );
  const ref: MarketRef | null = useMemo(
    () => (market ? toMarketRef(market) : null),
    [market]
  );
  const cap = market ? market.maxLeverageBps / 10_000 : 1;

  const loadSeq = useRef(0);
  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    try {
      // Pin the selected listing so a duplicate pair is never collapsed away
      // from the desk the user is actually quoting.
      const list = await fetchMarkets(address || initial || undefined);
      if (loadSeq.current !== seq) return; // superseded by a newer load
      setMarkets(list);
      const target =
        list.find((m) => m.address === address) ??
        list.find((m) => m.address === initial) ??
        list[0];
      if (target && target.address !== address) setAddress(target.address);
      if (target) {
        const [mark, snapshot] = await Promise.all([
          fetchOracle(toMarketRef(target)).catch(() => null),
          publicKey
            ? fetchSnapshot(publicKey, toMarketRef(target))
            : fetchSnapshot(null, toMarketRef(target)),
        ]);
        if (loadSeq.current !== seq) return; // market changed mid-load
        setOracle(mark?.price ?? target.lastOraclePrice ?? target.lastPrice);
        setSnap(snapshot);
      }
      setError(null);
    } catch (e: any) {
      setError(e?.message ?? "Failed to load markets");
    } finally {
      setLoading(false);
    }
  }, [address, initial, publicKey]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    const id = setInterval(load, 15_000);
    return () => clearInterval(id);
  }, [load]);

  useEffect(() => {
    if (market) setLeverage(String(Math.min(Number(leverage), cap)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [market?.address, cap]);

  const wallet = publicKey
    ? { publicKey, signTransaction: signTransaction!, signAllTransactions: signAllTransactions! }
    : null;

  const margin = Number(marginPerLevel) || 0;
  const needed = margin * levels * 2;
  const available = snap?.userAccount?.available ?? 0;
  // Book-priced listings have no mark until the first cross. The creator sets
  // the launch price; the ladder is quoted around it.
  const refPrice = oracle > 0 ? oracle : Number(reference) || 0;

  const onFaucet = async () => {
    if (!publicKey) return;
    setError(null);
    setStatus("Requesting devnet USDC…");
    try {
      const res = await fetch("/api/faucet", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ wallet: publicKey.toBase58() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? "faucet failed");
      setStatus(
        `Funded ${data.amount?.toLocaleString?.() ?? data.amount} USDC${
          data.airdrop ? " + 1 SOL" : ""
        }`
      );
      await load();
    } catch (e: any) {
      setError(e?.message ?? "faucet failed");
      setStatus(null);
    }
  };

  const onDeposit = async () => {
    if (!wallet || !ref) return;
    setBusy(true);
    setError(null);
    setLastTx([]);
    try {
      setStatus("Depositing collateral…");
      await deposit(wallet, Number(depositAmount));
      setStatus(`Deposited $${fmt(Number(depositAmount))}`);
      await load();
    } catch (e: any) {
      setError(e?.error?.errorMessage ?? e?.message ?? "Deposit failed");
      setStatus(null);
    } finally {
      setBusy(false);
    }
  };

  const onQuote = async () => {
    if (!wallet || !ref) return;
    setBusy(true);
    setError(null);
    setLastTx([]);
    try {
      setStatus("Building both sides…");
      const out = await placeQuoteLadder(
        wallet,
        {
          marginPerLevel: margin,
          leverage: Number(leverage) || 1,
          spreadBps: spreadBps.trim() === "" ? 25 : Number(spreadBps), // 0 = bid==ask self-cross (first print)
          levels,
          oraclePrice: refPrice,
        },
        ref
      );
      setLastTx(out.signatures);
      setStatus(
        `${out.orders} orders queued · $${fmt(out.locked)} margin · ${out.leverage}x`
      );
      await load();
    } catch (e: any) {
      setError(
        e?.error?.errorMessage ?? e?.message ?? e?.logs?.[0] ?? "Quote failed"
      );
      setStatus(null);
    } finally {
      setBusy(false);
    }
  };

  const onCancel = async () => {
    if (!wallet || !ref) return;
    setBusy(true);
    setError(null);
    setLastTx([]);
    try {
      setStatus("Cancelling…");
      const out = await cancelAllOrders(wallet, ref);
      setLastTx(out.signatures);
      setStatus(`Canceled ${out.canceled} order${out.canceled === 1 ? "" : "s"}`);
      await load();
    } catch (e: any) {
      setError(e?.error?.errorMessage ?? e?.message ?? "Cancel failed");
      setStatus(null);
    } finally {
      setBusy(false);
    }
  };

  const resting = snap?.openOrders ?? [];

  return (
    <div className="min-h-screen">
      <div className="mx-auto w-full max-w-[1220px] px-4 pb-14 pt-4 sm:px-6">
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
                  liquidity
                </span>
              </div>
              <p className="text-[10.5px] text-white/35">
                your wallet quotes the book · margin stays yours
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Link
              href="/markets"
              className="rounded-full border border-white/[0.08] bg-white/[0.02] px-3 py-1.5 text-[11px] text-white/55 transition-colors hover:text-white"
            >
              Market Studio
            </Link>
            <Link
              href="/create"
              className="rounded-full border border-white/[0.08] bg-white/[0.02] px-3 py-1.5 text-[11px] text-white/55 transition-colors hover:text-white"
            >
              Create token
            </Link>
            <Link
              href="/app"
              className="rounded-full bg-[#22f26c] px-3 py-1.5 text-[11px] font-semibold text-black"
            >
              Terminal
            </Link>
            <WalletButton className="!h-8 !rounded-full !bg-[#22f26c] !px-3 !text-[11px] !font-semibold !text-black" />
          </div>
        </header>

        <section className="grid gap-8 py-9 lg:grid-cols-[1.1fr_0.9fr] lg:items-end">
          <div>
            <p className="pp-eyebrow">Maker desk</p>
            <h1 className="pp-display mt-5">
              Quote the book.
              <br />
              <em>Keep the margin.</em>
            </h1>
            <p className="pp-lead mt-5 max-w-[34rem]">
              Paradoxical has no AMM: liquidity is real limit orders collateralised
              in USDC. Pick a market, deposit, and quote both sides in one
              batched signature. Every order is a normal user order.
            </p>
          </div>
          <div className="rounded-2xl border border-white/[0.07] bg-white/[0.015] p-5">
            <div className="text-[10px] uppercase tracking-[0.14em] text-white/30">
              how it works
            </div>
            <ul className="mt-3 space-y-2 text-[11.5px] leading-relaxed text-white/45">
              <li>· bids are longs, asks are shorts — both lock isolated margin</li>
              <li>· the cranker matches crossing orders; the rest rest in the slab</li>
              <li>· cancel any time; unused margin returns to available</li>
            </ul>
            <p className="mt-3 border-t border-white/[0.06] pt-3 text-[11px] leading-relaxed text-white/35">
              Quotes are clamped to the market&apos;s on-chain leverage cap, so a
              2x sandbox market can never be quoted at 5x.
            </p>
          </div>
        </section>

        <div className="grid gap-4 lg:grid-cols-[1.15fr_0.85fr]">
          <div className="pp-card p-5 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-[15px] font-semibold tracking-tight">
                Quote ladder
              </h2>
              <select
                value={market?.address ?? ""}
                onChange={(e) => setAddress(e.target.value)}
                className="h-8 rounded-lg border border-white/[0.09] bg-black/35 px-2 text-[11.5px] outline-none focus:border-[#22f26c]/40"
              >
                {markets.map((m) => (
                  <option key={m.address} value={m.address} className="bg-[#0b0d0c]">
                    {m.pair} · {m.maxLeverageBps / 10_000}x
                  </option>
                ))}
              </select>
            </div>

            {market?.bookPriced && oracle <= 0 && (
              <div className="mt-3 rounded-lg border border-[#ffb347]/20 bg-[#ffb347]/[0.04] px-3 py-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] uppercase tracking-[0.12em] text-[#ffc77a]">
                    no oracle · launch price
                  </span>
                  <span className="text-[10px] text-white/30">
                    first cross sets the mark
                  </span>
                </div>
                <div className="mt-2 flex items-center gap-2">
                  <span className="text-[12px] text-white/40">$</span>
                  <input
                    value={reference}
                    onChange={(e) =>
                      setReference(e.target.value.replace(/[^0-9.]/g, ""))
                    }
                    inputMode="decimal"
                    className={`${inputClass} h-9`}
                  />
                </div>
                <p className="mt-1.5 text-[10.5px] leading-relaxed text-white/35">
                  Quote both sides around this price. The first order that
                  crosses becomes the official last trade and every later
                  trade, margin check and liquidation uses it.
                </p>
              </div>
            )}

            <div className="mt-4 grid gap-3 sm:grid-cols-3">
              <label className="block">
                <div className="mb-1.5 text-[11px] uppercase tracking-[0.08em] text-white/40">
                  Collateral / level
                </div>
                <input
                  value={marginPerLevel}
                  onChange={(e) =>
                    setMarginPerLevel(e.target.value.replace(/[^0-9.]/g, ""))
                  }
                  inputMode="decimal"
                  className={`${inputClass} pp-mono`}
                />
              </label>
              <label className="block">
                <div className="mb-1.5 text-[11px] uppercase tracking-[0.08em] text-white/40">
                  Half-spread (bps)
                </div>
                <input
                  value={spreadBps}
                  onChange={(e) =>
                    setSpreadBps(e.target.value.replace(/[^0-9]/g, ""))
                  }
                  inputMode="numeric"
                  className={`${inputClass} pp-mono`}
                />
              </label>
              <label className="block">
                <div className="mb-1.5 flex items-baseline justify-between">
                  <span className="text-[11px] uppercase tracking-[0.08em] text-white/40">
                    Leverage
                  </span>
                  <span className="text-[10px] text-white/25">cap {cap}x</span>
                </div>
                <input
                  value={leverage}
                  onChange={(e) =>
                    setLeverage(e.target.value.replace(/[^0-9.]/g, ""))
                  }
                  inputMode="decimal"
                  className={`${inputClass} pp-mono`}
                />
              </label>
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-2">
              <span className="text-[11px] uppercase tracking-[0.08em] text-white/40">
                Levels per side
              </span>
              {[1, 2, 3].map((n) => (
                <button
                  key={n}
                  onClick={() => setLevels(n)}
                  className={`h-7 w-8 rounded-md border text-[11px] ${
                    levels === n
                      ? "border-[#22f26c]/50 bg-[#22f26c]/10 text-[#9ef5be]"
                      : "border-white/[0.08] text-white/45"
                  }`}
                >
                  {n}
                </button>
              ))}
              <span className="ml-auto text-[10.5px] text-white/35">
                locks ${fmt(needed)} · {levels * 2} orders
              </span>
            </div>

            {error && (
              <p className="mt-3 rounded-lg border border-[#ff5f7d]/25 bg-[#1a0d12] px-3 py-2 text-[11px] leading-relaxed text-[#ffc2ce]">
                {error}
              </p>
            )}
            {status && !error && (
              <p className="pp-mono mt-3 text-[10.5px] text-[#9ef5be]">{status}</p>
            )}

            <div className="mt-4 flex flex-wrap items-center gap-2">
              {connected && wallet ? (
                <>
                  <button
                    onClick={onQuote}
                    disabled={
                      busy || !market || needed > available + 1e-6 || !(refPrice > 0)
                    }
                    className="pp-btn h-10 px-5 text-[12px] disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {busy ? "Working…" : `Quote ${levels * 2} orders`}
                  </button>
                  <button
                    onClick={onCancel}
                    disabled={busy || resting.length === 0}
                    className="h-10 rounded-lg border border-white/[0.09] px-4 text-[11.5px] text-white/55 transition-colors hover:border-white/25 hover:text-white disabled:opacity-40"
                  >
                    Cancel all ({resting.length})
                  </button>
                </>
              ) : (
                <WalletButton className="!h-10 !rounded-xl !bg-[#22f26c] !px-5 !text-[12px] !font-semibold !text-black" />
              )}
              {needed > available && connected && (
                <span className="text-[10.5px] text-[#ffb347]">
                  deposit ${fmt(needed - available)} more
                </span>
              )}
            </div>
            {lastTx.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-1.5">
                {lastTx.map((sig) => (
                  <a
                    key={sig}
                    href={`https://explorer.solana.com/tx/${sig}?cluster=devnet`}
                    target="_blank"
                    rel="noreferrer"
                    className="pp-mono rounded border border-white/[0.07] px-1.5 py-1 text-[9.5px] text-white/35 hover:text-white/80"
                  >
                    {sig.slice(0, 8)}… ↗
                  </a>
                ))}
              </div>
            )}
          </div>

          <aside className="space-y-3">
            <div className="pp-card p-5">
              <div className="flex items-center justify-between text-[10px] uppercase tracking-[0.12em] text-white/30">
                <span>
                  {market?.pair ?? "market"}
                  {market?.bookPriced ? " · book" : ""}
                </span>
                <span>{cap}x cap</span>
              </div>
              <div className="mt-3 flex items-end justify-between">
                <div>
                  <div className="text-[9px] uppercase tracking-[0.1em] text-white/30">
                    {market?.bookPriced ? "last trade" : "oracle mark"}
                  </div>
                  <div className="pp-mono mt-0.5 text-[22px]">
                    {oracle > 0 ? `$${fmtPrice(oracle)}` : "—"}
                  </div>
                </div>
                <Link
                  href={market ? `/app?market=${market.address}` : "/app"}
                  className="text-[10.5px] text-white/40 hover:text-white"
                >
                  trade →
                </Link>
              </div>
              <dl className="mt-4 space-y-2 border-t border-white/[0.06] pt-3 text-[11.5px]">
                <div className="flex justify-between">
                  <dt className="text-white/35">Vault TVL</dt>
                  <dd className="pp-mono text-white/70">
                    ${fmt(snap?.vaultBalance ?? 0, 0)}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-white/35">Your available</dt>
                  <dd className="pp-mono text-white/70">${fmt(available)}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-white/35">Your locked</dt>
                  <dd className="pp-mono text-white/70">
                    ${fmt(snap?.userAccount?.locked ?? 0)}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-white/35">Wallet USDC</dt>
                  <dd className="pp-mono text-white/70">
                    ${fmt(snap?.walletBalance ?? 0)}
                  </dd>
                </div>
              </dl>
            </div>

            <div className="rounded-xl border border-white/[0.07] bg-white/[0.015] p-4">
              <div className="text-[10px] uppercase tracking-[0.12em] text-white/30">
                add collateral
              </div>
              <div className="mt-2 flex gap-2">
                <input
                  value={depositAmount}
                  onChange={(e) =>
                    setDepositAmount(e.target.value.replace(/[^0-9.]/g, ""))
                  }
                  inputMode="decimal"
                  className={`${inputClass} h-9`}
                />
                <button
                  onClick={onDeposit}
                  disabled={!connected || busy || !(Number(depositAmount) > 0)}
                  className="h-9 shrink-0 rounded-lg border border-[#22f26c]/30 bg-[#22f26c]/[0.06] px-3 text-[11px] text-[#9ef5be] hover:bg-[#22f26c]/10 disabled:opacity-40"
                >
                  Deposit
                </button>
              </div>
              <button
                onClick={onFaucet}
                disabled={!connected}
                className="mt-2 text-[10.5px] text-white/35 hover:text-white disabled:opacity-40"
              >
                Need test USDC? Use the faucet →
              </button>
            </div>

            {!loading && markets.length === 0 && (
              <p className="rounded-xl border border-[#ffb347]/20 bg-[#ffb347]/[0.04] p-4 text-[11px] leading-relaxed text-[#ffc77a]">
                No markets yet. List one in the{" "}
                <Link href="/markets" className="underline">
                  Market Studio
                </Link>
                .
              </p>
            )}
          </aside>
        </div>

        <section className="mt-8">
          <div className="flex items-end justify-between gap-3">
            <h2 className="text-[15px] font-semibold tracking-tight">
              Your resting quotes
              <span className="pp-mono ml-2 text-[11px] font-normal text-white/35">
                {resting.length}
              </span>
            </h2>
            <span className="text-[10.5px] text-white/30">
              refreshed every 15s · fills settle through the cranker
            </span>
          </div>
          <div className="mt-3 overflow-x-auto rounded-xl border border-white/[0.06]">
            <table className="w-full text-[11.5px]">
              <thead className="bg-white/[0.02] text-left text-[9.5px] uppercase tracking-[0.1em] text-white/30">
                <tr>
                  <th className="px-3 py-2 font-medium">side</th>
                  <th className="px-3 py-2 font-medium">price</th>
                  <th className="px-3 py-2 font-medium">size</th>
                  <th className="px-3 py-2 font-medium">margin</th>
                  <th className="px-3 py-2 font-medium">status</th>
                </tr>
              </thead>
              <tbody>
                {resting.length === 0 && (
                  <tr>
                    <td
                      colSpan={5}
                      className="px-3 py-6 text-center text-[11px] text-white/30"
                    >
                      {connected
                        ? "No resting orders on this market."
                        : "Connect a wallet to see your quotes."}
                    </td>
                  </tr>
                )}
                {resting.map((o: any) => (
                  <tr key={o.clientOrderId} className="border-t border-white/[0.04]">
                    <td className="px-3 py-2">
                      <span
                        className={
                          o.side === "bid" ? "text-[#5ef2a2]" : "text-[#ff8fa3]"
                        }
                      >
                        {o.side === "bid" ? "bid · long" : "ask · short"}
                      </span>
                    </td>
                    <td className="pp-mono px-3 py-2 text-white/70">
                      ${fmtPrice(o.limitPrice)}
                    </td>
                    <td className="pp-mono px-3 py-2 text-white/55">
                      {fmt(o.quantity, 3)}
                    </td>
                    <td className="pp-mono px-3 py-2 text-white/55">
                      ${fmt(o.lockedMargin)}
                    </td>
                    <td className="px-3 py-2 text-white/35">
                      {o.status === 2 ? "resting" : "pending"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <footer className="mt-10 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-4 text-[10.5px] text-white/30">
          <span>
            orders are signed by your wallet; Paradoxical never holds your margin
          </span>
          <span>devnet only · not audited</span>
        </footer>
      </div>
    </div>
  );
}
