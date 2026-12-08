"use client";

import Link from "next/link";
import { useMemo, useRef, useState } from "react";
import { ImagePlus, Loader2 } from "lucide-react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { WalletButton } from "./wallet-button";
import { Transaction } from "@solana/web3.js";
import {
  URI_MAX,
  buildCreateTokenTransactions,
  buildMetadataUri,
  byteLength,
  fileToImageDataUrl,
  validateDraft,
} from "@/lib/token";
import type { TokenDraft } from "@/lib/token";

type Result = {
  mint: string;
  metadata: string;
  uri: string;
  signatures: string[];
  name: string;
  symbol: string;
  supply: number;
  decimals: number;
};

const explorer = (address: string, suffix = "") =>
  `https://explorer.solana.com/${suffix}address/${address}?cluster=devnet`;

function CopyButton({ value, label = "copy" }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } catch {
          /* clipboard blocked — the value is still selectable */
        }
      }}
      className="rounded-md border border-white/[0.09] px-2 py-1 text-[10px] uppercase tracking-[0.08em] text-white/45 transition-colors hover:border-white/25 hover:text-white/80"
    >
      {copied ? "copied ✓" : label}
    </button>
  );
}

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <label className="block">
      <div className="mb-1.5 flex items-baseline justify-between gap-3">
        <span className="text-[11px] uppercase tracking-[0.08em] text-white/40">
          {label}
        </span>
        {hint && <span className="text-[10px] text-white/25">{hint}</span>}
      </div>
      {children}
    </label>
  );
}

const inputClass =
  "h-10 w-full rounded-lg border border-white/[0.09] bg-black/35 px-3 text-[13px] outline-none placeholder:text-white/20 focus:border-[#22f26c]/40";

export default function TokenStudio() {
  const { connection } = useConnection();
  const { publicKey, connected, signTransaction, signAllTransactions } =
    useWallet();

  const [name, setName] = useState("");
  const [symbol, setSymbol] = useState("");
  const [decimals, setDecimals] = useState("6");
  const [supply, setSupply] = useState("1000000000");
  const [description, setDescription] = useState("");
  const [image, setImage] = useState("");
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // Upload a picked image file: downscale in-browser, POST to the local
  // demo server (/api/upload), and use the returned URL as the metadata
  // image. Paste-an-URL above keeps working for externally hosted images.
  const onPickFile = async (file: File | undefined) => {
    if (!file) return;
    setUploading(true);
    setUploadError(null);
    try {
      const dataUrl = await fileToImageDataUrl(file);
      const res = await fetch("/api/upload", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ dataUrl }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error ?? `upload failed (${res.status})`);
      setImage(body.url as string);
    } catch (e: any) {
      setUploadError(e?.message ?? "image upload failed");
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };
  const [metadataUri, setMetadataUri] = useState("");
  const [revoke, setRevoke] = useState(true);

  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [faucet, setFaucet] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);

  const draft: TokenDraft = useMemo(
    () => ({
      name,
      symbol,
      decimals: Number(decimals),
      supply: Number(supply),
      description,
      image,
      metadataUri,
      revokeMintAuthority: revoke,
    }),
    [name, symbol, decimals, supply, description, image, metadataUri, revoke]
  );

  const uri = useMemo(() => {
    try {
      return buildMetadataUri(draft);
    } catch {
      return "";
    }
  }, [draft]);

  const uriBytes = uri ? byteLength(uri) : 0;
  const invalid = validateDraft(draft);
  const canSubmit =
    connected && !!publicKey && !!signTransaction && !busy && !invalid;

  const onCreate = async () => {
    if (!publicKey || !signTransaction) return;
    setBusy(true);
    setFailure(null);
    setResult(null);
    try {
      setStatus("Building mint + metadata…");
      const built = await buildCreateTokenTransactions(connection, publicKey, draft);

      const { blockhash, lastValidBlockHeight } =
        await connection.getLatestBlockhash("confirmed");
      for (const tx of built.transactions) {
        tx.feePayer = publicKey;
        tx.recentBlockhash = blockhash;
      }
      built.transactions[0].partialSign(built.mint);

      setStatus("Approve both transactions in your wallet…");
      let signed: Transaction[];
      if (signAllTransactions) {
        signed = await signAllTransactions(built.transactions);
      } else {
        signed = [
          await signTransaction(built.transactions[0]),
          await signTransaction(built.transactions[1]),
        ];
      }
      // Some wallets strip unknown partial signatures; re-add the mint signer.
      signed[0].partialSign(built.mint);

      const signatures: string[] = [];
      for (let i = 0; i < signed.length; i++) {
        setStatus(
          i === 0 ? "Creating mint + supply…" : "Writing on-chain metadata…"
        );
        // Each tx gets its own confirm context; on BlockhashNotFound (popup
        // deliberation time, or RPC node skew) freshen the blockhash,
        // re-sign this tx, and resend — instead of failing the whole flow.
        let signature: string | null = null;
        let ctx = { blockhash, lastValidBlockHeight };
        for (let attempt = 0; attempt < 3 && !signature; attempt++) {
          try {
            signature = await connection.sendRawTransaction(
              signed[i].serialize(),
              { maxRetries: 3, skipPreflight: attempt > 0 }
            );
            await connection.confirmTransaction(
              { signature, blockhash: ctx.blockhash, lastValidBlockHeight: ctx.lastValidBlockHeight },
              "confirmed"
            );
          } catch (e: any) {
            if (!/Blockhash not found/i.test(e?.message ?? "") || attempt === 2) {
              throw e;
            }
            ctx = await connection.getLatestBlockhash("confirmed");
            signed[i].recentBlockhash = ctx.blockhash;
            signed[i].signatures = signed[i].signatures.map((sg) => ({
              signature: null,
              publicKey: sg.publicKey,
            }));
            signed[i] = await signTransaction(signed[i]);
            if (i === 0) signed[i].partialSign(built.mint);
          }
        }
        if (!signature) throw new Error("Blockhash not found — please try again");
        signatures.push(signature);
      }

      setResult({
        mint: built.mint.publicKey.toBase58(),
        metadata: built.metadata.toBase58(),
        uri: built.uri,
        signatures,
        name: draft.name.trim(),
        symbol: draft.symbol.trim().toUpperCase(),
        supply: draft.supply,
        decimals: draft.decimals,
      });
      setStatus(null);
    } catch (e: any) {
      setFailure(e?.message ?? "Token creation failed");
      setStatus(null);
    } finally {
      setBusy(false);
    }
  };

  const onFaucet = async () => {
    if (!publicKey) return;
    setFaucet("requesting…");
    try {
      const res = await fetch("/api/faucet", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ wallet: publicKey.toBase58() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? "faucet failed");
      setFaucet(
        `funded: ${data.airdrop ? "1 SOL airdrop" : `${data.sol || 0} SOL`} + ${
          data.amount
        } USDC`
      );
    } catch (e: any) {
      setFaucet(e?.message ?? "faucet failed");
    }
  };

  return (
    <div className="min-h-screen">
      <div className="mx-auto w-full max-w-[1320px] px-4 pb-14 pt-4 sm:px-6">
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
                  token studio
                </span>
              </div>
              <p className="text-[10.5px] text-white/35">
                your wallet · your mint · your metadata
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
              href="/liquidity"
              className="rounded-full border border-white/[0.08] bg-white/[0.02] px-3 py-1.5 text-[11px] text-white/55 transition-colors hover:text-white"
            >
              Liquidity
            </Link>
            <Link
              href="/app"
              className="rounded-full border border-white/[0.08] bg-white/[0.02] px-3 py-1.5 text-[11px] text-white/55 transition-colors hover:text-white"
            >
              Terminal
            </Link>
            <WalletButton className="!h-8 !rounded-full !bg-[#22f26c] !px-3 !text-[11px] !font-semibold !text-black" />
          </div>
        </header>

        <section className="grid gap-8 py-10 lg:grid-cols-[1fr_0.85fr] lg:items-end">
          <div>
            <p className="pp-eyebrow">Permissionless issuance</p>
            <h1 className="pp-display mt-5">
              Launch a token.
              <br />
              <em>Own the metadata.</em>
            </h1>
            <p className="pp-lead mt-5 max-w-[34rem]">
              Create an SPL token signed entirely by your wallet. You become the
              mint authority and the metadata update authority; Paradoxical never
              holds a key and never pays for your rent.
            </p>
          </div>
          <div className="rounded-2xl border border-white/[0.07] bg-white/[0.015] p-5">
            <div className="text-[10px] uppercase tracking-[0.14em] text-white/30">
              what gets created
            </div>
            <ul className="mt-3 space-y-2 text-[12px] leading-relaxed text-white/50">
              <li>· Legacy SPL mint with your chosen decimals</li>
              <li>· Associated token account holding the initial supply</li>
              <li>· Metaplex metadata account (name, symbol, URI)</li>
              <li>· Optional mint-authority revocation for fixed supply</li>
            </ul>
            <p className="mt-3 border-t border-white/[0.06] pt-3 text-[11px] leading-relaxed text-white/35">
              Cost is rent only (~0.02 SOL), paid from your wallet. No backend
              key is involved.
            </p>
          </div>
        </section>

        <div className="grid gap-4 lg:grid-cols-[1.25fr_0.75fr]">
          <div className="pp-card p-5 sm:p-6">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-[15px] font-semibold tracking-tight">
                Token details
              </h2>
              <span className="pp-mono text-[10px] text-white/30">
                devnet · spl-token
              </span>
            </div>

            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <Field label="Name" hint={`${byteLength(name)}/32`}>
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Abhishek Coin"
                  className={inputClass}
                  maxLength={32}
                />
              </Field>
              <Field label="Symbol" hint={`${byteLength(symbol)}/10`}>
                <input
                  value={symbol}
                  onChange={(e) =>
                    setSymbol(
                      e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "")
                    )
                  }
                  placeholder="ABC"
                  className={`${inputClass} pp-mono uppercase`}
                  maxLength={10}
                />
              </Field>
              <Field label="Decimals" hint="0–9">
                <input
                  value={decimals}
                  onChange={(e) =>
                    setDecimals(e.target.value.replace(/[^0-9]/g, ""))
                  }
                  inputMode="numeric"
                  className={`${inputClass} pp-mono`}
                />
              </Field>
              <Field label="Initial supply" hint="minted to you">
                <input
                  value={supply}
                  onChange={(e) =>
                    setSupply(e.target.value.replace(/[^0-9.]/g, ""))
                  }
                  inputMode="decimal"
                  className={`${inputClass} pp-mono`}
                />
              </Field>
            </div>

            <div className="mt-3 grid gap-3">
              <Field label="Description" hint="optional · stored in metadata">
                <input
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="A devnet token created on Paradoxical"
                  className={inputClass}
                />
              </Field>
              <Field label="Image" hint="upload a file or paste a URL">
                <div className="flex items-center gap-2">
                  {image && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={image}
                      alt=""
                      className="h-9 w-9 shrink-0 rounded-full border border-white/10 object-cover"
                    />
                  )}
                  <input
                    value={image}
                    onChange={(e) => setImage(e.target.value)}
                    placeholder="https://…/logo.png"
                    className={inputClass}
                  />
                  <input
                    ref={fileRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="hidden"
                    onChange={(e) => void onPickFile(e.target.files?.[0])}
                  />
                  <button
                    type="button"
                    disabled={uploading}
                    onClick={() => fileRef.current?.click()}
                    className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-xl border border-white/[0.09] bg-white/[0.04] px-3 text-[12px] font-semibold text-white/70 transition-colors hover:border-[#22f26c]/40 hover:text-white disabled:opacity-50"
                  >
                    {uploading ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : (
                      <ImagePlus size={14} />
                    )}
                    {uploading ? "Uploading…" : "Upload"}
                  </button>
                </div>
                {uploadError && (
                  <p className="mt-1.5 text-[11px] text-rose-300">{uploadError}</p>
                )}
              </Field>
              <Field
                label="Metadata URI"
                hint={`overrides the inline JSON · ${uriBytes}/${URI_MAX} bytes`}
              >
                <input
                  value={metadataUri}
                  onChange={(e) => setMetadataUri(e.target.value)}
                  placeholder="ipfs://… or https://…/token.json"
                  className={inputClass}
                />
              </Field>
            </div>

            <label className="mt-4 flex cursor-pointer items-start gap-2.5 rounded-lg border border-white/[0.06] bg-white/[0.015] p-3">
              <input
                type="checkbox"
                checked={revoke}
                onChange={(e) => setRevoke(e.target.checked)}
                className="mt-0.5 accent-[#22f26c]"
              />
              <span>
                <span className="text-[12px] text-white/70">
                  Revoke mint authority
                </span>
                <span className="mt-0.5 block text-[10.5px] leading-relaxed text-white/35">
                  Fixed supply: nobody, including you, can mint more after
                  creation. Leave unchecked to keep an inflation lever.
                </span>
              </span>
            </label>

            {invalid && (name || symbol || Number(supply) > 0) && (
              <p className="mt-3 rounded-lg border border-[#ffb347]/20 bg-[#ffb347]/5 px-3 py-2 text-[11px] leading-relaxed text-[#ffc77a]">
                {invalid}
              </p>
            )}
            {failure && (
              <p className="mt-3 rounded-lg border border-[#ff5f7d]/25 bg-[#1a0d12] px-3 py-2 text-[11px] leading-relaxed text-[#ffc2ce]">
                {failure}
              </p>
            )}

            <div className="mt-5 flex flex-wrap items-center gap-2">
              {connected ? (
                <button
                  onClick={onCreate}
                  disabled={!canSubmit}
                  className="pp-btn h-11 px-5 text-[12.5px] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {busy ? status ?? "Working…" : "Create token"}
                </button>
              ) : (
                <WalletButton className="!h-11 !rounded-xl !bg-[#22f26c] !px-5 !text-[12.5px] !font-semibold !text-black" />
              )}
              <button
                onClick={onFaucet}
                disabled={!publicKey}
                className="rounded-lg border border-white/[0.09] px-3 py-2 text-[11px] text-white/55 transition-colors hover:border-white/25 hover:text-white disabled:opacity-40"
              >
                Get devnet SOL
              </button>
              {faucet && (
                <span className="text-[10.5px] text-white/35">{faucet}</span>
              )}
            </div>
            {status && !failure && (
              <p className="pp-mono mt-2 text-[10.5px] text-[#9ef5be]">
                {status}
              </p>
            )}
          </div>

          <aside className="space-y-3">
            <div className="pp-card p-5">
              <div className="flex items-center justify-between text-[10px] uppercase tracking-[0.12em] text-white/30">
                <span>preview</span>
                <span>spl · metaplex</span>
              </div>
              <div className="mt-4 flex items-center gap-3">
                <div className="flex h-12 w-12 items-center justify-center rounded-full bg-gradient-to-br from-[#22f26c] via-[#0fa34a] to-[#0a2f1c] text-[15px] font-black text-black">
                  {(symbol || "?").slice(0, 2)}
                </div>
                <div className="min-w-0">
                  <div className="truncate text-[15px] font-semibold tracking-tight">
                    {name || "Your token"}
                  </div>
                  <div className="pp-mono text-[11px] text-white/35">
                    ${symbol || "SYMBOL"} · {decimals || "0"} dp
                  </div>
                </div>
              </div>
              <dl className="mt-4 space-y-2 border-t border-white/[0.06] pt-3 text-[11px]">
                <div className="flex justify-between gap-3">
                  <dt className="text-white/35">Supply</dt>
                  <dd className="pp-mono text-white/70">
                    {Number(supply || 0).toLocaleString("en-US")}
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-white/35">Mint authority</dt>
                  <dd className="pp-mono text-white/70">
                    {revoke ? "revoked" : "your wallet"}
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-white/35">Metadata owner</dt>
                  <dd className="pp-mono text-white/70">your wallet</dd>
                </div>
              </dl>
              {image && (
                <p className="mt-3 truncate text-[10px] text-white/25">
                  image: {image}
                </p>
              )}
            </div>

            <div className="rounded-xl border border-white/[0.07] bg-white/[0.015] p-4">
              <div className="text-[10px] uppercase tracking-[0.12em] text-white/30">
                metadata URI
              </div>
              <p className="pp-mono mt-2 max-h-24 overflow-y-auto break-all rounded-lg bg-black/40 p-2.5 text-[10px] leading-relaxed text-white/45">
                {uri || "—"}
              </p>
              <p className="mt-2 text-[10.5px] leading-relaxed text-white/35">
                Name, symbol and URI go on-chain. The URI is capped at{" "}
                {URI_MAX} bytes; the inline data URI embeds the description and
                image URL, so keep them short or paste an IPFS/HTTPS metadata
                URL.
              </p>
            </div>

            <div className="rounded-xl border border-[#ffb347]/15 bg-[#ffb347]/[0.03] p-4">
              <div className="text-[10px] uppercase tracking-[0.12em] text-[#ffb347]">
                perp listing
              </div>
              <p className="mt-2 text-[11px] leading-relaxed text-white/45">
                New tokens without a Pyth feed can still launch in the
                pre-market sandbox. Their price comes from filled limit orders,
                with 2x leverage and a circuit breaker enforced on-chain.
              </p>
              <Link
                href="/markets"
                className="mt-3 inline-block text-[11px] text-[#ffc77a] hover:text-white"
              >
                Open Market Studio →
              </Link>
            </div>
          </aside>
        </div>

        {result && (
          <div className="mt-4 rounded-2xl border border-[#22f26c]/25 bg-[#22f26c]/[0.04] p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-[10px] uppercase tracking-[0.14em] text-[#5ef2a2]">
                  token live on devnet
                </div>
                <h2 className="mt-1 text-[18px] font-semibold tracking-tight">
                  {result.name}{" "}
                  <span className="pp-mono text-[13px] text-white/40">
                    ${result.symbol}
                  </span>
                </h2>
              </div>
              <div className="flex gap-2">
                <Link
                  href={`/markets?mint=${encodeURIComponent(result.mint)}&pair=${encodeURIComponent(`${result.symbol}-PERP`)}`}
                  className="rounded-lg border border-[#ffb347]/30 px-3 py-1.5 text-[11px] text-[#ffc77a] hover:bg-[#ffb347]/10"
                >
                  List perp market →
                </Link>
                <a
                  href={explorer(result.mint)}
                  target="_blank"
                  rel="noreferrer"
                  className="rounded-lg border border-white/[0.09] px-3 py-1.5 text-[11px] text-white/60 hover:border-white/25 hover:text-white"
                >
                  Mint ↗
                </a>
                <a
                  href={explorer(result.metadata)}
                  target="_blank"
                  rel="noreferrer"
                  className="rounded-lg border border-white/[0.09] px-3 py-1.5 text-[11px] text-white/60 hover:border-white/25 hover:text-white"
                >
                  Metadata ↗
                </a>
              </div>
            </div>

            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <div className="rounded-lg border border-white/[0.06] bg-black/25 p-3">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] uppercase tracking-[0.1em] text-white/30">
                    mint
                  </span>
                  <CopyButton value={result.mint} />
                </div>
                <div className="pp-mono mt-1 break-all text-[11px] text-white/75">
                  {result.mint}
                </div>
              </div>
              <div className="rounded-lg border border-white/[0.06] bg-black/25 p-3">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] uppercase tracking-[0.1em] text-white/30">
                    metadata account
                  </span>
                  <CopyButton value={result.metadata} />
                </div>
                <div className="pp-mono mt-1 break-all text-[11px] text-white/75">
                  {result.metadata}
                </div>
              </div>
            </div>

            <div className="mt-3 flex flex-wrap gap-2">
              {result.signatures.map((sig) => (
                <a
                  key={sig}
                  href={explorer(sig, "tx/")}
                  target="_blank"
                  rel="noreferrer"
                  className="pp-mono rounded border border-white/[0.07] px-2 py-1 text-[10px] text-white/40 hover:text-white/80"
                >
                  {sig.slice(0, 10)}…
                </a>
              ))}
              <span className="text-[10.5px] text-white/30">
                {result.supply.toLocaleString("en-US")} {result.symbol} ·{" "}
                {result.decimals} dp · metadata{" "}
                {byteLength(result.uri)}/{URI_MAX} bytes
              </span>
            </div>
          </div>
        )}

        <footer className="mt-10 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-4 text-[10.5px] text-white/30">
          <span>
            signed by your wallet — no server key, no custody, no proxy minting
          </span>
          <span>devnet only · not audited</span>
        </footer>
      </div>
    </div>
  );
}
