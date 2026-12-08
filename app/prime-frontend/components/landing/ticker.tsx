"use client";

import { useEffect, useState } from "react";
import { PAIR } from "@/lib/perp";
import { getOracle, getVaultBalance } from "@/lib/live";

const fmt = (n: number, d = 2) =>
  n.toLocaleString("en-US", {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  });

type Item = { label: string; value: string; tone?: "up" | "down" | "muted" };

function Row({ items }: { items: Item[] }) {
  return (
    <div className="flex shrink-0 items-center">
      {items.map((it) => (
        <span
          key={`${it.label}-${it.value}`}
          className="flex items-center gap-2 whitespace-nowrap px-6 text-[12px]"
        >
          <span className="text-white/40">{it.label}</span>
          <span
            className={`pp-mono ${
              it.tone === "up"
                ? "text-[#2ee6a8]"
                : it.tone === "down"
                ? "text-[#ff5f7d]"
                : it.tone === "muted"
                ? "text-white/45"
                : "text-white/85"
            }`}
          >
            {it.value}
          </span>
          <span className="ml-4 text-white/12">·</span>
        </span>
      ))}
    </div>
  );
}

export function Ticker() {
  const [price, setPrice] = useState<number | null>(null);
  const [age, setAge] = useState<number | null>(null);
  const [vault, setVault] = useState<number | null>(null);

  useEffect(() => {
    let alive = true;
    const run = async () => {
      try {
        const o = await getOracle();
        if (!alive) return;
        setPrice(o.price);
        setAge(Math.max(0, Math.floor(Date.now() / 1000) - o.publishTime));
      } catch {
        /* keep last */
      }
      try {
        const v = await getVaultBalance();
        if (alive) setVault(v);
      } catch {
        /* ignore */
      }
    };
    run();
    const id = setInterval(run, 15_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  const items: Item[] = [
    {
      label: PAIR,
      value: price === null ? "—" : `$${fmt(price)}`,
      tone: price === null ? "muted" : undefined,
    },
    { label: "collateral", value: "USDC · 6dp", tone: "muted" },
    {
      label: "vault TVL",
      value: vault === null ? "—" : `$${fmt(vault, 0)}`,
    },
    { label: "max leverage", value: "10x" },
    { label: "oracle", value: "Pyth push · 60s max age", tone: "muted" },
    { label: "APP-PERP", value: "book-priced · 2x sandbox", tone: "muted" },
    { label: "matching", value: "permissionless crank", tone: "muted" },
    { label: "liquidation fee", value: "0.50% notional" },
    { label: "keeper share", value: "50%" },
    {
      label: "oracle age",
      value: age === null ? "—" : `${age}s`,
      tone: age !== null && age > 30 ? "down" : "up",
    },
    { label: "settlement", value: "on-chain, no relayer", tone: "muted" },
  ];

  return (
    <div className="overflow-hidden border-y border-white/[0.06] bg-white/[0.015] py-2.5 pp-fade-x">
      <div className="pp-marquee">
        <Row items={items} />
        <Row items={items} />
      </div>
    </div>
  );
}
