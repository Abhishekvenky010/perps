import { NextResponse } from "next/server";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { randomBytes } from "node:crypto";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Local-demo image hosting for Token Studio uploads.
 *
 * The browser downscales the chosen file and POSTs a small data URL here;
 * we store it under public/uploads and return an absolute URL that goes
 * into the token metadata `image` field. This is a LOCAL demo server
 * convenience (files live on this machine) — production would use IPFS or
 * object storage. Guarded by type/size/rate limits; filenames are random.
 */

const MAX_BYTES = 300_000;
// Serverless hosts (Vercel) have a read-only FS except /tmp; local dev
// stores under ./.uploads so files persist across requests.
const uploadDir = () =>
  process.env.VERCEL
    ? path.join(os.tmpdir(), "paradoxical-uploads")
    : path.join(process.cwd(), ".uploads");
const TYPES: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

const hits = new Map<string, number[]>();
function rateLimited(req: Request, limit: number, windowMs = 60_000): boolean {
  const ip =
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    req.headers.get("x-real-ip") ??
    "local";
  const now = Date.now();
  const arr = (hits.get(ip) ?? []).filter((t) => now - t < windowMs);
  if (arr.length >= limit) return true;
  arr.push(now);
  hits.set(ip, arr);
  return false;
}

export async function POST(req: Request) {
  try {
    if (rateLimited(req, 10)) {
      return NextResponse.json({ error: "upload rate limited" }, { status: 429 });
    }
    const { dataUrl } = (await req.json()) as { dataUrl?: string };
    const m = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(
      dataUrl ?? ""
    );
    if (!m) {
      return NextResponse.json(
        { error: "expected a base64 PNG/JPEG/WebP data URL" },
        { status: 400 }
      );
    }
    const bytes = Buffer.from(m[2], "base64");
    if (!bytes.length || bytes.length > MAX_BYTES) {
      return NextResponse.json(
        { error: `image must be between 1B and ${MAX_BYTES} bytes after resizing` },
        { status: 400 }
      );
    }
    // Magic-byte sanity: PNG/JPEG/WebP signatures.
    const sigOk =
      (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e) ||
      (bytes[0] === 0xff && bytes[1] === 0xd8) ||
      (bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP");
    if (!sigOk) {
      return NextResponse.json({ error: "file is not a valid image" }, { status: 400 });
    }

    const name = `${randomBytes(9).toString("hex")}.${TYPES[m[1]]}`;
    // Served back by app/uploads/[file]/route.ts (public/ additions after
    // build are not served by `next start`).
    const dir = uploadDir();
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, name), bytes);

    const url = new URL(req.url);
    const proto = req.headers.get("x-forwarded-proto") ?? url.protocol.replace(":", "");
    const host = req.headers.get("x-forwarded-host") ?? url.host;
    return NextResponse.json({ url: `${proto}://${host}/uploads/${name}` });
  } catch (e: any) {
    return NextResponse.json(
      { error: e?.message ?? "upload failed" },
      { status: 500 }
    );
  }
}
