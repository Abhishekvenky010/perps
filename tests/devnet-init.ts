/**
 * Devnet smoke test: proves the deployed program is live and can create its
 * global config + shared vault. No oracle needed.
 *
 *   RPC_URL="https://devnet.helius-rpc.com/?api-key=..." npx tsx tests/devnet-init.ts
 */
import { PublicKey } from "@solana/web3.js";
import { getAccount } from "@solana/spl-token";
import {
  anchor,
  loadEnv,
  loadOrCreateKeypair,
  createMint6,
  pda,
  TOKEN_PROGRAM_ID,
  fmtUsd,
} from "./lib";

const main = async () => {
  const env = loadEnv();
  const { program, connection, payer } = env;
  console.log("rpc     :", connection.rpcEndpoint.replace(/api-key=.*/, "api-key=***"));
  console.log("payer   :", payer.publicKey.toBase58());
  console.log("program :", program.programId.toBase58());

  const mintKp = loadOrCreateKeypair("keys/devnet-quote-mint.json");
  const info = await connection.getAccountInfo(mintKp.publicKey);
  const quoteMint = info
    ? mintKp.publicKey
    : await createMint6(env, payer.publicKey, mintKp);
  console.log("quote mint:", quoteMint.toBase58());

  const config = pda.config();
  const vault = pda.vault();
  const insuranceFund = pda.insuranceFund();

  if (await connection.getAccountInfo(config)) {
    console.log("already initialized");
  } else {
    const sig = await program.methods
      .initialize(1, 50, 6)
      .accounts({
        payer: payer.publicKey,
        globalConfig: config,
        vault,
        insuranceFund,
        vaultMint: quoteMint,
        tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: anchor.web3.SystemProgram.programId,
      })
      .rpc();
    console.log("initialize sig:", sig);
  }

  const cfg = await program.account.globalConfig.fetch(config);
  const vaultAcc = await getAccount(connection, vault);
  const ins = await getAccount(connection, insuranceFund);
  console.log("config         :", config.toBase58());
  console.log("vault          :", vault.toBase58(), `${fmtUsd(vaultAcc.amount)} quote`);
  console.log("insurance fund :", insuranceFund.toBase58(), `${fmtUsd(ins.amount)} quote`);
  console.log("vault mint     :", cfg.vaultMint.toBase58());
  console.log("\n\x1b[32m✔ devnet program live\x1b[0m");
};

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
