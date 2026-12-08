import { setDefaultResultOrder } from "node:dns";
// Node picks the NAT64 AAAA record first on this host and the connection
// fails; force IPv4 so both native fetch and web3.js' bundled node-fetch work.
setDefaultResultOrder("ipv4first");

// undici (Node's global fetch, used by web3.js >=1.95) still races AAAA
// records on some hosts and fails the whole request. Pin the connector to
// IPv4 as well so Helius endpoints are reachable from bots.
import { Agent, setGlobalDispatcher } from "undici";
setGlobalDispatcher(new Agent({ connect: { family: 4 } }));

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { loadDotEnv } from "../scripts/env";
import { nativeFetch } from "./native-fetch";

// Populate RPC_URL / PYTH_API_KEY from .env before the constants below are
// evaluated.
loadDotEnv();
import anchor from "@coral-xyz/anchor";
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
} from "@solana/web3.js";
import {
  createMint,
  getOrCreateAssociatedTokenAccount,
  mintTo,
  TOKEN_PROGRAM_ID,
  ASSOCIATED_TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import idl from "../app/prime-frontend/lib/perp_idl.json";

export const RPC_URL = process.env.RPC_URL ?? "http://127.0.0.1:8899";
export const PROGRAM_ID = new PublicKey((idl as any).address);
export const PYTH_RECEIVER = new PublicKey(
  "rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ"
);
export const SOL_USD_FEED_ID =
  "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d";

export const PRICE_SCALE = 1_000_000_000n;
export const ONE = 1_000_000n;

export const usdc = (n: number) => BigInt(Math.round(n * 1e6));
export const price = (usd: number) => BigInt(Math.round(usd * 1e9));
export const fmtUsd = (v: bigint | number) =>
  (Number(v) / 1e6).toLocaleString(undefined, { maximumFractionDigits: 2 });
export const fmtPrice = (v: bigint | number) =>
  (Number(v) / 1e9).toLocaleString(undefined, { maximumFractionDigits: 2 });

export type Env = {
  connection: Connection;
  provider: anchor.AnchorProvider;
  program: anchor.Program;
  payer: Keypair;
};

export function loadEnv(): Env {
  // Helius' HTTP endpoint is reachable but its websocket host is not from this
  // network; confirm through the public devnet websocket while sending RPC
  // calls to Helius.
  const wsEndpoint = RPC_URL.includes("helius")
    ? "wss://api.devnet.solana.com"
    : undefined;
  const connection = new Connection(RPC_URL, {
    commitment: "confirmed",
    // Never let a stalled RPC socket wedge a bot loop forever. The keeper logs
    // the failure and retries on the next tick.
    fetch: ((input: any, init: any) =>
      nativeFetch(input, {
        ...init,
        signal: AbortSignal.timeout(20_000),
      })) as any,
    ...(wsEndpoint ? { wsEndpoint } : {}),
  });
  const walletPath =
    process.env.ANCHOR_WALLET ??
    `${process.env.HOME}/.config/solana/id.json`;
  const secret = JSON.parse(readFileSync(walletPath, "utf8"));
  const payer = Keypair.fromSecretKey(Uint8Array.from(secret));
  const provider = new anchor.AnchorProvider(
    connection,
    new anchor.Wallet(payer),
    { commitment: "confirmed" }
  );
  anchor.setProvider(provider);
  const program = new anchor.Program(idl as any, provider);
  return { connection, provider, program, payer };
}

export async function fund(
  connection: Connection,
  payer: Keypair,
  to: PublicKey,
  sol = 50
) {
  const tx = new anchor.web3.Transaction().add(
    SystemProgram.transfer({
      fromPubkey: payer.publicKey,
      toPubkey: to,
      lamports: sol * LAMPORTS_PER_SOL,
    })
  );
  await anchor.web3.sendAndConfirmTransaction(connection, tx, [payer]);
}

export async function makeTrader(env: Env, label: string) {
  const kp = Keypair.generate();
  await fund(env.connection, env.payer, kp.publicKey, 20);
  const trader = new anchor.AnchorProvider(
    env.connection,
    new anchor.Wallet(kp),
    { commitment: "confirmed" }
  );
  return { kp, label, provider: trader, program: env.program };
}

export const pda = {
  config: () =>
    PublicKey.findProgramAddressSync([Buffer.from("config")], PROGRAM_ID)[0],
  vault: () =>
    PublicKey.findProgramAddressSync([Buffer.from("vault")], PROGRAM_ID)[0],
  insuranceFund: () =>
    PublicKey.findProgramAddressSync(
      [Buffer.from("insurance_fund")],
      PROGRAM_ID
    )[0],
  market: (base: PublicKey, quote: PublicKey) =>
    PublicKey.findProgramAddressSync(
      [Buffer.from("market"), base.toBuffer(), quote.toBuffer()],
      PROGRAM_ID
    )[0],
  requestQueue: (market: PublicKey) =>
    PublicKey.findProgramAddressSync(
      [Buffer.from("request_queue"), market.toBuffer()],
      PROGRAM_ID
    )[0],
  eventQueue: (market: PublicKey) =>
    PublicKey.findProgramAddressSync(
      [Buffer.from("event_queue"), market.toBuffer()],
      PROGRAM_ID
    )[0],
  bids: (market: PublicKey) =>
    PublicKey.findProgramAddressSync(
      [Buffer.from("bids"), market.toBuffer()],
      PROGRAM_ID
    )[0],
  asks: (market: PublicKey) =>
    PublicKey.findProgramAddressSync(
      [Buffer.from("asks"), market.toBuffer()],
      PROGRAM_ID
    )[0],
  userAccount: (owner: PublicKey) =>
    PublicKey.findProgramAddressSync(
      [Buffer.from("user_account"), owner.toBuffer()],
      PROGRAM_ID
    )[0],
  userPosition: (owner: PublicKey, market: PublicKey) =>
    PublicKey.findProgramAddressSync(
      [Buffer.from("user_position"), owner.toBuffer(), market.toBuffer()],
      PROGRAM_ID
    )[0],
  openOrders: (owner: PublicKey, market: PublicKey) =>
    PublicKey.findProgramAddressSync(
      [Buffer.from("open_orders"), owner.toBuffer(), market.toBuffer()],
      PROGRAM_ID
    )[0],
  priceUpdate: (feedIdHex = SOL_USD_FEED_ID) =>
    PublicKey.findProgramAddressSync(
      [Buffer.from("price_update"), Buffer.from(feedIdHex, "hex")],
      PYTH_RECEIVER
    )[0],
};

/** Borsh layout of `PriceUpdateV2` (pyth-solana-receiver-sdk). */
export function priceUpdateData(opts: {
  price: bigint;
  conf?: bigint;
  exponent?: number;
  publishTime: number;
  feedIdHex?: string;
}): Buffer {
  const feedId = Buffer.from(opts.feedIdHex ?? SOL_USD_FEED_ID, "hex");
  const disc = createHash("sha256")
    .update("account:PriceUpdateV2")
    .digest()
    .subarray(0, 8);

  const buf = Buffer.alloc(134);
  let o = 0;
  disc.copy(buf, o);
  o += 8;
  Buffer.alloc(32).copy(buf, o); // write_authority
  o += 32;
  buf.writeUInt8(1, o); // VerificationLevel::Full
  o += 1;
  feedId.copy(buf, o); // feed_id
  o += 32;
  buf.writeBigInt64LE(BigInt(opts.price), o); // price
  o += 8;
  buf.writeBigUInt64LE(BigInt(opts.conf ?? opts.price / 1000n), o); // conf
  o += 8;
  buf.writeInt32LE(opts.exponent ?? -8, o); // exponent
  o += 4;
  buf.writeBigInt64LE(BigInt(opts.publishTime), o); // publish_time
  o += 8;
  buf.writeBigInt64LE(BigInt(opts.publishTime - 1), o); // prev_publish_time
  o += 8;
  buf.writeBigInt64LE(BigInt(opts.price), o); // ema_price
  o += 8;
  buf.writeBigUInt64LE(BigInt(opts.conf ?? opts.price / 1000n), o); // ema_conf
  o += 8;
  buf.writeBigUInt64LE(0n, o); // posted_slot
  return buf;
}

/**
 * Writes a verified-looking `PriceUpdateV2` into the canonical Pyth receiver
 * PDA using Surfpool's `surfnet_setAccount` cheatcode.
 *
 * On a real cluster this account is produced by the Pyth receiver program after
 * verifying a Wormhole VAA; on the fork we reproduce the exact account layout so
 * the program under test reads the *same* account it would read in production.
 */
export async function setPythPrice(
  priceUsd: number,
  opts: { rpc?: string; conf?: number } = {}
) {
  const rpc = opts.rpc ?? RPC_URL;
  const feedIdHex = SOL_USD_FEED_ID;
  // price with 8 decimals, as Pyth publishes it
  const mantissa = BigInt(Math.round(priceUsd * 1e8));
  const now = Math.floor(Date.now() / 1000);
  const data = priceUpdateData({
    price: mantissa,
    conf: BigInt(Math.round((opts.conf ?? priceUsd / 1000) * 1e8)),
    publishTime: now,
    feedIdHex,
  });

  const res = await fetch(rpc, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "surfnet_setAccount",
      params: [
        pda.priceUpdate(feedIdHex).toBase58(),
        {
          lamports: 10_000_000,
          owner: PYTH_RECEIVER.toBase58(),
          data: data.toString("hex"),
          executable: false,
          rentEpoch: 0,
        },
      ],
    }),
  });
  const json: any = await res.json();
  if (json.error) throw new Error(JSON.stringify(json.error));
  return data;
}

export async function createMint6(
  env: Env,
  authority: PublicKey,
  keypair?: Keypair
) {
  return createMint(env.connection, env.payer, authority, null, 6, keypair);
}

/** Load a keypair from disk, creating + persisting it on first use. */
export function loadOrCreateKeypair(path: string): Keypair {
  if (existsSync(path)) {
    return Keypair.fromSecretKey(
      Uint8Array.from(JSON.parse(readFileSync(path, "utf8")))
    );
  }
  mkdirSync(path.substring(0, path.lastIndexOf("/")), { recursive: true });
  const kp = Keypair.generate();
  writeFileSync(path, JSON.stringify(Array.from(kp.secretKey)));
  return kp;
}

export async function exists(env: Env, key: PublicKey) {
  return (await env.connection.getAccountInfo(key)) !== null;
}

export async function atA(
  env: Env,
  mint: PublicKey,
  owner: PublicKey,
  payer = env.payer
) {
  const ata = await getOrCreateAssociatedTokenAccount(
    env.connection,
    payer,
    mint,
    owner
  );
  return ata.address;
}

export async function mint(env: Env, mintPk: PublicKey, to: PublicKey, amount: bigint) {
  await mintTo(
    env.connection,
    env.payer,
    mintPk,
    to,
    env.payer,
    Number(amount)
  );
}

export const BN = (anchor as any).BN;
export { TOKEN_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID, anchor };

/** Decode a `PriceUpdateV2` account (Pyth receiver or push-oracle layout). */
export function decodePriceUpdate(data: Buffer) {
  const price = data.readBigInt64LE(73);
  const conf = data.readBigUInt64LE(81);
  const exponent = data.readInt32LE(89);
  const publishTime = Number(data.readBigInt64LE(93));
  const scale = 10n ** BigInt(Math.abs(exponent));
  const toHuman = (v: bigint) =>
    exponent < 0 ? Number(v) / Number(scale) : Number(v) * Number(scale);
  return { price: toHuman(price), conf: toHuman(conf), publishTime };
}

export async function fetchPythPrice(
  connection: Connection,
  account: PublicKey
) {
  const info = await connection.getAccountInfo(account);
  if (!info) throw new Error(`price account ${account.toBase58()} not found`);
  return decodePriceUpdate(info.data);
}
