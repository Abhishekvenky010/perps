// Price ticks observed by this browser, persisted so a fresh page load can show
// a real series instead of a two-point line. Values are only ever read from the
// Pyth feed — this is a cache of what the page already saw, never a synthetic
// backfill.
export type Tick = { t: number; p: number };

const MAX = 240;
const TTL = 6 * 60 * 60 * 1000;

const keyFor = (slug: string) => `pp:ticks:v2:${slug.toLowerCase()}`;

export function loadTicks(slug = "sol-perp"): Tick[] {
  try {
    const raw = localStorage.getItem(keyFor(slug));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const cutoff = Date.now() - TTL;
    return parsed
      .filter(
        (x: any) =>
          typeof x?.t === "number" &&
          typeof x?.p === "number" &&
          x.p > 0 &&
          x.t > cutoff
      )
      .slice(-MAX);
  } catch {
    return [];
  }
}

export function saveTicks(slug: string, ticks: Tick[]) {
  try {
    localStorage.setItem(keyFor(slug), JSON.stringify(ticks));
  } catch {
    /* storage disabled or full — the chart still works in memory */
  }
}

export function appendTick(
  slug: string,
  ticks: Tick[],
  price: number
): Tick[] {
  const next = [...ticks, { t: Date.now(), p: price }].slice(-MAX);
  saveTicks(slug, next);
  return next;
}
