import { useId, useState } from "react";
import { latency, uptime } from "../dashboard/format";

export function LatencyChart({ points, labels, timestamps, metric = "average" }: {
  points: readonly (number | null)[];
  labels: readonly string[];
  timestamps?: readonly string[];
  metric?: "average" | "p95" | "uptime";
}) {
  const id = useId();
  const [cursor, setCursor] = useState<number | null>(null);
  const [keyboard, setKeyboard] = useState(false);
  const values = points.flatMap((value, index) => value === null ? [] : [{ index, value }]);
  const percentage = metric === "uptime";
  const top = percentage ? 100 : Math.ceil(Math.max(1, ...values.map(({ value }) => value)) / 60) * 60;
  const lastIndex = points.length - 1;
  const positionAt = (index: number) => lastIndex > 0 ? index / lastIndex : 0;
  const xAt = (index: number) => positionAt(index) * 800;
  const yAt = (value: number) => 150 - value / top * 150;
  const line = values.map(({ index, value }, i) => {
    const command = values[i - 1]?.index === index - 1 ? "L" : "M";
    return `${command}${xAt(index).toFixed(2)} ${yAt(value).toFixed(2)}`;
  }).join(" ");
  const last = values.at(-1);
  const selected = cursor === null ? null : Math.min(cursor, lastIndex);
  const active = selected === null ? null : points[selected];
  const percent = selected === null ? 0 : positionAt(selected) * 100;
  const measurement = percentage ? uptime(active ?? null) : latency(active);
  const tooltip = selected !== null && timestamps
    ? `${timestamps[selected]} · ${measurement}`
    : measurement;

  if (!last) return <p className="latency-empty">
    {percentage ? "No uptime observations in this range." : "No latency samples in this range."}
  </p>;

  const chartLabel = percentage ? "Uptime trend" : metric === "p95" ? "P95 response time chart"
    : timestamps ? "Average response time chart" : "Demo response time chart";
  const missingMetric = percentage ? "uptime observations" : metric === "p95" ? "P95 data" : "latency samples";
  const ticks = percentage ? [100, 75, 50, 25, 0] : [top, top * 2 / 3, top / 3, 0];
  const grid = ticks.map(value => `M0 ${yAt(value)}H800`).join("");

  return (
    <div className="latency-chart">
      <div
        className="latency-plot"
        role="group"
        tabIndex={0}
        aria-label={chartLabel}
        aria-describedby={`${id}-help`}
        onPointerMove={(event) => {
          const bounds = event.currentTarget.getBoundingClientRect();
          const position = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width));
          setKeyboard(false);
          setCursor(Math.round(position * lastIndex));
        }}
        onPointerLeave={() => {
          if (!keyboard) setCursor(null);
        }}
        onFocus={() => {
          setKeyboard(true);
          setCursor(0);
        }}
        onBlur={() => setCursor(null)}
        onKeyDown={(event) => {
          const index = selected ?? 0;
          const positions: Record<string, number> = {
            ArrowLeft: Math.max(0, index - 1),
            ArrowRight: Math.min(lastIndex, index + 1),
            Home: 0,
            End: lastIndex,
          };
          if (!(event.key in positions)) return;
          event.preventDefault();
          setKeyboard(true);
          setCursor(positions[event.key]);
        }}
      >
        <span id={`${id}-help`} className="sr-only">Use the left and right arrow keys to explore samples.</span>
        {keyboard && selected !== null && (
          <output className="sr-only">{timestamps ? tooltip : `Sample ${selected + 1} of ${points.length} · ${measurement}`}</output>
        )}
        {ticks.map(value => (
          <span key={value} aria-hidden className="latency-y" style={{ top: `${100 - value / top * 100}%` }}>
            {percentage ? `${value}%` : `${value} ms`}
          </span>
        ))}
        <svg aria-hidden viewBox="0 0 800 150" preserveAspectRatio="none">
          <defs>
            <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
              <stop stopColor="#aaa9a3" stopOpacity=".28" />
              <stop offset="1" stopColor="#aaa9a3" stopOpacity=".01" />
            </linearGradient>
            <clipPath id={`${id}-reveal`}>
              <rect className="latency-reveal" x="-8" y="-8" width="816" height="166" />
            </clipPath>
          </defs>
          <path d={grid} stroke="var(--color-line)" strokeDasharray="4 4" />
          <g clipPath={`url(#${id}-reveal)`}>
            {values.length === points.length && values.length > 1 && (
              <path className="latency-area" d={`${line} L${xAt(last.index)} 150H0Z`} fill={`url(#${id})`} />
            )}
            <path className="latency-line" d={line} />
          </g>
          {selected !== null && (
            <path d={`M${xAt(selected)} 0v150`} stroke="var(--color-muted)" strokeDasharray="3 3" />
          )}
        </svg>
        {values.map(({ index, value }, i) =>
          values[i - 1]?.index !== index - 1 && values[i + 1]?.index !== index + 1 && (
            <span key={index} aria-hidden className="latency-sample"
              style={{ left: `${positionAt(index) * 100}%`, top: `${100 - value / top * 100}%` }} />
          )
        )}
        {active != null && (
          <span aria-hidden className="latency-point" style={{ left: `${percent}%`, top: `${100 - active / top * 100}%` }} />
        )}
        {selected !== null && (
          <span aria-hidden className="latency-tip" style={{ left: `clamp(min(7rem, 50%), ${percent}%, max(50%, 100% - 7rem))` }}>
            {tooltip}
          </span>
        )}
      </div>
      <div className="latency-axis" aria-hidden>
        {labels.map((label, index) => <span key={index}>{label}</span>)}
      </div>
      {timestamps && values.length < points.length && (
        <p className="latency-gap-note">Gaps indicate intervals without {missingMetric}.</p>
      )}
    </div>
  );
}
