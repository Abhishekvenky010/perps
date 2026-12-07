import type { Metadata } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import "./globals.css";
import Providers from "./providers";

const sans = Inter({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const mono = JetBrains_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "perpPrime — perpetual futures, matched on-chain",
  description:
    "A Phoenix-style perpetual futures exchange on Solana. Orders queue on-chain, a permissionless crank matches them, and every fill settles against a Pyth price feed inside the program.",
  openGraph: {
    title: "perpPrime — perpetual futures, matched on-chain",
    description:
      "On-chain order queue, permissionless matching, Pyth-priced settlement. No backend, no relayer custody.",
    type: "website",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <body
        className={`${sans.variable} ${mono.variable} min-h-screen bg-[#08090d] text-[#e9ecf2] antialiased`}
      >
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
