/**
 * Pyth price-feed keeper.
 *
 * Pulls the latest signed SOL/USD update from Hermes and writes it into the
 * **stable** Pyth push-oracle price account for that feed:
 *
 *     getPriceFeedAccountAddress(0, SOL_USD_FEED_ID)
 *
 * Unlike one-shot `post_update` accounts, this PDA can be refreshed forever, so
 * the dApp and the keeper can point every instruction at the same address.
 * The account is owned by Pyth's push-oracle program and uses the same
 * `PriceUpdateV2` layout the perp program already consumes.
 *
 *   PYTH_API_KEY=... RPC_URL=https://api.devnet.solana.com npx tsx keeper/pyth-keeper.ts
 *
 * Env:
 *   PYTH_API_KEY   Hermes API key (required)
 *   RPC_URL        cluster RPC (default: devnet)
 *   KEYPAIR        payer/update authority (default: ~/.config/solana/id.json)
 *   FEED_ID        price feed id (default: SOL/USD)
 *   INTERVAL_MS    refresh interval (default: 15000, 0 = run once)
 */
import { setDefaultResultOrder } from "node:dns";
setDefaultResultOrder("ipv4first");
import { Agent, setGlobalDispatcher } from "undici";
setGlobalDispatcher(new Agent({ connect: { family: 4 } }));

import { readFileSync } from "node:fs";
import * as anchor from "@coral-xyz/anchor";
import {
  Connection,
  Keypair,
  Transaction,
  VersionedTransaction,
} from "@solana/web3.js";
import { loadDotEnv } from "../scripts/env";

// Make .env work under plain tsx, matching the rest of the bots.
loadDotEnv();

import { HermesClient } from "@pythnetwork/hermes-client";
import { PythSolanaReceiver } from "@pythnetwork/pyth-solana-receiver";

const RPC_URL = process.env.RPC_URL ?? "https://api.devnet.solana.com";
const KEYPAIR =
  process.env.KEYPAIR ?? `${process.env.HOME}/.config/solana/id.json`;
const FEED_ID =
  process.env.FEED_ID ??
  "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d";
const INTERVAL_MS = Number(process.env.INTERVAL_MS ?? 15_000);
// Every consumer (frontend feed PDA derivation, cranker, liquidator) reads
// shard 0. Posting to any other shard would feed an account nobody reads.
const SHARD_ID = 0;
const API_KEY = process.env.PYTH_API_KEY;

const EXPLORER = (sig: string) =>
  `${RPC_URL.includes("devnet") ? "https://explorer.solana.com/tx/" + sig + "?cluster=devnet" : sig}`;

function loadKeypair(path: string) {
  return Keypair.fromSecretKey(
    Uint8Array.from(JSON.parse(readFileSync(path, "utf8")))
  );
}

function walletFor(kp: Keypair): anchor.Wallet {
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
  } as unknown as anchor.Wallet;
}

async function tick(
  hermes: HermesClient,
  keeper: PythSolanaReceiver,
  feedAccount: anchor.web3.PublicKey,
  feedId: string
) {
  const started = Date.now();
  const update = await hermes.getLatestPriceUpdates([feedId], {
    encoding: "base64",
  });
  const vaas = update.binary.data;
  if (!vaas?.length) throw new Error("Hermes returned no VAA");

  const builder = keeper.newTransactionBuilder({ closeUpdateAccounts: false });
  await builder.addUpdatePriceFeed(vaas, SHARD_ID);
  const txs = await builder.buildVersionedTransactions({
    computeUnitPriceMicroLamports: 100_000,
  });
  const sigs = await keeper.provider.sendAll(txs, { skipPreflight: true });

  const price = await keeper.fetchPriceFeedAccount(SHARD_ID, feedId);
  const raw = price?.priceMessage;
  const human = raw
    ? Number(raw.price) * 10 ** Number(raw.exponent)
    : NaN;
  console.log(
    `[${new Date().toISOString()}] ${feedId.slice(0, 8)}… → $${human.toFixed(
      2
    )}  publish_time=${raw?.publishTime ?? "?"}  ${
      Date.now() - started
    }ms  ${sigs[0]}`
  );
  console.log(`  feed account: ${feedAccount.toBase58()}`);
  console.log(`  ${EXPLORER(sigs[0])}`);
}

async function main() {
  if (!API_KEY) {
    console.error(
      "PYTH_API_KEY is required. Create a free key at https://pyth.network/api-keys"
    );
    process.exit(1);
  }

  const kp = loadKeypair(KEYPAIR);
  const connection = new Connection(RPC_URL, {
    commitment: "confirmed",
    fetch: ((i: any, n: any) =>
      globalThis.fetch(i, {
        ...n,
        signal: AbortSignal.timeout(20_000),
      })) as any,
    // Helius' HTTP endpoint is reachable but its websocket host is not from
    // some networks; fall back to the public devnet websocket for confirms.
    ...(RPC_URL.includes("helius")
      ? { wsEndpoint: "wss://api.devnet.solana.com" }
      : {}),
  });
  const keeper = new PythSolanaReceiver({
    connection,
    wallet: walletFor(kp),
  });
  const hermes = new HermesClient("https://hermes.pyth.network", {
    accessToken: API_KEY,
  });
  const feedAccount = keeper.getPriceFeedAccountAddress(SHARD_ID, FEED_ID);

  console.log("rpc         :", RPC_URL);
  console.log("payer       :", kp.publicKey.toBase58());
  console.log("feed id     :", FEED_ID);
  console.log("feed account:", feedAccount.toBase58());

  // Discover feeds from on-chain markets every cycle: a market listed from
  // the UI after startup gets its price kept fresh without restarting (or
  // hand-spawning) a keeper per feed. Zero feeds (order-book priced) are
  // skipped — there is no Pyth account to post to.
  const { loadEnv } = await import("../tests/lib");
  const discovery = loadEnv();
  for (;;) {
    const feeds = new Set<string>([FEED_ID]);
    try {
      const all = (await discovery.program.account.market.all([
        { dataSize: 417 },
      ])) as any[];
      for (const { account } of all) {
        const hex = Buffer.from(
          (account.oraclePriceFeed as anchor.web3.PublicKey).toBuffer()
        ).toString("hex");
        if (hex !== "0".repeat(64)) feeds.add(hex);
      }
    } catch (e: any) {
      console.error("feed discovery failed:", e?.message ?? e);
    }
    for (const feedId of feeds) {
      try {
        await tick(
          hermes,
          keeper,
          keeper.getPriceFeedAccountAddress(SHARD_ID, feedId),
          feedId
        );
      } catch (e: any) {
        console.error(`update failed for ${feedId.slice(0, 8)}…:`, e?.message ?? e);
      }
    }
    if (INTERVAL_MS <= 0) break;
    await new Promise((r) => setTimeout(r, INTERVAL_MS));
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
