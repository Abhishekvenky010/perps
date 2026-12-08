import { NextResponse } from "next/server";
import { readFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Serves Token Studio uploads stored by /api/upload. (Files dropped into
 * public/ after `next build` are not served in production, hence a route.)
 * Filenames are server-generated random hex — validated strictly here.
 */

const TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
};
const UPLOAD_DIR = process.env.VERCEL
  ? path.join(os.tmpdir(), "paradoxical-uploads")
  : path.join(process.cwd(), ".uploads");

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ file: string }> }
) {
  const { file } = await params;
  if (!/^[a-f0-9]{16,32}\.(png|jpg|webp)$/.test(file)) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
  const ext = file.split(".").pop() ?? "";
  try {
    const data = await readFile(path.join(UPLOAD_DIR, file));
    return new NextResponse(new Uint8Array(data), {
      headers: {
        "content-type": TYPES[ext] ?? "application/octet-stream",
        "cache-control": "public, max-age=31536000, immutable",
      },
    });
  } catch {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
}
