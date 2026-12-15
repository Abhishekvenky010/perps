import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { CG_BASES } from "./cg-catalog";

/**
 * Server-side helpers for the CoinGecko routes.
 *
 * The API key stays in the server runtime (or local .env files in dev) and is
 * never serialized into a response. All upstream calls get a timeout and try
 * the Demo host first, then the Pro host, because the configured key can be
 * either kind.
 */

export function envValue(key: string): string | undefined {
  if (process.env[key]) return process.env[key];
  for (const file of [
    path.resolve(process.cwd(), "../../.env"),
    path.resolve(process.cwd(), ".env"),
  ]) {
    if (!existsSync(file)) continue;
    const line = readFileSync(file, "utf8")
      .split("\n")
      .find((l) => l.trim().startsWith(`${key}=`));
    if (line) {
      return line
        .slice(line.indexOf("=") + 1)
        .trim()
        .replace(/^["']|["']$/g, "");
    }
  }
  return undefined;
}

export async function cgFetch<T>(
  pathWithQuery: string,
  apiKey: string
): Promise<T> {
  let lastError = "";
  for (const [base, header] of CG_BASES) {
    const res = await fetch(`${base}${pathWithQuery}`, {
      headers: { [header]: apiKey, accept: "application/json" },
      signal: AbortSignal.timeout(20_000),
      cache: "no-store",
    });
    if (!res.ok) {
      lastError = `CoinGecko HTTP ${res.status}`;
      continue;
    }
    const body = await res.json();
    const err = (body as any)?.status?.error_message;
    if (err) {
      lastError = err;
      continue;
    }
    return body as T;
  }
  throw new Error(lastError || "CoinGecko request failed");
}

/** Shared in-memory sliding-window limiter keyed by route scope + client IP. */
const hits = new Map<string, number[]>();

export function rateLimited(
  scope: string,
  req: Request,
  limit = 30,
  windowMs = 60_000
): boolean {
  const ip =
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    req.headers.get("x-real-ip") ??
    "local";
  const key = `${scope}:${ip}`;
  const now = Date.now();
  const arr = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  if (arr.length >= limit) return true;
  arr.push(now);
  hits.set(key, arr);
  return false;
}

/** Small TTL cache. CoinGecko demo limits are tight; responses are shared. */
export function createTtlCache<T>() {
  const cache = new Map<string, { at: number; data: T }>();
  return {
    get(key: string, ttlMs: number): T | undefined {
      const hit = cache.get(key);
      return hit && Date.now() - hit.at < ttlMs ? hit.data : undefined;
    },
    set(key: string, data: T) {
      cache.set(key, { at: Date.now(), data });
    },
  };
}

/** Round a numeric field to a sane precision or return null when absent. */
export function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}
