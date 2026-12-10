"use client";

/**
 * Protocol-level reads for the control room.
 *
 * Everything here is decoded from devnet accounts the program owns: no
 * indexer, no cached database. The risk numbers mirror `risk.rs` so the
 * stress lab shown in the browser is the same math the program executes.
 */

import { PublicKey } from "@solana/web3.js";
import {
  CONFIG,
  connection,
  decodePriceUpdate,
  EVENT_QUEUE,
  FEED_ACCOUNT,
  FEED_ID,
  getProgram,
  INSURANCE_FUND,
  MARKET,
  ONE,
  REQUEST_QUEUE,
  VAULT,
} from "./perp";

/** Pyth pull-oracle receiver (writes short-lived PriceUpdateV2 accounts). */
export const PYTH_RECEIVER = "rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ";
/** Pyth push-oracle program (owns the long-lived SOL/USD feed we read). */
export const PYTH_PUSH = "pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT";

export const MAX_PRICE_AGE = 60; // seconds, mirrors oracle.rs
export const MAX_CONF_BPS = 100; // 1%, mirrors oracle.rs

/** Wallets the demo runs, so the control room can label them honestly. */
const KNOWN: Record<string, string> = {
  "7iLMjQwa9AohCWTpd2bsS1GAP4YCzYQpEmaALUFd8qu8": "demo maker",
  "2T3kUxTrmKrCgN3UHt9cY3YLrPgHmAQKdrsffDsUEvxE": "demo trader",
  "24Fh1QHh9HRUBYojuYAcqSyfoymoAAN4rzpxceyAoUkq": "demo liquidator",
  HTxNBH1qp4UX9aPzHaMWhoKGXfihUomLARDmXAzi5vPh: "devnet payer",
};

export function walletLabel(owner: string) {
  return KNOWN[owner] ?? `${owner.slice(0, 4)}…${owner.slice(-4)}`;
}

export type Position = {
  pubkey: string;
  owner: string;
  label: string;
  quantity: number; // signed, base units
  collateral: number; // USDC
  entryPrice: number; // USD
  side: "long" | "short";
};

export type OracleState = {
  account: string;
  price: number;
  conf: number;
  confBps: number;
  exponent: number;
  publishTime: number;
  age: number;
  feedId: string;
  owner: string;
  ownerLabel: string;
  checks: {
    owner: boolean;
    feedId: boolean;
    fresh: boolean;
    confidence: boolean;
    positive: boolean;
  };
};

export type Queues = {
  requests: number;
  events: number;
  requestCapacity: number;
  eventCapacity: number;
};

export type ControlSnapshot = {
  pair: string;
  market: {
    maintenanceBps: number;
    initialBps: number;
    liquidationFeeBps: number;
    /** Cumulative uncovered bad debt (USDC), ADL bound. */
    uncoveredBadDebt: number;
    lastPrice: number;
    sequence: number;
    openInterest: number;
  };
  oracle: OracleState;
  positions: Position[];
  balances: {
    vault: number;
    insurance: number;
    userCollateral: number;
    userAvailable: number;
    /** On-chain aggregate claims counter; compare vs userCollateral (drift). */
    totalClaims: number;
  };
  exposure: {
    grossQty: number;
    netQty: number;
    longs: number;
    shorts: number;
    grossNotional: number;
    netNotional: number;
  };
  queues: Queues;
  fetchedAt: number;
};

/** Queue header: anchor discriminator then head/tail/capacity/count (u64). */
export function readQueue(data: Buffer) {
  return {
    head: Number(data.readBigUInt64LE(8)),
    tail: Number(data.readBigUInt64LE(16)),
    capacity: Number(data.readBigUInt64LE(24)),
    count: Number(data.readBigUInt64LE(32)),
  };
}

export async function fetchControl(): Promise<ControlSnapshot> {
  const program = getProgram();

  const [
    market,
    config,
    vaultBalance,
    insuranceBalance,
    positionAccounts,
    userAccounts,
    oracleInfo,
    requestInfo,
    eventInfo,
  ] = await Promise.all([
    program.account.market.fetch(MARKET),
    program.account.globalConfig.fetch(CONFIG),
    connection.getTokenAccountBalance(VAULT).catch(() => null),
    connection.getTokenAccountBalance(INSURANCE_FUND).catch(() => null),
    program.account.userPosition.all([
      { memcmp: { offset: 8, bytes: MARKET.toBase58() } },
    ]),
    program.account.userAccount.all(),
    connection.getAccountInfo(FEED_ACCOUNT),
    connection.getAccountInfo(REQUEST_QUEUE),
    connection.getAccountInfo(EVENT_QUEUE),
  ]);

  if (!oracleInfo) throw new Error("Pyth price account not found");
  const px = decodePriceUpdate(oracleInfo.data);
  const feedId = oracleInfo.data.subarray(41, 73).toString("hex");
  const owner = oracleInfo.owner.toBase58();
  const age = Math.floor(Date.now() / 1000) - px.publishTime;
  const confBps = px.price > 0 ? (px.conf / px.price) * 10_000 : Infinity;

  const positions: Position[] = (positionAccounts as any[])
    .map(({ publicKey, account }) => {
      const quantity = Number(account.quantity) / ONE;
      return {
        pubkey: publicKey.toBase58(),
        owner: (account.owner as PublicKey).toBase58(),
        label: walletLabel((account.owner as PublicKey).toBase58()),
        quantity,
        collateral: Number(account.collateral) / ONE,
        entryPrice: Number(account.avgEntryPrice) / 1e9,
        side: quantity >= 0 ? ("long" as const) : ("short" as const),
      };
    })
    .filter((p) => p.quantity !== 0);

  let userCollateral = 0;
  let userAvailable = 0;
  for (const { account } of userAccounts as any[]) {
    userCollateral += Number(account.totalCollateral) / ONE;
    userAvailable += Number(account.availableCollateral) / ONE;
  }

  const grossQty = positions.reduce((n, p) => n + Math.abs(p.quantity), 0);
  const netQty = positions.reduce((n, p) => n + p.quantity, 0);
  const reqQueue = requestInfo ? readQueue(requestInfo.data) : null;
  const evQueue = eventInfo ? readQueue(eventInfo.data) : null;

  return {
    pair: market.pair as string,
    market: {
      maintenanceBps: Number(market.maintainenceMargin),
      initialBps: Number(market.initialMarginRate),
      liquidationFeeBps: Number(config.liquidationFeeRate),
      uncoveredBadDebt: Number(config.uncoveredBadDebt ?? 0) / ONE,
      lastPrice: Number(market.lastPrice) / 1e9,
      sequence: Number(market.sequence),
      // On-chain OI is base quantity (1e6 = 1 base); show USD notional like
      // the market studio does.
      openInterest:
        (Number(market.openInterest) / ONE) *
        (Number(market.lastPrice) / 1e9),
    },
    oracle: {
      account: FEED_ACCOUNT.toBase58(),
      price: px.price,
      conf: px.conf,
      confBps,
      exponent: 0,
      publishTime: px.publishTime,
      age,
      feedId,
      owner,
      ownerLabel:
        owner === PYTH_PUSH
          ? "Pyth push oracle"
          : owner === PYTH_RECEIVER
          ? "Pyth receiver"
          : `${owner.slice(0, 4)}…${owner.slice(-4)}`,
      checks: {
        owner: owner === PYTH_PUSH || owner === PYTH_RECEIVER,
        feedId: feedId === FEED_ID,
        fresh: age <= MAX_PRICE_AGE && age >= -5,
        confidence: confBps <= MAX_CONF_BPS,
        positive: px.price > 0,
      },
    },
    positions,
    balances: {
      vault: vaultBalance ? Number(vaultBalance.value.amount) / ONE : 0,
      insurance: insuranceBalance
        ? Number(insuranceBalance.value.amount) / ONE
        : 0,
      userCollateral,
      userAvailable,
      totalClaims: Number(config.totalClaims ?? 0) / ONE,
    },
    exposure: {
      grossQty,
      netQty,
      longs: positions.filter((p) => p.quantity > 0).length,
      shorts: positions.filter((p) => p.quantity < 0).length,
      grossNotional: grossQty * px.price,
      netNotional: netQty * px.price,
    },
    queues: {
      requests: reqQueue?.count ?? 0,
      events: evQueue?.count ?? 0,
      requestCapacity: reqQueue?.capacity ?? 0,
      eventCapacity: evQueue?.capacity ?? 0,
    },
    fetchedAt: Date.now(),
  };
}

export type PositionRisk = Position & {
  notional: number;
  pnl: number;
  equity: number;
  requirement: number;
  health: number;
  liquidationPrice: number;
  liquidatable: boolean;
  badDebt: number;
  fee: number;
};

export type StressResult = {
  mark: number;
  deltaPct: number;
  positions: PositionRisk[];
  liquidatable: number;
  liquidatedNotional: number;
  badDebt: number;
  fees: number;
  worstHealth: number;
};

/** Mirrors `risk.rs` in human units (base amount × USD price). */
export function positionRisk(
  p: Position,
  mark: number,
  maintenanceBps: number,
  liquidationFeeBps: number
): PositionRisk {
  const absQty = Math.abs(p.quantity);
  const notional = absQty * mark;
  const pnl = p.quantity * (mark - p.entryPrice);
  const equity = p.collateral + pnl;
  const requirement = (notional * maintenanceBps) / 10_000;
  const health = requirement > 0 ? equity / requirement : Infinity;
  const liquidatable = p.quantity !== 0 && equity < requirement;
  const fee = Math.min(
    (notional * liquidationFeeBps) / 10_000,
    Math.max(0, equity)
  );

  const m = maintenanceBps / 10_000;
  let liquidationPrice: number;
  if (p.quantity > 0) {
    const denom = absQty * (1 - m);
    liquidationPrice =
      denom > 0 ? (absQty * p.entryPrice - p.collateral) / denom : 0;
  } else {
    const denom = absQty * (1 + m);
    liquidationPrice =
      denom > 0 ? (p.collateral + absQty * p.entryPrice) / denom : 0;
  }
  if (!Number.isFinite(liquidationPrice) || liquidationPrice < 0) {
    liquidationPrice = 0;
  }

  return {
    ...p,
    notional,
    pnl,
    equity,
    requirement,
    health,
    liquidationPrice,
    liquidatable,
    badDebt: Math.max(0, -equity),
    fee,
  };
}

export function stressAt(
  snapshot: ControlSnapshot,
  mark: number
): StressResult {
  const positions = snapshot.positions
    .map((p) =>
      positionRisk(
        p,
        mark,
        snapshot.market.maintenanceBps,
        snapshot.market.liquidationFeeBps
      )
    )
    .sort((a, b) => a.health - b.health);

  const liquidated = positions.filter((p) => p.liquidatable);
  return {
    mark,
    deltaPct: (mark / snapshot.oracle.price - 1) * 100,
    positions,
    liquidatable: liquidated.length,
    liquidatedNotional: liquidated.reduce((n, p) => n + p.notional, 0),
    badDebt: positions.reduce((n, p) => n + p.badDebt, 0),
    fees: positions.reduce((n, p) => n + (p.liquidatable ? p.fee : 0), 0),
    worstHealth: positions.length
      ? Math.min(...positions.map((p) => p.health))
      : Infinity,
  };
}

/** 1% marks from -25% to +25% around the live oracle price. */
export function stressCurve(snapshot: ControlSnapshot, steps = 25) {
  const marks: number[] = [];
  for (let i = -steps; i <= steps; i++) {
    marks.push(snapshot.oracle.price * (1 + i / 100));
  }
  return marks.map((mark) => stressAt(snapshot, mark));
}
