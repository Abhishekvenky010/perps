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
  title: "Paradoxical | Order Books for the Long Tail",
  description:
    "A Phoenix-style perpetual futures exchange on Solana. Anyone can create a token and list its perp: majors settle on Pyth, new tokens price off their own order book — creator-seeded quotes, last-trade marks, 2x sandbox leverage. No AMM, no backend, no relayer custody.",
  openGraph: {
    title: "Paradoxical | Order Books for the Long Tail",
    description:
      "On-chain order queue, permissionless matching. Pyth-priced majors, order-book priced long tail. No backend, no relayer custody.",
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
