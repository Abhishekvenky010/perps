"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { PublicKey } from "@solana/web3.js";
import { useWallet } from "@solana/wallet-adapter-react";
import { WalletButton } from "./wallet-button";
import { FEED_CATALOG } from "@/lib/markets";
import { connection } from "@/lib/perp";
import { listMarket } from "@/lib/launch";
import { fetchTokenSymbol, SYMBOL_MAX } from "@/lib/token";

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
  const [bookPriced, setBookPriced] = useState(false);
  // Empty until we know the token: a book-priced listing must not inherit a
  // Pyth pair label like SOL-PERP, which belongs to a different asset.
  const [pair, setPair] = useState("");
  // Set once the user types a label, so the symbol lookup never overwrites it.
  const [pairTouched, setPairTouched] = useState(false);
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

  // Applied first so a deep link handled in the same effect flush (below) wins:
  // effects run in declaration order, and this one would otherwise reset the
  // label of a token opened from the Token Studio to the default Pyth pair.
  useEffect(() => {
    if (bookPriced) return;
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

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const mint = params.get("mint");
    if (mint) {
      const requestedPair = params.get("pair")?.toUpperCase() ?? "";
      setBookPriced(true);
      setMaxLeverage(2);
      setUseExistingMint(true);
      setBaseMint(mint.trim());
      // An explicit pair from the Token Studio wins; otherwise leave it empty
      // and let the on-chain symbol lookup below fill it in.
      if (/^[A-Z0-9][A-Z0-9-]{1,15}$/.test(requestedPair)) {
        setPair(requestedPair);
        setPairTouched(true);
      }
    }
  }, []);

  // Label a book-priced market from the token itself: read the mint's Metaplex
  // symbol and derive `SYMBOL-PERP`. Falls back to leaving the field blank
  // when the mint has no metadata, so a wrong label never ships.
  useEffect(() => {
    if (!bookPriced || pairTouched) return;
    const raw = baseMint.trim();
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(raw)) {
      setPair("");
      return;
    }
    let alive = true;
    fetchTokenSymbol(connection, new PublicKey(raw))
      .then((symbol) => {
        if (!alive || pairTouched) return;
        if (!symbol) {
          setPair("");
          return;
        }
        setPair(`${symbol.slice(0, SYMBOL_MAX).toUpperCase()}-PERP`);
      })
      .catch(() => {
        /* leave the label for the user */
      });
    return () => {
      alive = false;
    };
    // `pairTouched` is intentionally read, not depended on: once true this
    // effect is a no-op and re-running would only fight the user.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookPriced, baseMint, pairTouched]);

  const pickFeed = (id: string) => {
    setBookPriced(false);
    setFeedId(id);
    onSelectFeed?.(id);
    const next = FEED_CATALOG.find((f) => f.id === id);
    if (next) {
      setPair(`${next.symbol}-PERP`);
      setPairTouched(false);
    }
  };

  const pickPriceSource = (book: boolean) => {
    setBookPriced(book);
    if (book) {
      setMaxLeverage(2);
      setFeedId("0".repeat(64));
      setUseExistingMint(true);
      // Do not carry the Pyth feed's label over to a different token; the
      // symbol lookup fills this in once a mint is known.
      setPair("");
      setPairTouched(false);
    } else {
      const first =
        FEED_CATALOG.find((f) => !listedPairs.has(`${f.symbol}-PERP`)) ??
        FEED_CATALOG[0];
      setFeedId(first.id);
      setPair(`${first.symbol}-PERP`);
      setPairTouched(false);
    }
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
          feedId: bookPriced ? "" : feedId,
          bookPriced,
          baseMint: useExistingMint ? baseMint : undefined,
          maxLeverage,
          breakerBps,
        }
      );
      setResult(out);
      setStatus(null);
      onListed?.();

      if (!out.existing) {
        if (bookPriced) {
          setPriceNote(
            "No oracle: seed the first price from the maker desk."
          );
        } else {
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

      <div className="mt-4 grid grid-cols-2 gap-2 rounded-xl bg-white/[0.04] p-1">
        <button
          type="button"
          onClick={() => pickPriceSource(false)}
          className={`rounded-lg py-2.5 text-[12px] font-semibold transition ${
            !bookPriced
              ? "bg-[#22f26c]/15 text-[#5ef2a2] ring-1 ring-[#22f26c]/35"
              : "text-white/40 hover:text-white/70"
          }`}
        >
          Pyth oracle
        </button>
        <button
          type="button"
          onClick={() => pickPriceSource(true)}
          className={`rounded-lg py-2.5 text-[12px] font-semibold transition ${
            bookPriced
              ? "bg-[#ffb347]/15 text-[#ffc77a] ring-1 ring-[#ffb347]/35"
              : "text-white/40 hover:text-white/70"
          }`}
        >
          Order book · new token
        </button>
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        {bookPriced ? (
          <div className="rounded-lg border border-[#ffb347]/20 bg-[#ffb347]/[0.05] px-3 py-2.5 sm:col-span-2">
            <div className="text-[10px] uppercase tracking-[0.12em] text-[#ffc77a]">
              no oracle · sandbox priced
            </div>
            <p className="mt-1 text-[11px] leading-relaxed text-white/45">
              The creator seeds both sides in the maker desk. The first cross
              sets the official mark; every later trade updates it. The
              program forces 2x leverage, keeps the breaker on, and rejects
              market orders — only limit orders can move this book.
            </p>
          </div>
        ) : (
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
        )}

        <label className="block">
          <div className="mb-1.5 flex items-baseline justify-between">
            <span className="text-[11px] uppercase tracking-[0.08em] text-white/40">
              Pair label
            </span>
            <span className="text-[10px] text-white/25">
              {bookPriced && !pair ? "reading token…" : `${pair.length}/16`}
            </span>
          </div>
          <input
            value={pair}
            onChange={(e) => {
              setPairTouched(true);
              setPair(
                e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, "")
              );
            }}
            maxLength={16}
            className={`${inputClass} pp-mono`}
            placeholder={bookPriced ? "ABC-PERP" : "BTC-PERP"}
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
            <>
              <input
                value={baseMint}
                onChange={(e) => setBaseMint(e.target.value.trim())}
                className={`${inputClass} pp-mono`}
                placeholder="mint address from the Token Studio"
              />
              {bookPriced && (
                <p className="mt-1.5 text-[10.5px] text-white/30">
                  The pair label is read from this token&apos;s on-chain
                  metadata. Edit it yourself if the mint has no symbol.
                </p>
              )}
            </>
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
                disabled={bookPriced && cap !== 2}
                className={`h-10 flex-1 rounded-lg border text-[12px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-25 ${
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
        {bookPriced ? (
          <>
            No oracle is stored. The program forces the cap to{" "}
            <span className="pp-mono text-white/55">2x</span> and pauses new
            exposure when a single print would move more than{" "}
            <span className="pp-mono text-white/55">{breakerBps} bps</span>{" "}
            from the last trade within a minute. Liquidations use that last
            traded price, so the creator must quote both sides first.
          </>
        ) : (
          <>
            The program rejects any open above{" "}
            <span className="pp-mono text-white/55">{maxLeverage * 10_000} bps</span>{" "}
            and pauses new exposure on a single-step oracle move over{" "}
            <span className="pp-mono text-white/55">{breakerBps} bps</span>. The
            feed id is checked against every posted price, so a mint without a
            Pyth feed cannot be listed honestly.
          </>
        )}
      </p>

      {missingMint && (
        <p className="mt-3 rounded-lg border border-[#ffb347]/20 bg-[#ffb347]/5 px-3 py-2 text-[11px] text-[#ffc77a]">
          Paste the mint address you want to use as the market base.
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
          <WalletButton className="!h-10 !rounded-xl !bg-[#22f26c] !px-5 !text-[12px] !font-semibold !text-black" />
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
