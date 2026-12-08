import { NextResponse } from "next/server";
import { readFileSync } from "node:fs";
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
} from "@solana/web3.js";
import { getOrCreateAssociatedTokenAccount, mintTo } from "@solana/spl-token";
import devnet from "@/lib/devnet.json";

// Devnet-only faucet. The mint authority lives on the server; never do this on
// mainnet. Judges can grab test collateral with one click.
// Server-side minting. Keep this on the public devnet RPC: some Node setups
// cannot reach the Helius host, and both endpoints are the same cluster.
const RPC = process.env.FAUCET_RPC_URL ?? "https://api.devnet.solana.com";
const DROP = 10_000 * 1_000_000; // 10,000 USDC (6 dp)

function loadAuthority() {
  // Hosted deployments have no home-directory key file, so allow the JSON
  // secret array to come from the environment. This is a devnet mint authority
  // with no mainnet value.
  const inline = process.env.WALLET_SECRET_KEY;
  if (inline) return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(inline)));
  const path =
    process.env.WALLET_KEYPAIR ?? `${process.env.HOME}/.config/solana/id.json`;
  return Keypair.fromSecretKey(
    Uint8Array.from(JSON.parse(readFileSync(path, "utf8")))
  );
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
    if (rateLimited(req, 5)) {
      return NextResponse.json(
        { error: "faucet rate limit — try again in a minute" },
        { status: 429 }
      );
    }
    const { wallet } = await req.json();
    if (!wallet) {
      return NextResponse.json({ error: "wallet required" }, { status: 400 });
    }
    let owner: PublicKey;
    try {
      owner = new PublicKey(wallet);
    } catch {
      return NextResponse.json(
        { error: "wallet must be a valid public key" },
        { status: 400 }
      );
    }
    const connection = new Connection(RPC, "confirmed");
    const authority = loadAuthority();
    const mint = new PublicKey(devnet.quoteMint);

    // Top up SOL for fees if the wallet is empty. The public devnet airdrop is
    // heavily rate limited, so fall back to a small transfer from the faucet
    // authority. Without this a fresh judge wallet can receive USDC but cannot
    // pay the deposit transaction fee.
    let airdrop = 0;
    let solSent = 0;
    try {
      const balance = await connection.getBalance(owner);
      if (balance < 0.05 * LAMPORTS_PER_SOL) {
        try {
          const sig = await connection.requestAirdrop(owner, LAMPORTS_PER_SOL);
          await connection.confirmTransaction(sig, "confirmed");
          airdrop = 1;
        } catch {
          // Rate limited — use the server-funded top-up below.
        }
        if ((await connection.getBalance(owner)) < 0.02 * LAMPORTS_PER_SOL) {
          const tx = new Transaction().add(
            SystemProgram.transfer({
              fromPubkey: authority.publicKey,
              toPubkey: owner,
              lamports: 0.02 * LAMPORTS_PER_SOL,
            })
          );
          await connection.sendTransaction(tx, [authority]);
          solSent = 0.02;
        }
      }
    } catch {
      // Never block the USDC drop because the SOL top-up failed.
    }

    const ata = await getOrCreateAssociatedTokenAccount(
      connection,
      authority,
      mint,
      owner
    );
    const sig = await mintTo(
      connection,
      authority,
      mint,
      ata.address,
      authority,
      DROP
    );

    return NextResponse.json({
      ok: true,
      sig,
      amount: DROP / 1_000_000,
      airdrop,
      sol: solSent,
      ata: ata.address.toBase58(),
    });
  } catch (e: any) {
    return NextResponse.json(
      { error: e?.message ?? "faucet failed" },
      { status: 500 }
    );
  }
}
