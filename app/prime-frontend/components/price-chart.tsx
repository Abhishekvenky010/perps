"use client";

type Point = { t: number; p: number };

const fmt = (n: number, d = 2) =>
  n.toLocaleString("en-US", {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  });

const px = (n: number) => (n >= 1000 ? 1 : n >= 100 ? 2 : n >= 1 ? 3 : n >= 0.1 ? 4 : 6);

const clock = (t: number) =>
  new Date(t).toLocaleTimeString("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });

export function PriceChart({
  points,
  up,
  height = 300,
  emptyLabel = "waiting for oracle ticks…",
}: {
  points: Point[];
  up: boolean;
  height?: number;
  /** Shown before the first tick; book-priced markets have no oracle. */
  emptyLabel?: string;
}) {
  const W = 1000;
  const H = 320;
  const top = 12;
  const bottom = 26;
  const plot = H - top - bottom;

  const ready = points.length >= 2;
  const values = ready ? points.map((p) => p.p) : [0];
  const rawMin = Math.min(...values);
  const rawMax = Math.max(...values);
  const pad = Math.max((rawMax - rawMin) * 0.18, rawMax * 0.0004, 0.002);
  const min = rawMin - pad;
  const max = rawMax + pad;
  const span = Math.max(max - min, 0.0001);

  const x = (i: number) => (i / Math.max(points.length - 1, 1)) * W;
  const y = (p: number) => top + (1 - (p - min) / span) * plot;

  const line = ready
    ? points.map((p, i) => `${x(i).toFixed(2)},${y(p.p).toFixed(2)}`).join(" L ")
    : "";
  const area = ready
    ? `M 0,${H - bottom} L ${line} L ${W},${H - bottom} Z`
    : "";

  const stroke = up ? "#22f26c" : "#ff5f7d";
  const last = points[points.length - 1];
  const lastY = last ? y(last.p) : top + plot / 2;
  const lastFrac = (lastY / H) * 100;

  const gridFractions = [0.08, 0.31, 0.54, 0.77, 1];
  const labels = gridFractions.map((f) => ({
    f,
    value: max - f * span,
  }));

  const timeMarks = ready
    ? [points[0], points[Math.floor(points.length / 2)], last]
    : [];

  return (
    <div className="relative w-full" style={{ height }}>
      {/* horizontal grid + price scale */}
      <div className="pointer-events-none absolute inset-x-0 top-0 bottom-6">
        {labels.map(({ f, value }) => (
          <div
            key={f}
            className="absolute inset-x-0 flex items-center"
            style={{ top: `${f * 100}%` }}
          >
            <div className="h-px flex-1 bg-white/[0.045]" />
            <span className="pp-mono ml-2 w-14 shrink-0 text-[9.5px] text-white/25">
              {ready ? fmt(value, px(value)) : "—"}
            </span>
          </div>
        ))}
      </div>

      {ready ? (
        <svg
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          className="absolute inset-0 h-full w-full"
        >
          <defs>
            <linearGradient id="price-fill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={stroke} stopOpacity="0.2" />
              <stop offset="100%" stopColor={stroke} stopOpacity="0" />
            </linearGradient>
          </defs>

          <path d={area} fill="url(#price-fill)" />
          <path
            d={`M ${line}`}
            fill="none"
            stroke={stroke}
            strokeWidth="1.8"
            vectorEffect="non-scaling-stroke"
            strokeLinejoin="round"
          />
          <line
            x1="0"
            x2={W}
            y1={lastY}
            y2={lastY}
            stroke={stroke}
            strokeOpacity="0.28"
            strokeDasharray="4 6"
            vectorEffect="non-scaling-stroke"
          />
          <circle
            cx={W - 1}
            cy={lastY}
            r="16"
            fill={stroke}
            fillOpacity="0.12"
          />
          <circle cx={W - 1} cy={lastY} r="4" fill={stroke} />
        </svg>
      ) : (
        <div className="absolute inset-0 flex items-center justify-center">
          <span className="text-[11px] text-white/25">{emptyLabel}</span>
        </div>
      )}

      {/* last price tag */}
      {ready && (
        <div
          className="pointer-events-none absolute right-[68px] z-10 -translate-y-1/2 rounded-[4px] px-1.5 py-0.5"
          style={{ top: `${lastFrac}%`, background: stroke, color: "#04150b" }}
        >
          <span className="pp-mono text-[10px] font-semibold">
            {fmt(last.p, px(last.p))}
          </span>
        </div>
      )}

      {/* time axis */}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 flex justify-between pr-16 text-[9.5px] text-white/25">
        {timeMarks.length
          ? timeMarks.map((p, i) => (
              <span key={i} className="pp-mono">
                {clock(p.t)}
              </span>
            ))
          : ["—", "—", "—"].map((t, i) => (
              <span key={i} className="pp-mono">
                {t}
              </span>
            ))}
      </div>
    </div>
  );
}
