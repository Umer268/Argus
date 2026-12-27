import { useId, useMemo, useState, type CSSProperties } from "react";
import type { DashboardBucket } from "../../api/dashboard";
import { count, zonedDateTime } from "../../dashboard/format";

type UptimeBucket = Pick<DashboardBucket, "bucket_start" | "successful_checks" | "failed_checks">;

const maximumCandles = 40;

function groupBuckets(series: readonly UptimeBucket[], end: string | undefined) {
  const size = Math.min(maximumCandles, series.length);
  return Array.from({ length: size }, (_, index) => {
    const start = Math.floor(index * series.length / size);
    const next = Math.floor((index + 1) * series.length / size);
    const samples = series.slice(start, next);
    const successful = samples.reduce((sum, sample) => sum + sample.successful_checks, 0);
    const failed = samples.reduce((sum, sample) => sum + sample.failed_checks, 0);
    return {
      from: samples[0].bucket_start,
      to: series[next]?.bucket_start ?? end,
      successful,
      failed,
      width: samples.length,
      center: (start + samples.length / 2) / series.length * 100,
      status: failed > 0 ? "failed" : successful > 0 ? "healthy" : "empty",
    };
  });
}

export function UptimeCandles({ series, end, label, loading = false, hint, onActivate }: {
  series?: readonly UptimeBucket[];
  end?: string;
  label: string;
  loading?: boolean;
  hint?: string;
  onActivate?: () => void;
}) {
  const help = useId();
  const [cursor, setCursor] = useState<number | null>(null);
  const [keyboard, setKeyboard] = useState(false);
  const candles = useMemo(() => series ? groupBuckets(series, end) : [], [series, end]);
  const selected = cursor === null ? null : Math.min(cursor, candles.length - 1);
  const active = selected === null ? undefined : candles[selected];
  const tooltipTime = active && `${zonedDateTime(active.from)}${active.to ? ` – ${zonedDateTime(active.to)}` : ""}`;
  const tooltipCounts = active && (active.status === "empty" ? "No recorded checks"
    : `${count(active.successful)} successful · ${count(active.failed)} failed`);
  const countBars = candles.length || 24;

  return (
    <div
      className="uptime-candles"
      role="group"
      aria-label={label}
      aria-describedby={help}
      aria-busy={loading || undefined}
      tabIndex={0}
      onFocus={(event) => {
        if (!event.currentTarget.matches(":focus-visible")) return;
        setKeyboard(true);
        setCursor(0);
        onActivate?.();
      }}
      onBlur={() => setCursor(null)}
      onPointerLeave={() => { if (!keyboard) setCursor(null); }}
      onKeyDown={(event) => {
        if (!candles.length) {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onActivate?.();
          }
          return;
        }
        const index = selected ?? 0;
        let next: number;
        switch (event.key) {
          case "ArrowLeft": next = Math.max(0, index - 1); break;
          case "ArrowRight": next = Math.min(candles.length - 1, index + 1); break;
          case "Home": next = 0; break;
          case "End": next = candles.length - 1; break;
          case "Escape": setCursor(null); return;
          default: return;
        }
        event.preventDefault();
        setKeyboard(true);
        setCursor(next);
      }}
    >
      <span id={help} className="sr-only">
        {loading ? "Loading uptime history." : hint ?? (candles.length
          ? "Use the left and right arrow keys to explore check outcomes from oldest to newest."
          : "No recorded checks in this range.")}
      </span>
      <div className="uptime-candles-track" aria-hidden onPointerDown={() => {
        if (!series) onActivate?.();
      }}>
        {Array.from({ length: countBars }, (_, index) => {
          const candle = candles[index];
          const emphasized = keyboard && selected !== null && Math.abs(selected - index) <= 1;
          return (
            <span
              key={candle?.from ?? index}
              className="uptime-candle"
              data-status={candle?.status ?? (series ? "empty" : "pending")}
              data-emphasized={emphasized || undefined}
              style={{ flexGrow: candle?.width ?? 1, "--uptime-candle-index": index } as CSSProperties}
              onPointerEnter={() => { setKeyboard(false); setCursor(index); }}
              onPointerDown={() => { setKeyboard(false); setCursor(index); }}
            />
          );
        })}
      </div>
      {(active || (cursor !== null && !candles.length && (loading || hint))) && (
        <span aria-hidden className="uptime-candle-tip" style={{ "--candle-center": `${active?.center ?? 50}%` } as CSSProperties}>
          {active ? <><span>{tooltipTime}</span><strong>{tooltipCounts}</strong></> : loading ? "Loading uptime history…" : hint}
        </span>
      )}
      {keyboard && <output className="sr-only">{active && `${tooltipTime} · ${tooltipCounts}`}</output>}
    </div>
  );
}
