"use client";

import { TokenBadge } from "./token-badge";

export type SymbolProps = {
  pair?: string;
  isolated?: boolean;
  image?: string;
};

export function Symbol({
  pair = "SOL-PERP",
  isolated = true,
  image,
}: SymbolProps) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <TokenBadge pair={pair} size={22} image={image} />
      <span className="text-[13px] font-semibold tracking-tight text-white/90">
        {pair}
      </span>
      <span className="rounded bg-[#22f26c]/10 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-[0.08em] text-[#22f26c]">
        perp
      </span>
      {isolated && (
        <span className="rounded border border-white/10 px-1.5 py-0.5 text-[9px] uppercase tracking-[0.08em] text-white/35">
          isolated
        </span>
      )}
    </div>
  );
}
