/**
 * One-off devnet migration after adding the Pre-Market Sandbox fields.
 *
 * `Market` gained two u64 fields, so the previous market accounts (401 bytes)
 * no longer deserialize. This script creates fresh markets against the upgraded
 * program and rewrites the address book:
 *
 *   SOL-PERP   : 10x cap, 10% circuit breaker   (major)
 *   PYTH-PERP  : 2x cap,  10% circuit breaker   (pre-market sandbox)
 *
 *   RPC_URL=<helius> npx tsx scripts/migrate-safety.ts
 */
import { PublicKey } from "@solana/web3.js";
import { getPriceFeedAccountForProgram } from "@pythnetwork/pyth-solana-receiver";
import { writeFileSync } from "node:fs";
import {
  anchor,
  BN,
  createMint6,
  exists,
  loadEnv,
  loadOrCreateKeypair,
  pda,
} from "../tests/lib";

const SOL_FEED = "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d";
const PYTH_FEED = "0bbf28e9a841a1cc788f6a361b17ca072d0ea3098a1e5df1c3922d06719579ff";

type Spec = {
  pair: string;
  slug: string;
  feedId: string;
  baseKey: string;
  initialBps: number;
  maintenanceBps: number;
  maxLeverageBps: number;
  circuitBreakerBps: number;
  maxOpenInterest: number;
  maxPositionNotional: number;
};

const SPECS: Spec[] = [
  {
    pair: "SOL-PERP",
    slug: "sol-perp",
    feedId: SOL_FEED,
    baseKey: "keys/devnet-sol-base-v2.json",
    initialBps: 1_000, // 10x
    maintenanceBps: 500,
    maxLeverageBps: 100_000, // 10x
    circuitBreakerBps: 1_000, // 10%
    maxOpenInterest: 2_000_000_000_000, // $2M
    maxPositionNotional: 250_000_000_000, // $250k
  },
  {
    pair: "PYTH-PERP",
    slug: "pyth-perp",
    feedId: PYTH_FEED,
    baseKey: "keys/devnet-pyth-perp-base-v2.json",
    initialBps: 5_000, // 2x
    maintenanceBps: 500,
    maxLeverageBps: 20_000, // 2x
    circuitBreakerBps: 1_000, // 10%
    maxOpenInterest: 250_000_000_000, // $250k
    maxPositionNotional: 25_000_000_000, // $25k
  },
];

async function main() {
  const env = loadEnv();
  const { program, payer } = env;
  const config = pda.config();
  const cfg: any = await program.account.globalConfig.fetch(config);
  const quoteMint = cfg.vaultMint as PublicKey;

  const out: Record<string, any> = {};

  for (const spec of SPECS) {
    const baseKp = loadOrCreateKeypair(spec.baseKey);
    const baseMint = (await exists(env, baseKp.publicKey))
      ? baseKp.publicKey
      : await createMint6(env, payer.publicKey, baseKp);
    const market = pda.market(baseMint, quoteMint);

    const ctx = {
      pair: spec.pair,
      feedId: spec.feedId,
      baseMint: baseMint.toBase58(),
      quoteMint: quoteMint.toBase58(),
      market: market.toBase58(),
      requestQueue: pda.requestQueue(market).toBase58(),
      eventQueue: pda.eventQueue(market).toBase58(),
      bids: pda.bids(market).toBase58(),
      asks: pda.asks(market).toBase58(),
      initialBps: spec.initialBps,
      maintenanceBps: spec.maintenanceBps,
      maxLeverageBps: spec.maxLeverageBps,
      circuitBreakerBps: spec.circuitBreakerBps,
      maxOpenInterest: spec.maxOpenInterest,
      maxPositionNotional: spec.maxPositionNotional,
    };

    console.log(`\n${spec.pair}`);
    console.log("  base  :", baseMint.toBase58());
    console.log("  market:", market.toBase58());
    console.log("  caps  :", `${spec.maxLeverageBps / 10_000}x`, `${spec.circuitBreakerBps} bps`);

    if (await exists(env, market)) {
      console.log("  already initialized");
    } else {
      const sig = await program.methods
        .initializeMarket(
          spec.pair,
          new PublicKey(Buffer.from(spec.feedId, "hex")),
          new BN(0),
          new BN(10_000),
          new BN(spec.initialBps),
          new BN(spec.maintenanceBps),
          baseMint,
          quoteMint,
          new BN(1),
          new BN(1),
          new BN(spec.maxLeverageBps),
          new BN(spec.circuitBreakerBps),
          new BN(spec.maxOpenInterest),
          new BN(spec.maxPositionNotional)
        )
        .accounts({
          signer: payer.publicKey,
          market,
          config,
          baseMint,
          quoteMint,
          requestQueue: pda.requestQueue(market),
          eventQueue: pda.eventQueue(market),
          bids: pda.bids(market),
          asks: pda.asks(market),
          systemProgram: anchor.web3.SystemProgram.programId,
        })
        .rpc();
      console.log("  initialize_market:", sig);
    }

    writeFileSync(`keys/market-${spec.slug}.json`, JSON.stringify(ctx, null, 2));
    out[spec.pair] = ctx;
  }

  const sol = out["SOL-PERP"];
  const feedAccount = getPriceFeedAccountForProgram(
    0,
    Buffer.from(sol.feedId, "hex")
  ).toBase58();

  const devnet = {
    cluster: "devnet",
    programId: program.programId.toBase58(),
    config: config.toBase58(),
    vault: pda.vault().toBase58(),
    insuranceFund: pda.insuranceFund().toBase58(),
    quoteMint: sol.quoteMint,
    baseMint: sol.baseMint,
    market: sol.market,
    requestQueue: sol.requestQueue,
    eventQueue: sol.eventQueue,
    bids: sol.bids,
    asks: sol.asks,
    feedId: sol.feedId,
    feedAccount,
    tokenProgram: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  };
  writeFileSync(
    "app/prime-frontend/lib/devnet.json",
    `${JSON.stringify(devnet, null, 2)}\n`
  );
  console.log("\nwrote app/prime-frontend/lib/devnet.json");
  console.log("feed account:", feedAccount);

  const info = await env.connection.getAccountInfo(new PublicKey(sol.market));
  console.log("market account size:", info?.data.length);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
