/**
 * Build the Phantom multisig drill page (scripts/multisig-sign/) from
 * scripts/multisig-browser/. Output is generated — gitignored — serve it
 * with any static server, e.g.:
 *   npx tsx scripts/build-multisig-browser.ts
 *   python3 -m http.server 8765 --directory scripts/multisig-sign
 * then open http://localhost:8765 with Phantom (Devnet) installed.
 */
import { copyFileSync, mkdirSync } from "node:fs";
import { build } from "esbuild";

const outdir = "scripts/multisig-sign";
mkdirSync(outdir, { recursive: true });

await build({
  entryPoints: ["scripts/multisig-browser/sign.ts"],
  bundle: true,
  platform: "browser",
  format: "iife",
  outfile: `${outdir}/app.js`,
  target: ["es2020"],
  inject: ["scripts/multisig-browser/polyfill.ts"],
  banner: { js: "window.global = window;" },
});

copyFileSync("scripts/multisig-browser/index.html", `${outdir}/index.html`);
console.log(`built ${outdir}/index.html + app.js`);
console.log("serve: python3 -m http.server 8765 --directory scripts/multisig-sign");
