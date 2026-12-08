import type { Metadata } from "next";
import Terminal from "@/components/terminal";

export const metadata: Metadata = {
  title: "Paradoxical — terminal",
  description:
    "Trade SOL-PERP on devnet: isolated margin, Pyth-priced settlement, permissionless cranking.",
};

export default function Page() {
  return <Terminal />;
}
