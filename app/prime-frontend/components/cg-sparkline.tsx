export function CgSparkline({
  points,
  width = 88,
  height = 24,
  up,
  className,
}: {
  points: number[];
  width?: number;
  height?: number;
  up?: boolean;
  className?: string;
}) {
  const src = points.filter((p) => Number.isFinite(p));
  if (src.length < 2) return null;
  // CoinGecko returns ~168 hourly points for 7d; downsample so the SVG stays
  // light and the shape stays readable at badge size.
  const maxPoints = 48;
  const step = Math.ceil(src.length / maxPoints);
  const pts =
    src.length > maxPoints
      ? src.filter((_, i) => i % step === 0 || i === src.length - 1)
      : src;
  const min = Math.min(...pts);
  const max = Math.max(...pts);
  const span = Math.max(max - min, Math.abs(max) * 0.0001, 1e-9);
  const pad = 2;
  const x = (i: number) => pad + (i / (pts.length - 1)) * (width - pad * 2);
  const y = (p: number) => pad + (1 - (p - min) / span) * (height - pad * 2);
  const d = pts
    .map((p, i) => `${i === 0 ? "M" : "L"} ${x(i).toFixed(2)},${y(p).toFixed(2)}`)
    .join(" ");
  const rising = up ?? pts[pts.length - 1] >= pts[0];
  const stroke = rising ? "#22f26c" : "#ff5f7d";
  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className={className}
      aria-hidden
      preserveAspectRatio="none"
    >
      <path
        d={d}
        fill="none"
        stroke={stroke}
        strokeWidth="1.35"
        strokeLinejoin="round"
        strokeLinecap="round"
        opacity={0.85}
      />
    </svg>
  );
}
