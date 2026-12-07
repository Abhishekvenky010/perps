/**
 * Minimal `.env` loader for the scripts and bots.
 *
 * Next.js loads `.env` automatically, but plain `tsx` does not. Keeping the
 * parser here means `cp .env.example .env` is enough for every command in the
 * README, without adding a dotenv dependency.
 *
 * Values already present in the environment win, so explicit `RPC_URL=...`
 * overrides still work.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export function loadDotEnv(): void {
  try {
    const root = join(dirname(fileURLToPath(import.meta.url)), "..");
    const path = join(root, ".env");
    if (!existsSync(path)) return;
    for (const raw of readFileSync(path, "utf8").split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq < 1) continue;
      const key = line.slice(0, eq).trim();
      let value = line.slice(eq + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (process.env[key] === undefined) process.env[key] = value;
    }
  } catch {
    // A missing or malformed .env should never break a running bot.
  }
}
