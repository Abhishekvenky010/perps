/**
 * Circular asset badge used wherever a market is named: brand gradient +
 * glyph for known assets, deterministic colour + ticker letters otherwise.
 * Purely presentational — the pair string remains the source of truth.
 */

type AssetStyle = { glyph?: string; from: string; to: string; dark?: boolean };

const KNOWN: Record<string, AssetStyle> = {
  SOL: { glyph: "◎", from: "#9945FF", to: "#14F195" },
  BTC: { glyph: "₿", from: "#F7931A", to: "#FFB347" },
  ETH: { glyph: "Ξ", from: "#627EEA", to: "#9BA8FF" },
  WBTC: { glyph: "₿", from: "#7A5C2E", to: "#F7931A" },
  PYTH: { from: "#2775CA", to: "#5EA8FF" },
  USDC: { from: "#2775CA", to: "#38B6FF" },
};

export function baseSymbol(pairOrSymbol: string): string {
  return pairOrSymbol
    .trim()
    .toUpperCase()
    .replace(/-PERP$/, "")
    .replace(/[^A-Z0-9]/g, "");
}

function styleFor(base: string): AssetStyle & { label: string } {
  const known = KNOWN[base];
  if (known) return { ...known, label: known.glyph ?? base.slice(0, 2) };
  let hash = 0;
  for (const ch of base) hash = (hash * 31 + ch.charCodeAt(0)) % 360;
  return {
    label: base.slice(0, 3) || "?",
    from: `hsl(${hash} 65% 42%)`,
    to: `hsl(${(hash + 45) % 360} 70% 55%)`,
  };
}

export function TokenBadge({
  pair,
  symbol,
  size = 22,
  image,
}: {
  /** Market pair ("SOL-PERP") or bare symbol ("SOL"). */
  pair?: string;
  symbol?: string;
  size?: number;
  /** CoinGecko logo URL; falls back to the gradient glyph when absent. */
  image?: string;
}) {
  const base = baseSymbol(symbol ?? pair ?? "");
  const style = styleFor(base);
  const isGlyph = style.label.length === 1;
  return (
    <span
      aria-hidden
      title={base}
      className="grid shrink-0 place-items-center rounded-full font-bold leading-none text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.25),0_2px_8px_rgba(0,0,0,0.35)] ring-1 ring-white/15"
      style={{
        width: size,
        height: size,
        background: `linear-gradient(135deg, ${style.from}, ${style.to})`,
        fontSize: isGlyph ? size * 0.58 : size * 0.34,
        letterSpacing: isGlyph ? 0 : "0.02em",
      }}
    >
      {image ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={image}
          alt=""
          className="h-full w-full rounded-full object-cover"
          loading="lazy"
        />
      ) : (
        style.label
      )}
    </span>
  );
}
