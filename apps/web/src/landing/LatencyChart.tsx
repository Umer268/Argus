import { useId, useState } from "react";

export function LatencyChart({ points, labels }: {
  points: (number | null)[];
  labels: string[];
}) {
  const id = useId();
  const [cursor, setCursor] = useState<number | null>(null);
  const [keyboard, setKeyboard] = useState(false);
  const values = points.flatMap((value, index) => value === null ? [] : [{ index, value }]);
  const top = Math.ceil(Math.max(1, ...values.map(({ value }) => value)) / 60) * 60;
  const xAt = (index: number) => index / (points.length - 1) * 800;
  const yAt = (value: number) => 150 - value / top * 150;
  const line = values.map(({ index, value }, i) =>
    `${i === 0 ? "M" : "L"}${xAt(index).toFixed(2)} ${yAt(value).toFixed(2)}`).join(" ");
  const last = values.at(-1);
  const active = cursor === null ? null : points[cursor];
  const percent = cursor === null ? 0 : cursor / (points.length - 1) * 100;

  if (!last) return <p className="demo-muted py-4">No successful checks in this range.</p>;

  return (
    <div className="latency-chart">
      <div
        className="latency-plot"
        role="group"
        tabIndex={0}
        aria-label="Demo response time chart"
        aria-describedby={`${id}-help`}
        onPointerMove={(event) => {
          const bounds = event.currentTarget.getBoundingClientRect();
          const position = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width));
          setKeyboard(false);
          setCursor(Math.round(position * (points.length - 1)));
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
          const index = cursor ?? 0;
          const positions: Record<string, number> = {
            ArrowLeft: Math.max(0, index - 1),
            ArrowRight: Math.min(points.length - 1, index + 1),
            Home: 0,
            End: points.length - 1,
          };
          if (!(event.key in positions)) return;
          event.preventDefault();
          setKeyboard(true);
          setCursor(positions[event.key]);
        }}
      >
        <span id={`${id}-help`} className="sr-only">Use the left and right arrow keys to explore samples.</span>
        {keyboard && cursor !== null && (
          <output className="sr-only">{`Sample ${cursor + 1} of ${points.length}: ${active == null ? "Unavailable" : `${active} milliseconds`}`}</output>
        )}
        {[0, 1, 2, 3].map((tick) => (
          <span key={tick} aria-hidden className="demo-mono latency-y" style={{ top: `${tick * 100 / 3}%` }}>
            {top * (3 - tick) / 3} ms
          </span>
        ))}
        <svg aria-hidden viewBox="0 0 800 150" preserveAspectRatio="none">
          <defs>
            <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
              <stop stopColor="#aaa9a3" stopOpacity=".28" />
              <stop offset="1" stopColor="#aaa9a3" stopOpacity=".01" />
            </linearGradient>
          </defs>
          <path d="M0 0H800M0 50H800M0 100H800M0 150H800" stroke="var(--color-line)" strokeDasharray="4 4" />
          <path className="latency-area" d={`${line} L${xAt(last.index)} 150H0Z`} fill={`url(#${id})`} />
          <path className="latency-line" pathLength="1" d={line} />
          {values.length === 1 && <circle cx={xAt(last.index)} cy={yAt(last.value)} r="3" fill="var(--color-paper)" />}
          {cursor !== null && (
            <path d={`M${xAt(cursor)} 0v150`} stroke="var(--color-muted)" strokeDasharray="3 3" />
          )}
        </svg>
        {active != null && (
          <span aria-hidden className="latency-point" style={{ left: `${percent}%`, top: `${100 - active / top * 100}%` }} />
        )}
        {cursor !== null && (
          <span aria-hidden className="demo-mono latency-tip" style={{ left: `${Math.max(10, Math.min(percent, 90))}%` }}>
            {active == null ? "No sample" : `${active} ms`}
          </span>
        )}
      </div>
      <div className="demo-axis demo-mono" aria-hidden>
        {labels.map((label, index) => <span key={index}>{label}</span>)}
      </div>
    </div>
  );
}
