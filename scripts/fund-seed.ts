/**
 * Deposits demo collateral for the seed-market wallets (mm2 + lib-trader)
 * under the currently deployed program. Idempotent enough for demo use:
 * tops each wallet up with 10,000 USDC and deposits 1,000.
 *
 *   npx tsx scripts/fund-seed.ts
 */
import { PublicKey } from "@solana/web3.js";
import {
  anchor,
  atA,
  BN,
  loadEnv,
  loadOrCreateKeypair,
  mint,
  pda,
  TOKEN_PROGRAM_ID,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  usdc,
} from "../tests/lib";

async function main() {
  const env = loadEnv();
  const { program, payer } = env;
  const cfg: any = await program.account.globalConfig.fetch(pda.config());
  const quoteMint = cfg.vaultMint as PublicKey;
  const vault = pda.vault();

  for (const path of ["keys/devnet-mm2.json", "keys/devnet-lib-trader.json"]) {
    const kp = loadOrCreateKeypair(path);
    const ata = await atA(env, quoteMint, kp.publicKey);
    await mint(env, quoteMint, ata, usdc(10_000));
    const userAccount = pda.userAccount(kp.publicKey);

    const acc: any = await program.account.userAccount
      .fetchNullable(userAccount)
      .catch(() => null);
    if (!acc) {
      await program.methods
        .depositCollateral(new BN(usdc(1_000)))
        .accounts({
          owner: kp.publicKey,
          userAccount,
          config: pda.config(),
          vault,
          tokenMint: quoteMint,
          userAta: ata,
          tokenProgram: TOKEN_PROGRAM_ID,
          associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
          systemProgram: anchor.web3.SystemProgram.programId,
        })
        .signers([kp])
        .rpc();
      console.log(`deposited 1,000 USDC for ${kp.publicKey.toBase58()}`);
    } else {
      console.log(`already deposited ${kp.publicKey.toBase58()}`);
    }
    void payer;
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
