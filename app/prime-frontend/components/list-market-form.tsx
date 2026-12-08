"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { WalletMultiButton } from "@solana/wallet-adapter-react-ui";
import { FEED_CATALOG } from "@/lib/markets";
import { listMarket } from "@/lib/launch";

type Props = {
  listedPairs: Set<string>;
  onListed?: () => void;
  selectedFeed?: string;
  onSelectFeed?: (feedId: string) => void;
};

const inputClass =
  "h-10 w-full rounded-lg border border-white/[0.09] bg-black/35 px-3 text-[13px] outline-none placeholder:text-white/20 focus:border-[#22f26c]/40";

const CAPS = [2, 5, 10] as const;
const BREAKERS = [
  { bps: 500, label: "5%" },
  { bps: 1_000, label: "10%" },
  { bps: 2_000, label: "20%" },
] as const;

export default function ListMarketForm({
  listedPairs,
  onListed,
  selectedFeed,
  onSelectFeed,
}: Props) {
  const { publicKey, connected, signTransaction, signAllTransactions } =
    useWallet();

  const [feedId, setFeedId] = useState(selectedFeed ?? "");
  const [pair, setPair] = useState("SOL-PERP");
  const [useExistingMint, setUseExistingMint] = useState(false);
  const [baseMint, setBaseMint] = useState("");
  const [maxLeverage, setMaxLeverage] = useState<(typeof CAPS)[number]>(2);
  const [breakerBps, setBreakerBps] = useState<number>(1_000);

  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [priceNote, setPriceNote] = useState<string | null>(null);
  const [result, setResult] = useState<{
    market: string;
    baseMint: string;
    existing: boolean;
    createdMint: boolean;
  } | null>(null);

  useEffect(() => {
    if (selectedFeed) {
      setFeedId(selectedFeed);
      const next = FEED_CATALOG.find((f) => f.id === selectedFeed);
      if (next) setPair(`${next.symbol}-PERP`);
      return;
    }
    if (!feedId) {
      // Default to the first feed this deployment has not listed yet.
      const first =
        FEED_CATALOG.find((f) => !listedPairs.has(`${f.symbol}-PERP`)) ??
        FEED_CATALOG[0];
      setFeedId(first.id);
      setPair(`${first.symbol}-PERP`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedFeed, listedPairs]);

  const alreadyListed = listedPairs.has(pair.toUpperCase());

  const pickFeed = (id: string) => {
    setFeedId(id);
    onSelectFeed?.(id);
    const next = FEED_CATALOG.find((f) => f.id === id);
    if (next) setPair(`${next.symbol}-PERP`);
  };

  const missingMint = useExistingMint && !baseMint.trim();

  const onSubmit = async () => {
    if (!publicKey || !signTransaction || !signAllTransactions) return;
    setBusy(true);
    setError(null);
    setResult(null);
    setPriceNote(null);
    try {
      setStatus(
        useExistingMint ? "Listing market…" : "Minting base + listing market…"
      );
      const out = await listMarket(
        { publicKey, signTransaction, signAllTransactions },
        {
          pair,
          feedId,
          baseMint: useExistingMint ? baseMint : undefined,
          maxLeverage,
          breakerBps,
        }
      );
      setResult(out);
      setStatus(null);
      onListed?.();

      if (!out.existing) {
        setPriceNote("Requesting the first Pyth price…");
        try {
          const res = await fetch("/api/price", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ feedId }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data?.error ?? "price post failed");
          setPriceNote(
            `Pyth price posted${data.price ? ` · $${data.price}` : ""}`
          );
        } catch (e: any) {
          setPriceNote(
            `Market live. Price not posted: ${
              e?.message ?? "run the Pyth keeper"
            }`
          );
        }
      }
    } catch (e: any) {
      setError(
        e?.error?.errorMessage ??
          e?.message ??
          e?.logs?.slice?.(-1)?.[0] ??
          "Listing failed"
      );
      setStatus(null);
    } finally {
      setBusy(false);
    }
  };

  const canSubmit =
    connected &&
    !!publicKey &&
    !busy &&
    !alreadyListed &&
    !missingMint &&
    pair.length >= 2;

  return (
    <div className="rounded-2xl border border-white/[0.07] bg-white/[0.015] p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-[15px] font-semibold tracking-tight">
            List a market
          </h2>
          <p className="mt-0.5 text-[11px] text-white/35">
            signed by your wallet · no admin key · sandbox caps are on-chain
          </p>
        </div>
        <span className="pp-mono rounded-full border border-white/[0.08] px-2 py-1 text-[9.5px] uppercase tracking-[0.1em] text-white/35">
          initialize_market
        </span>
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <label className="block">
          <div className="mb-1.5 flex items-baseline justify-between">
            <span className="text-[11px] uppercase tracking-[0.08em] text-white/40">
              Pyth feed
            </span>
            <span className="text-[10px] text-white/25">
              verifiable oracle
            </span>
          </div>
          <select
            value={feedId}
            onChange={(e) => pickFeed(e.target.value)}
            className={inputClass}
          >
            {FEED_CATALOG.map((f) => (
              <option key={f.id} value={f.id} className="bg-[#0b0d0c]">
                {f.symbol} · {f.name}
              </option>
            ))}
          </select>
        </label>

        <label className="block">
          <div className="mb-1.5 flex items-baseline justify-between">
            <span className="text-[11px] uppercase tracking-[0.08em] text-white/40">
              Pair label
            </span>
            <span className="text-[10px] text-white/25">
              {pair.length}/16
            </span>
          </div>
          <input
            value={pair}
            onChange={(e) =>
              setPair(
                e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, "")
              )
            }
            maxLength={16}
            className={`${inputClass} pp-mono`}
            placeholder="BTC-PERP"
          />
        </label>

        <label className="block sm:col-span-2">
          <div className="mb-1.5 flex items-baseline justify-between">
            <span className="text-[11px] uppercase tracking-[0.08em] text-white/40">
              Base mint
            </span>
            <button
              type="button"
              onClick={() => setUseExistingMint((v) => !v)}
              className="text-[10.5px] text-[#7cf0ae] hover:text-white"
            >
              {useExistingMint
                ? "use a fresh synthetic mint instead"
                : "use a token minted in /create"}
            </button>
          </div>
          {useExistingMint ? (
            <input
              value={baseMint}
              onChange={(e) => setBaseMint(e.target.value.trim())}
              className={`${inputClass} pp-mono`}
              placeholder="mint address from the Token Studio"
            />
          ) : (
            <div className="flex h-10 items-center rounded-lg border border-white/[0.06] bg-black/20 px-3 text-[11.5px] text-white/35">
              A fresh 6-decimal SPL mint is created and becomes the market
              identity — no supply, no key custody.
            </div>
          )}
        </label>

        <label className="block">
          <div className="mb-1.5 text-[11px] uppercase tracking-[0.08em] text-white/40">
            Leverage cap
          </div>
          <div className="flex gap-1.5">
            {CAPS.map((cap) => (
              <button
                key={cap}
                type="button"
                onClick={() => setMaxLeverage(cap)}
                className={`h-10 flex-1 rounded-lg border text-[12px] font-semibold transition-colors ${
                  maxLeverage === cap
                    ? "border-[#22f26c]/50 bg-[#22f26c]/10 text-[#9ef5be]"
                    : "border-white/[0.08] text-white/45 hover:text-white"
                }`}
              >
                {cap}x
              </button>
            ))}
          </div>
        </label>

        <label className="block">
          <div className="mb-1.5 text-[11px] uppercase tracking-[0.08em] text-white/40">
            Circuit breaker
          </div>
          <div className="flex gap-1.5">
            {BREAKERS.map((b) => (
              <button
                key={b.bps}
                type="button"
                onClick={() => setBreakerBps(b.bps)}
                className={`h-10 flex-1 rounded-lg border text-[12px] font-semibold transition-colors ${
                  breakerBps === b.bps
                    ? "border-[#ffb347]/50 bg-[#ffb347]/10 text-[#ffc77a]"
                    : "border-white/[0.08] text-white/45 hover:text-white"
                }`}
              >
                {b.label}
              </button>
            ))}
          </div>
        </label>
      </div>

      <p className="mt-3 rounded-lg border border-white/[0.06] bg-black/20 px-3 py-2 text-[10.5px] leading-relaxed text-white/35">
        The program rejects any open above{" "}
        <span className="pp-mono text-white/55">{maxLeverage * 10_000} bps</span>{" "}
        and pauses new exposure on a single-step oracle move over{" "}
        <span className="pp-mono text-white/55">{breakerBps} bps</span>. The feed
        id is checked against every posted price, so a mint without a Pyth feed
        cannot be listed honestly.
      </p>

      {missingMint && (
        <p className="mt-3 rounded-lg border border-[#ffb347]/20 bg-[#ffb347]/5 px-3 py-2 text-[11px] text-[#ffc77a]">
          Paste the mint address you want to use as the market base.
        </p>
      )}
      {alreadyListed && (
        <p className="mt-3 rounded-lg border border-[#ffb347]/20 bg-[#ffb347]/5 px-3 py-2 text-[11px] text-[#ffc77a]">
          A {pair} market already exists. Pick another label or use the existing
          listing.
        </p>
      )}
      {error && (
        <p className="mt-3 rounded-lg border border-[#ff5f7d]/25 bg-[#1a0d12] px-3 py-2 text-[11px] leading-relaxed text-[#ffc2ce]">
          {error}
        </p>
      )}
      {status && !error && (
        <p className="pp-mono mt-3 text-[10.5px] text-[#9ef5be]">{status}</p>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        {connected ? (
          <button
            onClick={onSubmit}
            disabled={!canSubmit}
            className="pp-btn h-10 px-5 text-[12px] disabled:cursor-not-allowed disabled:opacity-40"
          >
            {busy ? status ?? "Working…" : `List ${pair || "market"}`}
          </button>
        ) : (
          <WalletMultiButton className="!h-10 !rounded-xl !bg-[#22f26c] !px-5 !text-[12px] !font-semibold !text-black" />
        )}
        {!useExistingMint && (
          <span className="text-[10.5px] text-white/30">
            ~0.05 SOL rent · paid by you
          </span>
        )}
      </div>

      {result && (
        <div className="mt-4 rounded-xl border border-[#22f26c]/25 bg-[#22f26c]/[0.04] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[10px] uppercase tracking-[0.12em] text-[#5ef2a2]">
              {result.existing ? "already listed" : "market live"}
            </span>
            {priceNote && (
              <span className="text-[10.5px] text-white/45">{priceNote}</span>
            )}
          </div>
          <div className="pp-mono mt-2 break-all text-[11px] text-white/70">
            {result.market}
          </div>
          <div className="mt-3 flex flex-wrap gap-2 text-[11px]">
            <Link
              href={`/app?market=${result.market}`}
              className="rounded-lg border border-[#22f26c]/30 px-3 py-1.5 text-[#9ef5be] hover:bg-[#22f26c]/10"
            >
              Open in terminal →
            </Link>
            <Link
              href={`/liquidity?market=${result.market}`}
              className="rounded-lg border border-white/[0.09] px-3 py-1.5 text-white/60 hover:border-white/25 hover:text-white"
            >
              Provide liquidity
            </Link>
            <a
              href={`https://explorer.solana.com/address/${result.market}?cluster=devnet`}
              target="_blank"
              rel="noreferrer"
              className="rounded-lg border border-white/[0.09] px-3 py-1.5 text-white/60 hover:border-white/25 hover:text-white"
            >
              Explorer ↗
            </a>
          </div>
          {result.createdMint && (
            <p className="pp-mono mt-2 break-all text-[10px] text-white/30">
              base mint {result.baseMint}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
