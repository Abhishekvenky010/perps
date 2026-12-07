import devnet from "./devnet.json";

// Minimal JSON-RPC reader for the landing page. Deliberately avoids importing
// @solana/web3.js so the marketing page stays a small client bundle: we only
// need two account reads and a token balance.

export const RPC_URL =
  process.env.NEXT_PUBLIC_RPC_URL ?? "https://api.devnet.solana.com";

export const marketMeta = {
  programId: devnet.programId,
  market: devnet.market,
  vault: devnet.vault,
  feedAccount: devnet.feedAccount,
  requestQueue: devnet.requestQueue,
  eventQueue: devnet.eventQueue,
  feedId: devnet.feedId,
  pair: "SOL-PERP",
};

const explorer = (address: string, kind: "address" | "tx" = "address") =>
  `https://explorer.solana.com/${kind}/${address}?cluster=devnet`;

export const explorerUrl = {
  program: explorer(devnet.programId),
  market: explorer(devnet.market),
  vault: explorer(devnet.vault),
  oracle: explorer(devnet.feedAccount),
  queue: explorer(devnet.requestQueue),
};

type RpcResult<T> = { result?: T; error?: { message: string } };

async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  const res = await fetch(RPC_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (!res.ok) throw new Error(`${method}: HTTP ${res.status}`);
  const json = (await res.json()) as RpcResult<T>;
  if (json.error) throw new Error(`${method}: ${json.error.message}`);
  return json.result as T;
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export type Oracle = {
  price: number;
  conf: number;
  publishTime: number;
};

/// Pyth `PriceUpdateV2` layout:
/// disc(8) + write_authority(32) + verification_level(1) + feed_id(32)
/// + price(i64 @73) + conf(u64 @81) + exponent(i32 @89) + publish_time(i64 @93)
export async function getOracle(): Promise<Oracle> {
  const res = await rpc<{ value: { data: [string, string] } | null }>(
    "getAccountInfo",
    [devnet.feedAccount, { encoding: "base64" }]
  );
  if (!res?.value) throw new Error("oracle account not found");

  const bytes = base64ToBytes(res.value.data[0]);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const rawPrice = Number(view.getBigInt64(73, true));
  const rawConf = Number(view.getBigUint64(81, true));
  const exponent = view.getInt32(89, true);
  const publishTime = Number(view.getBigInt64(93, true));
  const scale = 10 ** Math.abs(exponent);

  return {
    price: rawPrice / scale,
    conf: rawConf / scale,
    publishTime,
  };
}

export async function getVaultBalance(): Promise<number> {
  const res = await rpc<{ value: { uiAmount: number | null; amount: string } }>(
    "getTokenAccountBalance",
    [devnet.vault]
  );
  return res?.value?.uiAmount ?? Number(res?.value?.amount ?? 0) / 1_000_000;
}
