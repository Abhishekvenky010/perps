import { NextResponse } from "next/server";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  Connection,
  Keypair,
  Transaction,
  VersionedTransaction,
} from "@solana/web3.js";
import { setDefaultResultOrder } from "node:dns";
import { Agent, setGlobalDispatcher } from "undici";
import { HermesClient } from "@pythnetwork/hermes-client";
import { PythSolanaReceiver } from "@pythnetwork/pyth-solana-receiver";

// Some hosts resolve hermes.pyth.network / Helius to IPv6 first and hang.
// undici does its own happy-eyeballs resolution, so pin IPv4 explicitly.
setDefaultResultOrder("ipv4first");
setGlobalDispatcher(new Agent({ connect: { family: 4 } }));

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Post one Pyth push-oracle update for a feed, so a market listed from the UI
 * has a live mark immediately. Devnet-only convenience: the payer is the
 * project authority, not the user. Keepers still refresh prices every 15s;
 * this endpoint is the bootstrap for a freshly listed feed.
 */

const SHARD = 0;

function envValue(key: string): string | undefined {
  if (process.env[key]) return process.env[key];
  // `next start` runs with cwd=app/prime-frontend; the Pyth key lives in the
  // monorepo root .env. Read it directly so the demo needs no extra setup.
  for (const file of [
    path.resolve(process.cwd(), "../../.env"),
    path.resolve(process.cwd(), ".env"),
  ]) {
    if (!existsSync(file)) continue;
    const line = readFileSync(file, "utf8")
      .split("\n")
      .find((l) => l.trim().startsWith(`${key}=`));
    if (line) {
      return line
        .slice(line.indexOf("=") + 1)
        .trim()
        .replace(/^["']|["']$/g, "");
    }
  }
  return undefined;
}

function loadAuthority(): Keypair {
  const inline = process.env.WALLET_SECRET_KEY;
  if (inline) return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(inline)));
  const file =
    process.env.WALLET_KEYPAIR ?? `${process.env.HOME}/.config/solana/id.json`;
  return Keypair.fromSecretKey(
    Uint8Array.from(JSON.parse(readFileSync(file, "utf8")))
  );
}

function walletFor(kp: Keypair) {
  const sign = async <T extends Transaction | VersionedTransaction>(tx: T) => {
    if (tx instanceof VersionedTransaction) {
      tx.sign([kp]);
      return tx;
    }
    tx.partialSign(kp);
    return tx;
  };
  return {
    publicKey: kp.publicKey,
    payer: kp,
    signTransaction: sign,
    signAllTransactions: async <T extends Transaction | VersionedTransaction>(
      txs: T[]
    ) => Promise.all(txs.map(sign)),
  } as any;
}


// Cheap in-memory abuse guard: these endpoints spend server SOL/quota, so
// cap calls per IP. Devnet demo traffic is a few clicks; loops are not.
const hits = new Map<string, number[]>();
function rateLimited(req: Request, limit: number, windowMs = 60_000): boolean {
  const ip =
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    req.headers.get("x-real-ip") ??
    "local";
  const now = Date.now();
  const arr = (hits.get(ip) ?? []).filter((t) => now - t < windowMs);
  if (arr.length >= limit) return true;
  arr.push(now);
  hits.set(ip, arr);
  return false;
}

export async function POST(req: Request) {
  try {
    if (rateLimited(req, 10)) {
      return NextResponse.json(
        { error: "price bootstrap rate limit — try again in a minute" },
        { status: 429 }
      );
    }
    const { feedId } = await req.json();
    if (typeof feedId !== "string" || !/^[0-9a-fA-F]{64}$/.test(feedId)) {
      return NextResponse.json(
        { error: "feedId must be 64 hex characters" },
        { status: 400 }
      );
    }

    const apiKey = envValue("PYTH_API_KEY");
    if (!apiKey) {
      return NextResponse.json(
        { error: "PYTH_API_KEY is not configured on this deployment" },
        { status: 503 }
      );
    }

    const rpc =
      process.env.FAUCET_RPC_URL ??
      process.env.NEXT_PUBLIC_RPC_URL ??
      "https://api.devnet.solana.com";
    const connection = new Connection(rpc, {
      commitment: "confirmed",
      ...(rpc.includes("helius")
        ? { wsEndpoint: "wss://api.devnet.solana.com" }
        : {}),
    });
    const keeper = new PythSolanaReceiver({
      connection,
      wallet: walletFor(loadAuthority()),
    });
    const hermes = new HermesClient("https://hermes.pyth.network", {
      accessToken: apiKey,
    });

    const update = await hermes
      .getLatestPriceUpdates([feedId], { encoding: "base64" })
      .catch((e: any) => {
        throw new Error(
          `Hermes request failed: ${e?.cause?.message ?? e?.message ?? e}`
        );
      });
    const vaas = update.binary?.data ?? [];
    if (!vaas.length) {
      return NextResponse.json(
        { error: "Hermes returned no price update for that feed" },
        { status: 502 }
      );
    }

    const builder = keeper.newTransactionBuilder({
      closeUpdateAccounts: false,
    });
    await builder.addUpdatePriceFeed(vaas, SHARD);
    const txs = await builder.buildVersionedTransactions({
      computeUnitPriceMicroLamports: 100_000,
    });
    const signatures = await keeper.provider.sendAll(txs, {
      skipPreflight: true,
    });

    const parsed = update.parsed?.[0]?.price;
    const price = parsed
      ? Number(parsed.price) * 10 ** Number(parsed.expo)
      : undefined;

    return NextResponse.json({
      feedId,
      feedAccount: keeper.getPriceFeedAccountAddress(SHARD, feedId).toBase58(),
      signatures,
      price: price !== undefined ? price.toFixed(6) : undefined,
      publishTime: parsed?.publish_time,
    });
  } catch (e: any) {
    console.error("[price] failed", e);
    return NextResponse.json(
      {
        error:
          `${e?.message ?? "price update failed"}` +
          (e?.cause?.message ? ` (${e.cause.message})` : ""),
      },
      { status: 500 }
    );
  }
}
