/**
 * Permissionless market listing.
 *
 * Creates a base mint if needed, then initializes a perp market from a Pyth
 * feed. No admin key is involved: `initialize_market` only needs the config
 * account and the quote mint.
 *
 *   PAIR=PYTH-PERP FEED_ID=0bbf... npx tsx scripts/launch-market.ts
 *
 * Env:
 *   PAIR          market label (default PYTH-PERP)
 *   FEED_ID       Pyth feed id (default PYTH/USD)
 *   BOOK_PRICED=1 list with no oracle (zero feed): the order book is the mark,
 *                 capped at 2x with a 1-20% breaker enforced on-chain
 *   BASE_KEY      keypair file for the synthetic base mint
 *   BASE_MINT     existing base mint pubkey (e.g. one made in /create);
 *                 takes precedence over BASE_KEY and does not need a keypair
 *   INITIAL_BPS   initial margin, bps (default 5000 = 2x sandbox)
 *   MAINT_BPS     maintenance margin, bps (default 500 = 5%)
 *   MAX_LEV_BPS   sandbox leverage cap (default 20000 = 2x)
 *   BREAKER_BPS   max price move per step (default 1000 = 10%)
 *   MAX_OI_USD    open-interest cap in USDC (default 1,000,000)
 *   MAX_POS_USD   per-trader notional cap in USDC (default 100,000)
 */
import { PublicKey } from "@solana/web3.js";
import { writeFileSync } from "node:fs";
import {
  anchor,
  BN,
  createMint6,
  exists,
  loadEnv,
  loadOrCreateKeypair,
  pda,
  TOKEN_PROGRAM_ID,
} from "../tests/lib";

const PYTH_USD_FEED_ID =
  "0bbf28e9a841a1cc788f6a361b17ca072d0ea3098a1e5df1c3922d06719579ff";

const PAIR = process.env.PAIR ?? "PYTH-PERP";
const BOOK_PRICED = process.env.BOOK_PRICED === "1";
const FEED_ID = BOOK_PRICED
  ? "0".repeat(64)
  : (process.env.FEED_ID ?? PYTH_USD_FEED_ID);
if (BOOK_PRICED) {
  if (BigInt(process.env.MAX_LEV_BPS ?? "20000") > 20_000n) {
    throw new Error("book-priced markets are capped at 2x (MAX_LEV_BPS<=20000)");
  }
  const breaker = BigInt(process.env.BREAKER_BPS ?? "1000");
  if (breaker <= 0n || breaker > 2_000n) {
    throw new Error("book-priced breaker must be 1-2000 bps");
  }
}
const INITIAL_BPS = BigInt(process.env.INITIAL_BPS ?? "5000");
const MAINT_BPS = BigInt(process.env.MAINT_BPS ?? "500");
const MAX_LEV_BPS = BigInt(process.env.MAX_LEV_BPS ?? "20000");
const BREAKER_BPS = BigInt(process.env.BREAKER_BPS ?? "1000");
// On-chain caps are quote units (6 decimals). Book-priced listings have a
// tighter hard ceiling on-chain, so default to it.
const defaultOiUsd = BOOK_PRICED ? 250_000n : 1_000_000n;
const defaultPosUsd = BOOK_PRICED ? 25_000n : 100_000n;
const MAX_OI = BigInt(process.env.MAX_OI_USD ?? defaultOiUsd.toString()) * 1_000_000n;
const MAX_POS = BigInt(process.env.MAX_POS_USD ?? defaultPosUsd.toString()) * 1_000_000n;
const slug = PAIR.toLowerCase().replace(/[^a-z0-9]+/g, "-");
const BASE_KEY = process.env.BASE_KEY ?? `keys/devnet-${slug}-base.json`;
const BASE_MINT = process.env.BASE_MINT;

async function main() {
  const env = loadEnv();
  const { connection, payer, program } = env;

  const config = pda.config();
  const cfg = await program.account.globalConfig.fetch(config);
  const quoteMint = cfg.vaultMint as PublicKey;

  const baseKp = BASE_MINT ? null : loadOrCreateKeypair(BASE_KEY);
  const baseMint = BASE_MINT
    ? new PublicKey(BASE_MINT)
    : (await exists(env, baseKp!.publicKey))
      ? baseKp!.publicKey
      : await createMint6(env, payer.publicKey, baseKp!);
  if (!(await connection.getAccountInfo(baseMint))) {
    throw new Error(`base mint ${baseMint.toBase58()} does not exist`);
  }

  const market = pda.market(baseMint, quoteMint);
  const ctx = {
    pair: PAIR,
    feedId: FEED_ID,
    bookPriced: BOOK_PRICED,
    baseMint: baseMint.toBase58(),
    quoteMint: quoteMint.toBase58(),
    market: market.toBase58(),
    requestQueue: pda.requestQueue(market).toBase58(),
    eventQueue: pda.eventQueue(market).toBase58(),
    bids: pda.bids(market).toBase58(),
    asks: pda.asks(market).toBase58(),
    initialBps: Number(INITIAL_BPS),
    maintenanceBps: Number(MAINT_BPS),
    maxLeverageBps: Number(MAX_LEV_BPS),
    circuitBreakerBps: Number(BREAKER_BPS),
  };

  console.log("base mint :", baseMint.toBase58());
  console.log("market    :", market.toBase58());

  if (await exists(env, market)) {
    console.log("market already initialized");
  } else {
    const sig = await program.methods
      .initializeMarket(
        PAIR,
        new PublicKey(Buffer.from(FEED_ID, "hex")),
        new BN(0),
        new BN(10_000),
        new BN(INITIAL_BPS.toString()),
        new BN(MAINT_BPS.toString()),
        baseMint,
        quoteMint,
        new BN(1),
        new BN(1),
        new BN(MAX_LEV_BPS.toString()),
        new BN(BREAKER_BPS.toString()),
        new BN(MAX_OI.toString()),
        new BN(MAX_POS.toString())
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

  writeFileSync(`keys/market-${slug}.json`, JSON.stringify(ctx, null, 2));
  console.log(JSON.stringify(ctx, null, 2));
  console.log(`\nwrote keys/market-${slug}.json`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
