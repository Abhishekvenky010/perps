import {
  Connection,
  Keypair,
  PublicKey,
  SYSVAR_RENT_PUBKEY,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import {
  AuthorityType,
  MINT_SIZE,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountInstruction,
  createInitializeMintInstruction,
  createMintToInstruction,
  createSetAuthorityInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";

/**
 * Token Studio: create a legacy SPL mint + Metaplex metadata with the
 * connected wallet as mint/update authority. Everything is signed client-side;
 * the server never sees a key.
 *
 * Metaplex still uses one-byte instruction discriminators, so the metadata
 * instruction is encoded by hand instead of pulling the Umi-based SDK into the
 * bundle. Layout: CreateMetadataAccountV3 (33) + DataV2 + isMutable +
 * collectionDetails.
 */

export const TOKEN_METADATA_PROGRAM_ID = new PublicKey(
  "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s"
);

export const NAME_MAX = 32;
export const SYMBOL_MAX = 10;
export const URI_MAX = 200;

export type TokenDraft = {
  name: string;
  symbol: string;
  decimals: number;
  /** Human units, e.g. 1_000_000. */
  supply: number;
  description?: string;
  image?: string;
  /** Overrides the generated data: URI. Must be <= 200 bytes. */
  metadataUri?: string;
  revokeMintAuthority?: boolean;
};

export const metadataAddress = (mint: PublicKey) =>
  PublicKey.findProgramAddressSync(
    [
      Buffer.from("metadata"),
      TOKEN_METADATA_PROGRAM_ID.toBuffer(),
      mint.toBuffer(),
    ],
    TOKEN_METADATA_PROGRAM_ID
  )[0];

/**
 * On-chain symbol for a mint created in the Token Studio.
 *
 * Metadata is `key: u8, update_authority: 32, mint: 32, name: String,
 * symbol: String, uri: String, ...` where String is a u32 LE length plus
 * bytes. Returns null when the mint has no Metaplex account (a plain SPL mint),
 * so callers can fall back to asking the user for a label.
 */
export async function fetchTokenSymbol(
  connection: Connection,
  mint: PublicKey
): Promise<string | null> {
  try {
    const info = await connection.getAccountInfo(metadataAddress(mint));
    if (!info) return null;
    let offset = 1 + 32 + 32;
    const readString = () => {
      const len = info.data.readUInt32LE(offset);
      offset += 4;
      const value = info.data
        .subarray(offset, offset + len)
        .toString("utf8");
      offset += len;
      return value;
    };
    readString(); // name
    const symbol = readString().replace(/\0/g, "").trim();
    return symbol || null;
  } catch {
    return null;
  }
}

/** Compact JSON metadata, inlined as a data URI when it fits the 200-byte cap. */
export function buildMetadataUri(draft: TokenDraft): string {
  if (draft.metadataUri?.trim()) return draft.metadataUri.trim();
  const json = {
    name: draft.name.trim(),
    symbol: draft.symbol.trim().toUpperCase(),
    ...(draft.description?.trim()
      ? { description: draft.description.trim() }
      : {}),
    ...(draft.image?.trim() ? { image: draft.image.trim() } : {}),
  };
  return `data:application/json;charset=utf-8,${encodeURIComponent(
    JSON.stringify(json)
  )}`;
}

export const byteLength = (value: string) =>
  new TextEncoder().encode(value).length;

/**
 * Browser-only: downscale a picked image file to a small JPEG data URL
 * (max 256px) suitable for the local /api/upload route. Anything larger is
 * shrunk here so the metadata URI stays well under the on-chain cap.
 */
export async function fileToImageDataUrl(file: File): Promise<string> {
  if (!file.type.startsWith("image/")) {
    throw new Error("Please choose an image file (PNG, JPG or WebP)");
  }
  const bitmap = await createImageBitmap(file);
  const max = 256;
  const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Image processing is not available in this browser");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  return canvas.toDataURL("image/jpeg", 0.82);
}

/** Human-readable validation shared by the form and the CLI. */
export function validateDraft(draft: TokenDraft): string | null {
  const name = draft.name.trim();
  const symbol = draft.symbol.trim().toUpperCase();
  if (!name) return "Name is required";
  if (byteLength(name) > NAME_MAX)
    return `Name must be at most ${NAME_MAX} bytes`;
  if (!symbol) return "Symbol is required";
  if (byteLength(symbol) > SYMBOL_MAX)
    return `Symbol must be at most ${SYMBOL_MAX} bytes`;
  if (!/^[A-Z0-9]+$/.test(symbol))
    return "Symbol can only contain letters and digits";
  if (!Number.isInteger(draft.decimals) || draft.decimals < 0 || draft.decimals > 9)
    return "Decimals must be between 0 and 9";
  if (!Number.isFinite(draft.supply) || draft.supply <= 0)
    return "Supply must be greater than zero";
  const baseUnits = draft.supply * 10 ** draft.decimals;
  if (!Number.isSafeInteger(Math.floor(baseUnits)))
    return "Supply × 10^decimals is too large";
  if (draft.image?.trim() && !/^https?:\/\/\S+$/i.test(draft.image.trim()))
    return "Image must be an http(s) URL";
  const uri = buildMetadataUri(draft);
  if (byteLength(uri) > URI_MAX)
    return `Metadata URI is ${byteLength(uri)} bytes; the on-chain limit is ${URI_MAX}. Shorten the description/image URL or provide your own metadata URI.`;
  return null;
}

const str = (value: string) => {
  const bytes = Buffer.from(value, "utf8");
  const len = Buffer.alloc(4);
  len.writeUInt32LE(bytes.length, 0);
  return Buffer.concat([len, bytes]);
};

function createMetadataInstruction(
  metadata: PublicKey,
  mint: PublicKey,
  payer: PublicKey,
  name: string,
  symbol: string,
  uri: string
): TransactionInstruction {
  const data = Buffer.concat([
    Buffer.from([33]), // CreateMetadataAccountV3
    str(name),
    str(symbol),
    str(uri),
    Buffer.from([0, 0]), // seller fee: 0 bps
    Buffer.from([0]), // creators: None
    Buffer.from([0]), // collection: None
    Buffer.from([0]), // uses: None
    Buffer.from([1]), // is_mutable: true
    Buffer.from([0]), // collection_details: None
  ]);

  return new TransactionInstruction({
    programId: TOKEN_METADATA_PROGRAM_ID,
    data,
    keys: [
      { pubkey: metadata, isSigner: false, isWritable: true },
      { pubkey: mint, isSigner: false, isWritable: false },
      // Mint authority (the connected wallet).
      { pubkey: payer, isSigner: true, isWritable: false },
      // Payer / fee payer.
      { pubkey: payer, isSigner: true, isWritable: true },
      // Update authority.
      { pubkey: payer, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
    ],
  });
}

export type BuiltToken = {
  mint: Keypair;
  ata: PublicKey;
  metadata: PublicKey;
  uri: string;
  /** tx 1 creates + funds the mint; tx 2 writes metadata (and optionally revokes). */
  transactions: Transaction[];
};

/**
 * Build (but do not sign or send) the two transactions. The mint keypair must
 * co-sign the first one; the wallet signs both.
 */
export async function buildCreateTokenTransactions(
  connection: Connection,
  payer: PublicKey,
  draft: TokenDraft
): Promise<BuiltToken> {
  const invalid = validateDraft(draft);
  if (invalid) throw new Error(invalid);

  const mint = Keypair.generate();
  const metadata = metadataAddress(mint.publicKey);
  const ata = getAssociatedTokenAddressSync(
    mint.publicKey,
    payer,
    false,
    TOKEN_PROGRAM_ID
  );
  const uri = buildMetadataUri(draft);
  const name = draft.name.trim();
  const symbol = draft.symbol.trim().toUpperCase();
  const baseUnits = Math.floor(draft.supply * 10 ** draft.decimals);
  const rent = await connection.getMinimumBalanceForRentExemption(MINT_SIZE);

  const tx1 = new Transaction().add(
    SystemProgram.createAccount({
      fromPubkey: payer,
      newAccountPubkey: mint.publicKey,
      lamports: rent,
      space: MINT_SIZE,
      programId: TOKEN_PROGRAM_ID,
    }),
    createInitializeMintInstruction(
      mint.publicKey,
      draft.decimals,
      payer,
      payer,
      TOKEN_PROGRAM_ID
    ),
    createAssociatedTokenAccountInstruction(
      payer,
      ata,
      payer,
      mint.publicKey,
      TOKEN_PROGRAM_ID
    ),
    createMintToInstruction(
      mint.publicKey,
      ata,
      payer,
      baseUnits,
      [],
      TOKEN_PROGRAM_ID
    )
  );

  const tx2 = new Transaction().add(
    createMetadataInstruction(metadata, mint.publicKey, payer, name, symbol, uri)
  );
  if (draft.revokeMintAuthority) {
    tx2.add(
      createSetAuthorityInstruction(
        mint.publicKey,
        payer,
        AuthorityType.MintTokens,
        null
      )
    );
  }

  return { mint, ata, metadata, uri, transactions: [tx1, tx2] };
}
