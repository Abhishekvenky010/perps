import type { Metadata } from "next";
import ControlRoom from "@/components/control-room";

export const metadata: Metadata = {
  title: "Paradoxical — control room",
  description:
    "Stress-test the exchange's live positions, audit the Pyth attestation, and send the matching or settlement instruction yourself.",
};

export default function Page() {
  return <ControlRoom />;
}
