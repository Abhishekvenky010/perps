"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useWallet } from "@solana/wallet-adapter-react";
import { WalletButton } from "./wallet-button";
import { AccountPanel, type Snapshot } from "./account-panel";
import { OrderBook } from "./order-book";
import { OrdersActivity } from "./orders-activity";
import { PriceChart } from "./price-chart";
import { TradeForm } from "./trade-form";
import { Symbol } from "./symbol";
import { TokenBadge, baseSymbol } from "./token-badge";
import { CgSparkline } from "./cg-sparkline";
import { CgGlobalBar } from "./cg-global-bar";
import { useCoinGeckoMarkets } from "@/lib/coingecko";
import { appendTick, loadTicks, type Tick } from "@/lib/history";
import {
  cancelOrders,
  closePosition,
  deposit,
  fetchActivity,
  fetchBook,
  fetchOpenInterest,
  fetchOracle,
  fetchSnapshot,
  FEED_ID,
  MARKET,
  placeOrder,
  withdraw,
  SOL_MARKET,
  type Activity,
  type Book,
  type MarketRef,
  type WalletLike,
} from "@/lib/perp";
import {
  CANONICAL_MARKET,
  fetchMarkets,
  fmtPrice,
  toMarketRef,
  type MarketMeta,
} from "@/lib/markets";

type Oracle = { price: number; conf: number; publishTime: number };
type Status = { kind: "ok" | "err" | "info"; text: string } | null;

const fmt = (n: number, d = 2) =>
  n.toLocaleString("en-US", {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  });

const fmtCompactUsd = (n: number) =>
  `$${n.toLocaleString("en-US", {
    notation: "compact",
    maximumFractionDigits: 2,
  })}`;

const EMPTY_BOOK: Book = { bids: [], asks: [] };

const PIPELINE = [
  ["place_perp_order", "queue"],
  ["process_request", "match"],
  ["consume_events", "settle"],
] as const;

export default function Terminal() {
  const { publicKey, connected, signTransaction, signAllTransactions } =
    useWallet();

  const wallet: WalletLike | null = useMemo(() => {
    if (!publicKey || !signTransaction || !signAllTransactions) return null;
    return { publicKey, signTransaction, signAllTransactions };
  }, [publicKey, signTransaction, signAllTransactions]);

  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [oracle, setOracle] = useState<Oracle | null>(null);
  const [history, setHistory] = useState<Tick[]>([]);
  const [book, setBook] = useState<Book>(EMPTY_BOOK);
  const [activity, setActivity] = useState<Activity[]>([]);
  const [oi, setOi] = useState<{ quantity: number; count: number } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>(null);
  const [markets, setMarkets] = useState<MarketMeta[]>([]);
  // Display-only CoinGecko logos + reference quotes for catalog assets (never settlement).
  const cgMarkets = useCoinGeckoMarkets(markets.map((m) => m.pair));
  const [marketAddress, setMarketAddress] = useState(MARKET.toBase58());
  // Keep the selected listing visible even when its pair has several on-chain
  // listings and the switcher collapses them to one per pair. Starts at the
  // default so the server and first client render agree; the deep-link effect
  // below updates it before the first market load.
  const marketAddressRef = useRef<string>(MARKET.toBase58());
  useEffect(() => {
    marketAddressRef.current = marketAddress;
  }, [marketAddress]);

  const selected = markets.find((m) => m.address === marketAddress) ?? null;
  const marketRef = useMemo<MarketRef>(
    () => (selected ? toMarketRef(selected) : SOL_MARKET),
    [selected]
  );
  const slug = marketRef.pair;

  const refreshSeq = useRef(0);
  const refresh = useCallback(async () => {
    const seq = ++refreshSeq.current;
    try {
      const snap = await fetchSnapshot(publicKey ?? null, marketRef);
      // Ignore stale responses: a slow fetch for the previous wallet/market
      // must never overwrite the current selection's snapshot.
      if (refreshSeq.current === seq) setSnapshot(snap);
    } catch (e) {
      console.error("snapshot", e);
    }
  }, [publicKey, marketRef]);

  // Load (and keep loading) the snapshot whenever the wallet or market
  // changes. Without this the ticket's available balance stays 0 on first
  // load and a funded user cannot trade until some unrelated tx refreshes.
  useEffect(() => {
    setSnapshot(null);
    void refresh();
    const id = setInterval(() => void refresh(), 12_000);
    return () => clearInterval(id);
  }, [refresh]);

  // Deep link from the Market Studio: /app?market=<address>. Resolved before
  // the market list loads so the first fetch pins this exact listing.
  useEffect(() => {
    const requested = new URLSearchParams(window.location.search).get("market");
    if (!requested) return;
    marketAddressRef.current = requested;
    setMarketAddress(requested);
  }, []);

  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const list = (await fetchMarkets(marketAddressRef.current)).filter(
          (m) =>
            m.address === marketAddressRef.current ||
            m.address === CANONICAL_MARKET ||
            !m.bookPriced ||
            m.lastPrice > 0 ||
            m.lastOraclePrice > 0 ||
            m.openInterest > 0
        );
        if (!alive) return;
        setMarkets(list);
        // The canonical SOL market is the default; keep a valid selection if
        // the registry changes under us.
        setMarketAddress((cur) =>
          list.some((m) => m.address === cur)
            ? cur
            : list[0]?.address ?? cur
        );
      } catch (e) {
        console.error("markets", e);
      }
    };
    tick();
    const id = setInterval(tick, 30_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  useEffect(() => {
    setHistory(loadTicks(slug));
  }, [slug]);

  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const o = await fetchOracle(marketRef);
        if (!alive) return;
        setOracle(o);
        setHistory((h) => appendTick(slug, h, o.price));
      } catch (e) {
        if (!marketRef.bookPriced) console.error("oracle", e);
      }
    };
    tick();
    const id = setInterval(tick, 3000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [marketRef, slug]);

  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const b = await fetchBook(marketRef);
        if (alive) setBook(b);
      } catch (e) {
        console.error("book", e);
      }
    };
    tick();
    const id = setInterval(tick, 4000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [marketRef]);

  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const stats = await fetchOpenInterest(marketRef);
        if (alive) setOi(stats);
      } catch (e) {
        console.error("open interest", e);
      }
    };
    tick();
    const id = setInterval(tick, 15_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [marketRef]);

  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const a = await fetchActivity(8);
        if (alive) setActivity(a);
      } catch (e) {
        console.error("activity", e);
      }
    };
    tick();
    const id = setInterval(tick, 12_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  useEffect(() => {
    if (!status || status.kind === "info") return;
    const id = setTimeout(() => setStatus(null), 7000);
    return () => clearTimeout(id);
  }, [status]);

  const run = useCallback(
    async (label: string, fn: () => Promise<string | void>) => {
      setBusy(label);
      setStatus({ kind: "info", text: "Confirm the transaction in your wallet…" });
      try {
        const msg = await fn();
        setStatus({ kind: "ok", text: msg || "Transaction confirmed." });
        setTimeout(refresh, 1200);
        setTimeout(refresh, 4000);
      } catch (e: any) {
        const text =
          e?.error?.errorMessage ??
          e?.message ??
          (typeof e === "string" ? e : "Transaction failed");
        setStatus({ kind: "err", text });
      } finally {
        setBusy(null);
      }
    },
    [refresh]
  );

  const handleTrade = (
    side: "long" | "short",
    margin: number,
    leverage: number,
    limitPrice?: number
  ) =>
    run("trade", async () => {
      if (!wallet) throw new Error("Connect a wallet first");
      const mark = oracle?.price ?? limitPrice;
      if (!mark) {
        throw new Error(
          marketRef.bookPriced
            ? "This market has not launched yet — waiting for the creator's first quotes"
            : "Oracle price unavailable"
        );
      }
      await placeOrder(
        wallet,
        {
          side,
          marginUsdc: margin,
          leverage,
          oraclePrice: mark,
          limitPrice,
        },
        marketRef
      );
      return limitPrice
        ? `Limit order resting at $${fmt(limitPrice)}. Cancel it from Open orders any time.`
        : "Order accepted on-chain. The crank matches it in a couple of seconds.";
    });

  const handleDeposit = (amount: number) =>
    run("deposit", async () => {
      if (!wallet) throw new Error("Connect a wallet first");
      if (amount <= 0) throw new Error("Enter an amount");
      await deposit(wallet, amount);
      return `Deposited ${fmt(amount)} USDC into the protocol vault.`;
    });

  const handleWithdraw = (amount: number) =>
    run("withdraw", async () => {
      if (!wallet) throw new Error("Connect a wallet first");
      if (amount <= 0) throw new Error("Enter an amount");
      const res = await withdraw(wallet, amount);
      if (res.payoutUsdc < amount) {
        return `Pro-rata payout: withdrew ${fmt(res.payoutUsdc)} of ${fmt(amount)} USDC — the vault is undercollateralised and the remainder was socialised.`;
      }
      return `Withdrew ${fmt(amount)} USDC.`;
    });

  const handleFaucet = () =>
    run("faucet", async () => {
      if (!wallet) throw new Error("Connect a wallet first");
      const res = await fetch("/api/faucet", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ wallet: wallet.publicKey.toBase58() }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Faucet failed");
      const sol = json.sol || json.airdrop || 0;
      return `Faucet sent ${fmt(json.amount, 0)} USDC${
        sol ? ` and ${sol} SOL` : ""
      }. Refresh if the balance does not update.`;
    });

  const handleClose = () =>
    run("close", async () => {
      if (!wallet) throw new Error("Connect a wallet first");
      await closePosition(wallet, marketRef);
      return marketRef.bookPriced
        ? "Position closed at the last traded price. Book-market closes only settle losses — exit through the book to take profit."
        : "Position closed at the Pyth mark; PnL settled to collateral.";
    });

  const handleCancel = (id: number) =>
    run("cancel", async () => {
      if (!wallet) throw new Error("Connect a wallet first");
      await cancelOrders(wallet, [id], marketRef);
      return "Cancel requested — the crank removes it from the book.";
    });

  const price =
    oracle?.price ??
    (marketRef.bookPriced
      ? snapshot?.market.lastPrice ?? 0
      : snapshot?.market.oraclePrice ?? 0);
  // CoinGecko reference quote for catalog assets (display only).
  const cgRef = cgMarkets[baseSymbol(marketRef.pair)];
  // Basis between the on-chain mark and CoinGecko's spot reference. Shown for
  // transparency only — Pyth remains the settlement oracle on oracle markets.
  const cgBasisPct =
    cgRef && !marketRef.bookPriced && price > 0 && cgRef.price > 0
      ? ((price - cgRef.price) / cgRef.price) * 100
      : null;
  const age = oracle
    ? Math.max(0, Math.floor(Date.now() / 1000) - oracle.publishTime)
    : null;
  // The program rejects any price update older than this (`MAX_PRICE_AGE` in
  // oracle.rs), which surfaces as a bare PriceTooOld error. Flag it in the UI
  // so a stalled feed reads as a paused market, not a broken one.
  const maxPriceAge = 60;
  const staleOracle =
    !marketRef.bookPriced && age !== null && age > maxPriceAge;
  const prev = history.length > 1 ? history[history.length - 2].p : price;
  const delta = price - prev;
  const up = delta >= 0;
  const maintenanceBps = snapshot?.market.maintenanceBps ?? 500;
  const initialBps = snapshot?.market.initialMarginBps ?? 1000;
  const available = snapshot?.userAccount?.available ?? 0;
  const bestAsk = book.asks[0]?.price ?? 0;
  const mark = price || bestAsk;
  const feedId = selected?.feedId ?? FEED_ID;
  const feedShort = `${feedId.slice(0, 6)}…${feedId.slice(-4)}`;
  const maxLeverage = selected
    ? selected.maxLeverageBps / 10_000
    : 10_000 / Math.max(initialBps, 1);

  return (
    <div className="min-h-screen">
      <div className="mx-auto w-full max-w-[1400px] px-4 pb-10 pt-4 sm:px-6">
        {/* chrome */}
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
                  devnet
                </span>
              </div>
              <p className="text-[10.5px] text-white/35">
                on-chain order queue · permissionless crank
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <div className="hidden items-center gap-2 rounded-full border border-white/[0.08] bg-white/[0.02] px-3 py-1.5 sm:flex">
              <span
                className={`live-dot h-1.5 w-1.5 rounded-full ${
                  age !== null && age < 60 ? "bg-[#22f26c]" : "bg-amber-400"
                }`}
              />
              <span className="text-[11px] text-white/50">
                {marketRef.bookPriced
                  ? `last trade ${age === null ? "—" : `${age}s`}`
                  : `Pyth ${age === null ? "connecting" : `${age}s`}`}
              </span>
              {!marketRef.bookPriced && (
                <>
                  <span className="text-white/15">·</span>
                  <span className="pp-mono text-[11px] text-white/50">
                    ±${fmt(oracle?.conf ?? 0)}
                  </span>
                </>
              )}
            </div>
            <Link
              href="/control"
              className="hidden rounded-full border border-white/[0.08] bg-white/[0.02] px-3 py-1.5 text-[11px] text-white/55 transition-colors hover:text-white sm:block"
            >
              Control room
            </Link>
            <WalletButton />
          </div>
        </header>

        <CgGlobalBar bare className="mt-3 rounded-xl" />

        {staleOracle && (
          <div className="mt-3 rounded-xl border border-amber-400/25 bg-[#1a1608] px-4 py-3 text-[12px] leading-relaxed text-amber-200/90">
            <span className="font-semibold">Price feed stale — market paused.</span>{" "}
            The Pyth update is {age}s old and the program rejects anything past{" "}
            {maxPriceAge}s, so new orders, fills and liquidations on{" "}
            {marketRef.pair} will fail until the feed refreshes. This is a
            feed-side outage, not a contract error. Markets without an oracle
            (order-book priced) are unaffected.
          </div>
        )}

        {/* market switcher — every market here was created permissionlessly */}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span className="text-[9.5px] uppercase tracking-[0.14em] text-white/25">
            markets
          </span>
          {markets.length === 0 && (
            <span className="pp-mono rounded-full border border-white/[0.08] px-2.5 py-1 text-[10.5px] text-white/40">
              {marketRef.pair}
            </span>
          )}
          {markets.map((m) => {
            const active = m.address === marketAddress;
            const px = m.lastOraclePrice || m.lastPrice;
            return (
              <button
                key={m.address}
                onClick={() => {
                  if (m.address === marketAddress) return;
                  setMarketAddress(m.address);
                  setOracle(null);
                  setSnapshot(null);
                  setBook(EMPTY_BOOK);
                  setOi(null);
                  setStatus(null);
                }}
                className={`flex items-center gap-2 rounded-full border px-2.5 py-1 text-[10.5px] transition-colors ${
                  active
                    ? "border-[#22f26c]/35 bg-[#22f26c]/10 text-white"
                    : "border-white/[0.08] bg-white/[0.02] text-white/50 hover:text-white/80"
                }`}
              >
                <TokenBadge
                  pair={m.pair}
                  size={16}
                  image={cgMarkets[baseSymbol(m.pair)]?.image}
                />
                <span className={active ? "font-semibold" : ""}>{m.pair}</span>
                {px > 0 && (
                  <span className="pp-mono text-white/45">${fmtPrice(px)}</span>
                )}
                {m.listings > 1 && (
                  <span
                    className="pp-mono text-white/25"
                    title={`${m.listings} on-chain listings share this pair`}
                  >
                    ×{m.listings}
                  </span>
                )}
              </button>
            );
          })}
          <Link
            href="/markets"
            className="ml-auto rounded-full border border-[#22f26c]/25 bg-[#22f26c]/[0.06] px-2.5 py-1 text-[10.5px] text-[#7cf0ae] transition-colors hover:bg-[#22f26c]/10"
          >
            Market Studio →
          </Link>
          <Link
            href="/create"
            className="rounded-full border border-[#ffb347]/25 bg-[#ffb347]/[0.06] px-2.5 py-1 text-[10.5px] text-[#ffc77a] transition-colors hover:bg-[#ffb347]/10"
          >
            Create token
          </Link>
          <Link
            href="/liquidity"
            className="rounded-full border border-white/[0.08] bg-white/[0.02] px-2.5 py-1 text-[10.5px] text-white/55 transition-colors hover:text-white"
          >
            Liquidity
          </Link>
        </div>

        {/* pipeline strip */}
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-white/[0.06] bg-white/[0.015] px-3.5 py-2">
          <span className="text-[9.5px] uppercase tracking-[0.14em] text-white/25">
            pipeline
          </span>
          {PIPELINE.map(([ix, label], i) => (
            <span key={ix} className="flex items-center gap-2">
              <span className="flex h-3.5 w-3.5 items-center justify-center rounded-full bg-[#22f26c]/10 text-[8px] text-[#22f26c]">
                ✓
              </span>
              <span className="pp-mono text-[10.5px] text-white/60">{ix}</span>
              <span className="text-[10px] text-white/25">{label}</span>
              {i < PIPELINE.length - 1 && (
                <span className="ml-1 text-white/15">→</span>
              )}
            </span>
          ))}
          <span className="ml-auto hidden text-[10px] text-white/25 md:block">
            every fill above is a program instruction
          </span>
        </div>

        {/* grid */}
        <div className="mt-3 grid gap-3 xl:grid-cols-12">
          {/* chart + activity */}
          <div className="flex min-w-0 flex-col gap-3 xl:col-span-6">
            <section className="overflow-hidden rounded-2xl border border-white/[0.07] bg-[#0e1015]">
              <div className="flex flex-wrap items-start justify-between gap-4 px-4 pb-2 pt-3.5">
                <div>
                  <Symbol
                    pair={marketRef.pair}
                    image={cgMarkets[baseSymbol(marketRef.pair)]?.image}
                  />
                  <div className="mt-1.5 flex items-baseline gap-3">
                    <span className="pp-mono text-[27px] font-medium leading-none tracking-tight text-white">
                      ${fmtPrice(price)}
                    </span>
                    <span
                      className={`pp-mono text-[11.5px] ${
                        up ? "text-[#2ee6a8]" : "text-[#ff5f7d]"
                      }`}
                    >
                      {up ? "▲" : "▼"} ${fmtPrice(Math.abs(delta))}
                    </span>
                  </div>
                  {cgRef && (
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[10px] text-white/35">
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-[#22f26c]/15 bg-[#22f26c]/[0.04] px-2 py-0.5">
                        <span className="text-[#22f26c]/70">CoinGecko</span>
                        <span className="pp-mono text-white/65">
                          ${fmtPrice(cgRef.price)}
                        </span>
                      </span>
                      <span
                        className={`pp-mono ${
                          cgRef.change24h >= 0
                            ? "text-[#2ee6a8]"
                            : "text-[#ff5f7d]"
                        }`}
                      >
                        {cgRef.change24h >= 0 ? "▲" : "▼"}{" "}
                        {Math.abs(cgRef.change24h).toFixed(2)}% 24h
                      </span>
                      {typeof cgRef.change7d === "number" && (
                        <span
                          className={`pp-mono ${
                            cgRef.change7d >= 0
                              ? "text-[#2ee6a8]"
                              : "text-[#ff5f7d]"
                          }`}
                        >
                          {cgRef.change7d >= 0 ? "▲" : "▼"}{" "}
                          {Math.abs(cgRef.change7d).toFixed(2)}% 7d
                        </span>
                      )}
                      {cgRef.rank > 0 && (
                        <span className="pp-mono">rank #{cgRef.rank}</span>
                      )}
                      {(cgRef.marketCap ?? 0) > 0 && (
                        <span className="pp-mono">
                          mcap {fmtCompactUsd(cgRef.marketCap!)}
                        </span>
                      )}
                      {(cgRef.volume24h ?? 0) > 0 && (
                        <span className="hidden pp-mono sm:inline">
                          vol {fmtCompactUsd(cgRef.volume24h!)}
                        </span>
                      )}
                      {cgBasisPct !== null && (
                        <span>
                          Pyth vs spot{" "}
                          <span
                            className={`pp-mono ${
                              Math.abs(cgBasisPct) < 0.05
                                ? "text-white/50"
                                : cgBasisPct > 0
                                ? "text-[#2ee6a8]"
                                : "text-[#ff5f7d]"
                            }`}
                          >
                            {cgBasisPct >= 0 ? "+" : ""}
                            {cgBasisPct.toFixed(2)}%
                          </span>
                        </span>
                      )}
                      {cgRef.sparkline7d && cgRef.sparkline7d.length > 1 && (
                        <span className="inline-flex items-center gap-1.5">
                          <CgSparkline
                            points={cgRef.sparkline7d}
                            width={54}
                            height={16}
                            up={(cgRef.change7d ?? cgRef.change24h) >= 0}
                          />
                          <span className="text-[9px] text-white/25">7d</span>
                        </span>
                      )}
                      <span className="text-white/20">
                        display only · never settles
                      </span>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-3 gap-5 text-right">
                  <Metric
                    label="Oracle"
                    value={`±$${fmtPrice(oracle?.conf ?? 0)}`}
                  />
                  <Metric
                    label="Vault TVL"
                    value={`$${fmt(snapshot?.vaultBalance ?? 0, 0)}`}
                  />
                  <Metric
                    label="Open interest"
                    value={
                      oi ? `$${fmt(oi.quantity * price, 0)}` : "—"
                    }
                  />
                </div>
              </div>

              <div className="px-1">
                <PriceChart
                  points={history}
                  up={up}
                  height={286}
                  emptyLabel={
                    marketRef.bookPriced
                      ? "waiting for first trades — the creator seeds both sides on the Maker Desk"
                      : undefined
                  }
                />
              </div>

              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-white/[0.06] px-4 py-2 text-[10px] text-white/30">
                <span>
                  feed{" "}
                  <span className="pp-mono text-white/45">{feedShort}</span>
                </span>
                <span>
                  seq{" "}
                  <span className="pp-mono text-white/45">
                    {snapshot?.market.sequence ?? 0}
                  </span>
                </span>
                <span>
                  max{" "}
                  <span className="pp-mono text-white/45">
                    {maxLeverage.toFixed(0)}x
                  </span>
                </span>
                <span className="ml-auto flex items-center gap-1.5">
                  <span className="live-dot h-1 w-1 rounded-full bg-[#22f26c]" />
                  live from devnet
                </span>
              </div>
            </section>

            <OrdersActivity
              pair={marketRef.pair}
              orders={snapshot?.openOrders ?? []}
              activity={activity}
              busy={busy !== null}
              onCancel={handleCancel}
              className="min-h-[230px] flex-1"
            />
          </div>

          {/* book + market stats */}
          <div className="flex flex-col gap-3 xl:col-span-3">
            <OrderBook book={book} mark={mark} className="min-h-[430px]" />
            <section className="rounded-2xl border border-white/[0.07] bg-[#0e1015] px-4 py-3.5">
              <h2 className="mb-2.5 text-[12.5px] font-semibold text-white/90">
                Market
              </h2>
              <dl className="space-y-2 text-[11.5px]">
                <Row
                  label="Oracle"
                  value={marketRef.bookPriced ? "order book (last trade)" : "Pyth push feed"}
                  tone="accent"
                />
                <Row
                  label="Open interest"
                  value={
                    oi
                      ? `$${fmt(oi.quantity * price, 0)} · ${oi.count} pos`
                      : "—"
                  }
                />
                <Row
                  label="Last trade"
                  value={
                    snapshot?.market.lastPrice
                      ? `$${fmtPrice(snapshot.market.lastPrice)}`
                      : "—"
                  }
                />
                <Row label="Initial margin" value={`${initialBps / 100}%`} />
                <Row label="Maintenance" value={`${maintenanceBps / 100}%`} />
                <Row label="Trading fee" value="0 bps" />
                <Row label="Liquidation fee" value="0.50% notional" />
                <Row label="Settlement" value="USDC vault" />
              </dl>
            </section>
          </div>

          {/* ticket + account */}
          <div className="flex flex-col gap-3 xl:col-span-3">
            <section className="rounded-2xl border border-white/[0.07] bg-[#0e1015] p-4">
              <header className="mb-3 flex items-center justify-between">
                <h2 className="text-[13px] font-semibold text-white/90">Trade</h2>
                <span className="text-[10px] text-white/30">
                  isolated margin · USDC
                </span>
              </header>
              <TradeForm
                key={marketRef.address.toBase58()}
                pair={marketRef.pair}
                maxLeverage={maxLeverage}
                oraclePrice={price}
                available={available}
                maintenanceBps={maintenanceBps}
                initialBps={initialBps}
                bookPriced={marketRef.bookPriced}
                disabled={
                  !connected ||
                  staleOracle ||
                  (!oracle && !marketRef.bookPriced)
                }
                busy={busy !== null}
                onTrade={handleTrade}
              />
            </section>

            <AccountPanel
              snapshot={snapshot}
              pair={marketRef.pair}
              oraclePrice={price}
              maintenanceBps={maintenanceBps}
              connected={connected}
              busy={busy !== null}
              paused={staleOracle}
              onClose={handleClose}
              onDeposit={handleDeposit}
              onWithdraw={handleWithdraw}
              onFaucet={handleFaucet}
            />
          </div>
        </div>

        <footer className="mt-6 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-4 text-[10.5px] text-white/30">
          <span className="flex items-center gap-3">
            <Link href="/" className="hover:text-white/60">
              ← overview
            </Link>
            <a
              href="https://explorer.solana.com/address/9wBnuWTYWciY6CMoabA4n5NzNEhDhVCBvXcnxj9ugR1T?cluster=devnet"
              target="_blank"
              rel="noreferrer"
              className="pp-mono hover:text-white/60"
            >
              program 9wBnuW…R1T
            </a>
          </span>
          <span>devnet only · not audited · test collateral has no value</span>
        </footer>
      </div>

      {/* toast */}
      {status && (
        <div className="fixed bottom-4 left-4 z-50 w-[min(400px,calc(100vw-2rem))]">
          <div
            className={`flex items-start gap-3 rounded-xl border px-3.5 py-3 text-[12px] shadow-2xl backdrop-blur ${
              status.kind === "ok"
                ? "border-[#22f26c]/25 bg-[#0c1a12]/95 text-[#b8f5cf]"
                : status.kind === "err"
                ? "border-[#ff5f7d]/25 bg-[#1a0d12]/95 text-[#ffc2ce]"
                : "border-white/10 bg-[#12141a]/95 text-white/70"
            }`}
          >
            <span
              className={`mt-[3px] h-1.5 w-1.5 shrink-0 rounded-full ${
                status.kind === "ok"
                  ? "bg-[#22f26c]"
                  : status.kind === "err"
                  ? "bg-[#ff5f7d]"
                  : "live-dot bg-white/40"
              }`}
            />
            <span className="flex-1 leading-relaxed">{status.text}</span>
            <button
              onClick={() => setStatus(null)}
              className="shrink-0 text-[10px] text-white/35 hover:text-white/70"
            >
              ✕
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-[9px] uppercase tracking-[0.1em] text-white/30">
        {label}
      </div>
      <div className="pp-mono mt-1 text-[12px] text-white/75">{value}</div>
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
  tone?: "accent";
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <dt className="text-white/35">{label}</dt>
      <dd className={tone === "accent" ? "text-[#5ef2a2]" : "text-white/70"}>
        {value}
      </dd>
    </div>
  );
}
