import type { Metadata } from "next";
import TokenStudio from "@/components/token-studio";

export const metadata: Metadata = {
  title: "Paradoxical — token studio",
  description:
    "Create an SPL token with on-chain metadata, signed by your own wallet. No server keys.",
};

export default function Page() {
  return <TokenStudio />;
}
