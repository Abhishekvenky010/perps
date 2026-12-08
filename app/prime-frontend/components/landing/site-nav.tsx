import Link from "next/link";
import { Github, Zap } from "lucide-react";

export function SiteNav() {
  return (
    <header className="sticky top-0 z-50 border-b border-white/[0.06] bg-[#08090d]/80 backdrop-blur-xl">
      <div className="pp-wrap flex h-[68px] items-center justify-between gap-6">
        <Link href="/" className="flex items-center gap-2.5">
          <span className="grid h-7 w-7 place-items-center rounded-[9px] bg-[#22f26c] text-[15px] font-bold leading-none text-black">
            P
          </span>
          <span className="text-[15px] font-semibold tracking-tight">
            Paradoxical
          </span>
          <span className="ml-1 hidden rounded-full border border-white/10 px-2 py-0.5 text-[10px] uppercase tracking-[0.14em] text-white/40 sm:block">
            devnet
          </span>
        </Link>

        <nav className="hidden items-center gap-7 text-[13.5px] text-white/55 md:flex">
          <a href="#instructions" className="transition-colors hover:text-white">
            Instructions
          </a>
          <a href="#mechanism" className="transition-colors hover:text-white">
            Mechanism
          </a>
          <a href="#safety" className="transition-colors hover:text-white">
            Safety
          </a>
          <a href="#verify" className="transition-colors hover:text-white">
            Verify
          </a>
          <a href="#faq" className="transition-colors hover:text-white">
            FAQ
          </a>
          <Link
            href="/markets"
            className="transition-colors hover:text-white"
          >
            Markets
          </Link>
          <Link
            href="/create"
            className="transition-colors hover:text-white"
          >
            Create
          </Link>
          <Link
            href="/liquidity"
            className="transition-colors hover:text-white"
          >
            Liquidity
          </Link>
          <Link
            href="/control"
            className="flex items-center gap-1.5 transition-colors hover:text-white"
          >
            Control room
            <span className="h-1 w-1 rounded-full bg-[#22f26c]" />
          </Link>
        </nav>

        <div className="flex items-center gap-2.5">
          <a
            href="https://github.com/Abhishekvenky010/perps"
            target="_blank"
            rel="noreferrer"
            className="hidden items-center gap-1.5 text-[13px] text-white/50 transition-colors hover:text-white sm:flex"
          >
            <Github size={15} />
            GitHub
          </a>
          <Link href="/app" className="pp-btn pp-btn-primary pp-btn-sm">
            <Zap size={14} strokeWidth={2.5} />
            Launch terminal
          </Link>
        </div>
      </div>
    </header>
  );
}
