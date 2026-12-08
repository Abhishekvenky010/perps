import Link from "next/link";
import { Github } from "lucide-react";

export function SiteFooter() {
  return (
    <footer className="border-t border-white/[0.06] bg-[#07080b]">
      <div className="pp-wrap py-12">
        <div className="grid gap-10 md:grid-cols-[1.4fr_1fr_1fr]">
          <div>
            <div className="flex items-center gap-2.5">
              <span className="grid h-7 w-7 place-items-center rounded-[9px] bg-[#22f26c] text-[15px] font-bold leading-none text-black">
                P
              </span>
              <span className="text-[15px] font-semibold tracking-tight">
                Paradoxical
              </span>
            </div>
            <p className="mt-4 max-w-xs text-[12.5px] leading-relaxed text-white/40">
              Paradoxical — order books for the long tail. A Phoenix-style
              perpetual futures exchange on Solana: Pyth-priced majors,
              order-book priced new tokens, no AMM.
            </p>
          </div>

          <div>
            <div className="text-[10px] uppercase tracking-[0.16em] text-white/30">
              Product
            </div>
            <ul className="mt-4 space-y-2.5 text-[13px] text-white/55">
              <li>
                <Link href="/app" className="hover:text-white">
                  Terminal
                </Link>
              </li>
              <li>
                <Link href="/markets" className="hover:text-white">
                  Market studio
                </Link>
              </li>
              <li>
                <Link href="/create" className="hover:text-white">
                  Token studio
                </Link>
              </li>
              <li>
                <Link href="/liquidity" className="hover:text-white">
                  Liquidity
                </Link>
              </li>
              <li>
                <Link href="/control" className="hover:text-white">
                  Control room
                </Link>
              </li>
              <li>
                <a href="#instructions" className="hover:text-white">
                  Instructions
                </a>
              </li>
              <li>
                <a href="#verify" className="hover:text-white">
                  Deployed accounts
                </a>
              </li>
              <li>
                <a href="#faq" className="hover:text-white">
                  FAQ
                </a>
              </li>
            </ul>
          </div>

          <div>
            <div className="text-[10px] uppercase tracking-[0.16em] text-white/30">
              Build
            </div>
            <ul className="mt-4 space-y-2.5 text-[13px] text-white/55">
              <li>
                <a
                  href="https://github.com/Abhishekvenky010/perps"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 hover:text-white"
                >
                  <Github size={13} /> Repository ↗
                </a>
              </li>
              <li>
                <a
                  href="https://explorer.solana.com/address/9wBnuWTYWciY6CMoabA4n5NzNEhDhVCBvXcnxj9ugR1T?cluster=devnet"
                  target="_blank"
                  rel="noreferrer"
                  className="hover:text-white"
                >
                  Program ↗
                </a>
              </li>
              <li>
                <a
                  href="https://pyth.network"
                  target="_blank"
                  rel="noreferrer"
                  className="hover:text-white"
                >
                  Pyth oracle ↗
                </a>
              </li>
            </ul>
          </div>
        </div>

        <div className="mt-12 flex flex-col gap-3 border-t border-white/[0.06] pt-6 text-[11.5px] leading-relaxed text-white/30 md:flex-row md:items-center md:justify-between">
          <span>
            Devnet only. Not audited. Test collateral has no value. Nothing here
            is investment advice.
          </span>
          <span className="pp-mono shrink-0">
            built on Solana · priced by Pyth or the book
          </span>
        </div>
      </div>
    </footer>
  );
}
