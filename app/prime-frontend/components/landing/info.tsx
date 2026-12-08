import Link from "next/link";
import { explorerUrl, marketMeta } from "@/lib/live";
import {
  Activity,
  BadgeCheck,
  Coins,
  Gavel,
  Layers,
  PenLine,
  ShieldCheck,
  TrendingUp,
  Wallet,
  Zap,
} from "lucide-react";

const instructionIcons = [PenLine, Zap, Layers, Coins];

const instructions = [
  {
    name: "place_perp_order",
    tag: "signed by trader",
    body: "Validates the mark — Pyth freshness/confidence on oracle markets, the last trade on book-priced ones — locks isolated margin and appends a request to the on-chain queue.",
  },
  {
    name: "process_request",
    tag: "permissionless",
    body: "A crank pops the oldest request and matches it against the bids and asks stored in the program's own slab.",
  },
  {
    name: "consume_events",
    tag: "permissionless",
    body: "Maker and taker positions are updated together, collateral moves, and the fill is written to the event queue.",
  },
  {
    name: "close_position",
    tag: "signed by trader",
    body: "Marks the position to the current mark (Pyth, or the last traded price on book markets), realises PnL and returns collateral to the trader's available balance.",
  },
];

const primitives = [
  {
    icon: Activity,
    label: "Pricing",
    title: "Pyth where it exists, the book where it doesn't",
    body: "Majors settle on Pyth, verified in-program: account owner, stored feed id, 60-second maximum age, 100 bps confidence band. A token with no feed lists order-book priced instead — the creator seeds both sides and the first cross becomes the official last-trade mark. No AMM anywhere.",
    points: ["push-oracle PDA for majors", "creator-seeded quotes for new tokens", "last trade = mark, enforced on-chain"],
  },
  {
    icon: ShieldCheck,
    label: "Risk",
    title: "Isolated margin, shared vault",
    body: "Each position carries its own collateral, so one trader's loss cannot touch another's margin. PnL moves between collateral accounts at settlement, never between balances the program does not own.",
    points: ["10x majors · 2x sandbox cap", "5% maintenance", "per-position margin"],
  },
  {
    icon: Gavel,
    label: "Liquidation",
    title: "Open to anyone, paid to the caller",
    body: "When equity drops below maintenance, any wallet can liquidate — at the Pyth mark, or at the last traded price on book-priced markets. The penalty is 0.5% of notional; half goes to the keeper, and the insurance fund pays the bounty even when a position is underwater.",
    points: ["0.50% fee", "50% keeper bounty", "insurance-funded bounties"],
  },
];

const links = [
  ["Program", marketMeta.programId, explorerUrl.program],
  ["SOL-PERP market (Pyth, 10x)", marketMeta.market, explorerUrl.market],
  [
    "APP-PERP market (book-priced, 2x)",
    "7o4Qw9aVWptCFsFNrN2AXVHK9osGLAS3tL13E8mURHMM",
    "https://explorer.solana.com/address/7o4Qw9aVWptCFsFNrN2AXVHK9osGLAS3tL13E8mURHMM?cluster=devnet",
  ],
  ["Protocol vault", marketMeta.vault, explorerUrl.vault],
  ["Pyth price account", marketMeta.feedAccount, explorerUrl.oracle],
  ["Request queue", marketMeta.requestQueue, explorerUrl.queue],
] as const;

const faqs = [
  {
    q: "Is this running on mainnet?",
    a: "No. The program, market and collateral mint are all devnet-only, and the test USDC has no value. The same program is cluster-agnostic: initialising it on mainnet only needs a real collateral mint and a funded payer.",
  },
  {
    q: "Who matches my order?",
    a: "A permissionless crank. The UI only ever sends place_perp_order, which appends to the request queue. Any wallet can call process_request and consume_events; the fee payer gets no privileged access to user funds.",
  },
  {
    q: "Where does the price come from?",
    a: "Two modes. Oracle markets read a Pyth push-oracle account refreshed from Hermes; the program re-validates owner, feed id, publish time and confidence on every instruction. Order-book markets (tokens with no feed) price off trades: the creator seeds both sides with limit orders, the first cross becomes the official last-trade mark, and every later fill updates it.",
  },
  {
    q: "Without Pyth or an AMM, how is the price maintained?",
    a: "By the traders themselves. The creator places initial limit orders — for example a Sell at $1.10 and a Buy at $0.90. The moment a trader crosses that spread, a trade happens and becomes the official price. The permissionless cranker matches it on-chain and the liquidator uses that last traded price. No AMM: actual supply and demand. Leverage is capped at 2x and a 20%-per-minute circuit breaker pauses new exposure on wild prints.",
  },
  {
    q: "Can the operator move my funds?",
    a: "The vault is a program-owned token account. Withdrawals only happen through withdraw_collateral, which is signed by the owner and bounded by their own available balance. There is no admin withdrawal path in this build.",
  },
  {
    q: "What happens if my position goes underwater?",
    a: "Below maintenance margin any wallet can liquidate it. The position is closed at the mark — Pyth on oracle markets, the last traded price on book-priced ones — a 0.5% notional penalty is charged, half goes to the keeper (paid from the insurance fund when the position is underwater) and the rest builds the fund.",
  },
  {
    q: "Can another market be added?",
    a: "Yes, without touching the program. initialize_market takes a base mint, a feed (or none, for order-book pricing), margin rates and lot sizes, and derives a fresh market, book and queues. The Market Studio lists from the wallet; bots discover on-chain markets automatically.",
  },
];

function Eyebrow({ children }: { children: React.ReactNode }) {
  return <p className="pp-eyebrow">{children}</p>;
}

export function Instructions() {
  return (
    <section id="instructions" className="pp-wrap py-20">
      <div className="max-w-2xl">
        <Eyebrow>The mechanism</Eyebrow>
        <h2 className="pp-headline mt-4">
          Four instructions. The whole exchange.
        </h2>
        <p className="pp-lead mt-4">
          There is no matching server and no order database. A trade is a queued
          request, a permissionless match, and a settlement event — each one a
          transaction you can inspect.
        </p>
      </div>

      <div className="mt-10 grid gap-3 md:grid-cols-2">
        {instructions.map((ix, i) => (
          <div
            key={ix.name}
            className="pp-card group p-6 transition-colors hover:border-white/15"
          >
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-2.5">
                {(() => {
                  const Icon = instructionIcons[i];
                  return (
                    <span className="grid h-8 w-8 place-items-center rounded-[9px] border border-[#22f26c]/20 bg-[#22f26c]/[0.07] text-[#22f26c]">
                      <Icon size={15} />
                    </span>
                  );
                })()}
                <span className="pp-mono text-[12.5px] text-[#22f26c]">
                  {ix.name}
                </span>
              </span>
              <span className="rounded-full border border-white/10 px-2 py-0.5 text-[10px] uppercase tracking-[0.1em] text-white/40">
                {ix.tag}
              </span>
            </div>
            <p className="mt-4 text-[14px] leading-relaxed text-white/60">
              {ix.body}
            </p>
            <div className="pp-mono mt-6 text-[10.5px] text-white/20">
              0{i + 1}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

export function Primitives() {
  return (
    <section
      id="mechanism"
      className="border-y border-white/[0.06] bg-white/[0.012] py-20"
    >
      <div className="pp-wrap">
        <div className="flex flex-wrap items-end justify-between gap-6">
          <div className="max-w-xl">
            <Eyebrow>Risk engine</Eyebrow>
            <h2 className="pp-headline mt-4">
              Everything a perp needs, none of it off-chain.
            </h2>
          </div>
          <p className="max-w-sm text-[13.5px] leading-relaxed text-white/40">
            Margins, liquidation and settlement all live in the program. A
            keeper can move the process forward, but it cannot decide the
            outcome.
          </p>
        </div>

        <div className="mt-10 grid gap-3 lg:grid-cols-3">
          {primitives.map((p) => (
            <div key={p.label} className="pp-card flex flex-col p-6">
              <span className="flex items-center gap-2.5">
                <span className="grid h-8 w-8 place-items-center rounded-[9px] border border-white/10 bg-white/[0.04] text-[#22f26c]">
                  <p.icon size={15} />
                </span>
                <span className="text-[10px] uppercase tracking-[0.16em] text-white/35">
                  {p.label}
                </span>
              </span>
              <h3 className="mt-3 text-[17px] font-semibold tracking-tight">
                {p.title}
              </h3>
              <p className="mt-3 flex-1 text-[13.5px] leading-relaxed text-white/55">
                {p.body}
              </p>
              <ul className="mt-6 space-y-2 border-t border-white/[0.06] pt-4">
                {p.points.map((pt) => (
                  <li
                    key={pt}
                    className="flex items-center gap-2 text-[12px] text-white/45"
                  >
                    <span className="h-1 w-1 rounded-full bg-[#22f26c]" />
                    {pt}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

export function Verify() {
  return (
    <section id="verify" className="pp-wrap py-20">
      <div className="grid gap-10 lg:grid-cols-[0.9fr_1.1fr]">
        <div>
          <Eyebrow>Proof of work</Eyebrow>
          <h2 className="pp-headline mt-4">Don&apos;t trust the demo.</h2>
          <p className="pp-lead mt-4">
            Every number in the terminal is read from one of these accounts.
            Open them on Explorer, then compare them with the contract in the
            repository.
          </p>
          <div className="mt-7 flex flex-wrap gap-3">
            <Link href="/app" className="pp-btn pp-btn-primary pp-btn-sm">
              Open the terminal
            </Link>
            <a
              href="https://github.com/Abhishekvenky010/perps"
              target="_blank"
              rel="noreferrer"
              className="pp-btn pp-btn-sm"
            >
              Source ↗
            </a>
          </div>
        </div>

        <div className="overflow-hidden rounded-2xl border border-white/[0.08]">
          {links.map(([label, address, href], i) => (
            <a
              key={label}
              href={href}
              target="_blank"
              rel="noreferrer"
              className={`flex items-center justify-between gap-4 px-5 py-4 transition-colors hover:bg-white/[0.03] ${
                i > 0 ? "border-t border-white/[0.06]" : ""
              }`}
            >
              <div className="min-w-0">
                <div className="text-[12px] text-white/45">{label}</div>
                <div className="pp-mono mt-1 truncate text-[12.5px] text-white/85">
                  {address}
                </div>
              </div>
              <span className="shrink-0 text-white/25">↗</span>
            </a>
          ))}
        </div>
      </div>
    </section>
  );
}

export function Steps() {
  const steps = [
    {
      icon: Wallet,
      n: "01",
      title: "Deposit collateral",
      body: "USDC moves from your wallet into the protocol vault. Your user account records available and locked margin.",
    },
    {
      icon: TrendingUp,
      n: "02",
      title: "Place a leveraged order",
      body: "Choose long or short, margin and leverage. The program validates the mark (Pyth or last trade) and locks margin before queueing the request. On a brand-new token, cross the creator's seeded quotes to make the first trade.",
    },
    {
      icon: BadgeCheck,
      n: "03",
      title: "Settlement happens on-chain",
      body: "The crank matches, emits a fill, and updates both sides. Close whenever you like — PnL is realised at the mark, and profits withdraw to your wallet in USDC.",
    },
  ];

  return (
    <section className="border-y border-white/[0.06] bg-white/[0.012] py-20">
      <div className="pp-wrap">
        <div className="max-w-xl">
          <Eyebrow>Lifecycle</Eyebrow>
          <h2 className="pp-headline mt-4">
            From USDC to a settled position.
          </h2>
        </div>
        <div className="mt-10 grid gap-8 md:grid-cols-3">
          {steps.map((s) => (
            <div key={s.n} className="border-t border-white/10 pt-5">
              <div className="flex items-center justify-between">
                <span className="pp-mono text-[11px] text-[#22f26c]">{s.n}</span>
                <span className="grid h-8 w-8 place-items-center rounded-[9px] border border-white/10 bg-white/[0.04] text-white/60">
                  <s.icon size={15} />
                </span>
              </div>
              <h3 className="mt-3 text-[16px] font-semibold">{s.title}</h3>
              <p className="mt-2 text-[13.5px] leading-relaxed text-white/50">
                {s.body}
              </p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

export function Faq() {
  return (
    <section id="faq" className="pp-wrap py-20">
      <div className="grid gap-10 lg:grid-cols-[0.75fr_1.25fr]">
        <div>
          <Eyebrow>Plain answers</Eyebrow>
          <h2 className="pp-headline mt-4">Scope, honestly.</h2>
          <p className="mt-4 text-[13.5px] leading-relaxed text-white/40">
            What this build does, what it deliberately doesn&apos;t, and where
            to look if you want to check.
          </p>
        </div>

        <div className="divide-y divide-white/[0.07] border-y border-white/[0.07]">
          {faqs.map((f) => (
            <details key={f.q} className="group">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-4 py-4 text-[14px] font-medium text-white/85 [&::-webkit-details-marker]:hidden">
                {f.q}
                <span className="text-white/30 transition-transform group-open:rotate-45">
                  +
                </span>
              </summary>
              <p className="pb-5 pr-8 text-[13.5px] leading-relaxed text-white/50">
                {f.a}
              </p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}

export function ClosingCta() {
  return (
    <section className="border-t border-white/[0.06]">
      <div className="pp-wrap flex flex-col items-center gap-6 py-24 text-center">
        <h2 className="pp-display max-w-3xl">
          Trade it. Then <em>verify it.</em>
        </h2>
        <p className="pp-lead max-w-lg">
          The terminal runs on devnet: Pyth-priced majors and order-book
          priced long-tail tokens. Grab test collateral from the faucet and
          settle a real position on-chain.
        </p>
        <Link href="/app" className="pp-btn pp-btn-primary">
          Open the terminal <span aria-hidden>→</span>
        </Link>
      </div>
    </section>
  );
}
