/**
 * One-time devnet setup: creates the base mint, the SOL-PERP market and writes
 * the resulting addresses to `app/prime-frontend/lib/devnet.json`.
 *
 *   RPC_URL=https://api.devnet.solana.com npx tsx scripts/devnet-setup.ts
 */
import { writeFileSync } from "node:fs";
import { PublicKey } from "@solana/web3.js";
import { getPriceFeedAccountForProgram } from "@pythnetwork/pyth-solana-receiver";
import {
  anchor,
  BN,
  createMint6,
  exists,
  loadEnv,
  loadOrCreateKeypair,
  pda,
  SOL_USD_FEED_ID,
  TOKEN_PROGRAM_ID,
} from "../tests/lib";

const FEED_ID = SOL_USD_FEED_ID;

async function main() {
  const env = loadEnv();
  const { program, connection, payer } = env;

  const config = pda.config();
  if (!(await exists(env, config))) {
    throw new Error(
      `config ${config.toBase58()} missing — run tests/devnet-init.ts first`
    );
  }
  const cfg = await program.account.globalConfig.fetch(config);
  const quoteMint = cfg.vaultMint as PublicKey;

  const baseKp = loadOrCreateKeypair("keys/devnet-base-mint-v2.json");
  const baseMint = (await exists(env, baseKp.publicKey))
    ? baseKp.publicKey
    : await createMint6(env, payer.publicKey, baseKp);

  const feedId = Buffer.from(FEED_ID, "hex");
  const feedAccount = getPriceFeedAccountForProgram(0, feedId);
  const market = pda.market(baseMint, quoteMint);

  console.log("quote mint  :", quoteMint.toBase58());
  console.log("base mint   :", baseMint.toBase58());
  console.log("market      :", market.toBase58());
  console.log("feed account:", feedAccount.toBase58());

  if (await exists(env, market)) {
    console.log("market already initialized");
  } else {
    const sig = await program.methods
      .initializeMarket(
        "SOL-PERP",
        new PublicKey(feedId),
        new BN(0),
        new BN(10_000),
        new BN(1_000), // 10x initial margin
        new BN(500), // 5% maintenance
        baseMint,
        quoteMint,
        new BN(1),
        new BN(1),
        new BN(100_000), // 10x max leverage
        new BN(1_000), // 10% circuit breaker
        new BN(2_000_000_000_000), // $2M open-interest cap
        new BN(250_000_000_000) // $250k per-trader cap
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
    console.log("initialize_market:", sig);
  }

  const out = {
    cluster: "devnet",
    programId: program.programId.toBase58(),
    config: config.toBase58(),
    vault: pda.vault().toBase58(),
    insuranceFund: pda.insuranceFund().toBase58(),
    quoteMint: quoteMint.toBase58(),
    baseMint: baseMint.toBase58(),
    market: market.toBase58(),
    requestQueue: pda.requestQueue(market).toBase58(),
    eventQueue: pda.eventQueue(market).toBase58(),
    bids: pda.bids(market).toBase58(),
    asks: pda.asks(market).toBase58(),
    feedId: FEED_ID,
    feedAccount: feedAccount.toBase58(),
    tokenProgram: TOKEN_PROGRAM_ID.toBase58(),
  };
  writeFileSync(
    "app/prime-frontend/lib/devnet.json",
    JSON.stringify(out, null, 2)
  );
  console.log("\nwrote app/prime-frontend/lib/devnet.json");
  console.log(JSON.stringify(out, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
