import Link from "next/link";
import { Bot, FlaskConical, Vault } from "lucide-react";

const pillars = [
  {
    icon: Vault,
    tag: "01 · isolated",
    title: "Isolated margin",
    body: "Every position carries its own collateral. A loss on one market can never reach the rest of your account, and the worst case is bounded by what you posted.",
    points: [
      "Risk capped at the trader's collateral",
      "Per-market positions and open orders",
      "No cross-margin contagion between listings",
    ],
    accent: "#22f26c",
  },
  {
    icon: FlaskConical,
    tag: "02 · sandbox",
    title: "Pre-Market Sandbox",
    body: "Long-tail assets graduate on-chain. A new listing starts with a leverage cap and a circuit breaker stored in the market account, so risk is bounded by protocol parameters, not trust. Tokens with no Pyth feed are forced into this sandbox at listing time.",
    points: [
      "2x leverage cap on new tokens (10x for majors)",
      "Circuit breakers halt new exposure (10% majors, ≤20%/min book-priced)",
      "Cancels and liquidations always remain executable",
    ],
    accent: "#ffb347",
  },
  {
    icon: Bot,
    tag: "03 · keepers",
    title: "Permissionless liquidation",
    body: "Anyone can run the open-source keeper. It watches marks — Pyth or last trade — liquidates unhealthy positions, and settles fills. The protocol pays a fee for the work instead of hiring a privileged operator.",
    points: [
      "Open-source liquidation bot",
      "0.5% penalty, half to the keeper",
      "Insurance fund pays underwater bounties",
    ],
    accent: "#5ea8ff",
  },
];

export function Safety() {
  return (
    <section id="safety" className="pp-wrap py-20">
      <div className="flex flex-wrap items-end justify-between gap-6">
        <div className="max-w-xl">
          <p className="pp-eyebrow">Safety layer</p>
          <h2 className="pp-headline mt-4">
            Permissionless,
            <br />
            <em>not reckless.</em>
          </h2>
        </div>
        <p className="max-w-sm text-[13.5px] leading-relaxed text-white/40">
          The long tail is where perps matter most — and where an unaudited AMM
          is most dangerous. Paradoxical ships a bounded-risk sandbox instead, and
          every guard is enforced by the program.
        </p>
      </div>

      <div className="mt-10 grid gap-3 lg:grid-cols-3">
        {pillars.map((p) => (
          <div
            key={p.title}
            className="pp-card relative flex flex-col p-6"
            style={{ borderTopColor: `${p.accent}55`, borderTopWidth: 1 }}
          >
            <span className="flex items-center gap-2.5">
              <span
                className="grid h-8 w-8 place-items-center rounded-[9px] border"
                style={{
                  color: p.accent,
                  borderColor: `${p.accent}33`,
                  backgroundColor: `${p.accent}0f`,
                }}
              >
                <p.icon size={15} />
              </span>
              <span
                className="text-[10px] uppercase tracking-[0.16em]"
                style={{ color: p.accent }}
              >
                {p.tag}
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
                  className="flex items-start gap-2 text-[12px] leading-relaxed text-white/45"
                >
                  <span
                    className="mt-[6px] h-1 w-1 shrink-0 rounded-full"
                    style={{ background: p.accent }}
                  />
                  {pt}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>

      <div className="mt-6 flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-white/[0.07] bg-white/[0.015] px-5 py-4">
        <p className="text-[12.5px] text-white/45">
          Sandbox limits live in the on-chain{" "}
          <span className="pp-mono text-white/70">Market</span> account. The
          terminal reads them and caps the slider; the program rejects anything
          above the cap.
        </p>
        <Link href="/app" className="pp-btn pp-btn-sm">
          See the caps live
        </Link>
      </div>
    </section>
  );
}
