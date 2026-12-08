import type { Metadata } from "next";
import { Suspense } from "react";
import LiquidityPanel from "@/components/liquidity-panel";

export const metadata: Metadata = {
  title: "Paradoxical — liquidity",
  description:
    "Quote both sides of a Paradoxical market with your own wallet. Limit orders, isolated margin, no AMM.",
};

export default function Page() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-[1220px] px-6 py-16 text-[12px] text-white/40">
          Loading maker desk…
        </div>
      }
    >
      <LiquidityPanel />
    </Suspense>
  );
}
