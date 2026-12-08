import type { Metadata } from "next";
import MarketStudio from "@/components/market-studio";

export const metadata: Metadata = {
  title: "Paradoxical — market studio",
  description:
    "List a perpetual market from any Pyth feed. Sandbox leverage caps and circuit breakers are enforced by the program.",
};

export default function Page() {
  return <MarketStudio />;
}
