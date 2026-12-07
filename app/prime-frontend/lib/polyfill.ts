"use client";

// Solana's JS stack assumes a few Node globals. Browsers don't have them, and
// Next doesn't polyfill by default, so install them before anything else loads.
import { Buffer } from "buffer";

declare global {
  var Buffer: typeof import("buffer").Buffer;
}

if (typeof globalThis.Buffer === "undefined") {
  globalThis.Buffer = Buffer;
}
if (typeof (globalThis as any).global === "undefined") {
  (globalThis as any).global = globalThis;
}

export {};
