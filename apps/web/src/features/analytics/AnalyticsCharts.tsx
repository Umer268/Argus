import { useState } from "react";
import type { AnalyticsBucket, AnalyticsRange, StatusCodeCount } from "../../api/analytics";
import type { DashboardBucket } from "../../api/dashboard";
import { count, dateTime, day, hour, zonedDateTime } from "../../dashboard/format";
import { LatencyChart } from "../../ui/LatencyChart";
import { UptimeCandles } from "./UptimeCandles";

const rangeLabels: Record<AnalyticsRange, string> = {
  "1h": "Last 1 hour", "24h": "Last 24 hours", "7d": "Last 7 days", "30d": "Last 30 days",
};
const buckets: Record<AnalyticsBucket, string> = {
  "1m": "1-minute", "5m": "5-minute", "15m": "15-minute", "30m": "30-minute",
  "1h": "1-hour", "6h": "6-hour", "12h": "12-hour", "1d": "1-day",
};

export function TimeRangeSelector<Range extends AnalyticsRange>({ options, range, onChange }: {
  options: readonly Range[];
  range: Range;
  onChange: (range: Range) => void;
}) {
  return (
    <div className="dashboard-ranges" role="group" aria-label="Time range">
      {options.map(option => (
        <button key={option} type="button" aria-label={rangeLabels[option]} aria-pressed={range === option}
          onClick={() => onChange(option)}>{option}</button>
      ))}
    </div>
  );
}

type Point = DashboardBucket & { p95_response_time_ms?: number | null };
type Coverage = { range: AnalyticsRange; bucket: AnalyticsBucket; from: string; to: string; raw_available_from: string | null };

export function includesArchive(coverage: Coverage) {
  return Boolean(coverage.raw_available_from && Date.parse(coverage.from) < Date.parse(coverage.raw_available_from)
    && Date.parse(coverage.from) < Date.parse(coverage.to));
}

function Trend({ series, coverage, metric }: {
  series: Point[];
  coverage: Coverage;
  metric: "average" | "p95" | "uptime";
}) {
  const format = coverage.range === "1h" || coverage.range === "24h" ? hour : day;
  const marks = Math.min(series.length, 5);
  const labels = Array.from({ length: marks }, (_, index) => {
    const position = marks > 1 ? Math.round(index * (series.length - 1) / (marks - 1)) : 0;
    return format.format(new Date(series[position].bucket_start));
  });
  const points = series.map(sample => metric === "uptime" ? sample.uptime_percentage
    : metric === "p95" ? sample.p95_response_time_ms ?? null : sample.avg_response_time_ms);
  return (
    <LatencyChart points={points} labels={labels} metric={metric}
      timestamps={series.map(sample => zonedDateTime(sample.bucket_start))} />
  );
}

export function ResponseTimeChart({ series, coverage, showArchiveNote = false }: {
  series: Point[];
  coverage: Coverage;
  showArchiveNote?: boolean;
}) {
  const [mode, setMode] = useState<"average" | "p95">("average");
  const hasP95 = series.some(sample => sample.p95_response_time_ms != null);
  const archived = includesArchive(coverage);
  return (
    <div className="dashboard-chart analytics-trend">
      <div className="dashboard-chart-head">
        <h2>Response time</h2>
        {hasP95 ? (
          <div className="dashboard-ranges" role="group" aria-label="Latency series">
            <button type="button" aria-pressed={mode === "average"} onClick={() => setMode("average")}>Average</button>
            <button type="button" aria-pressed={mode === "p95"} onClick={() => setMode("p95")}>P95</button>
          </div>
        ) : <p>Average · ms</p>}
      </div>
      <Trend series={series} coverage={coverage} metric={hasP95 ? mode : "average"} />
      <p className="dashboard-coverage">
        <time dateTime={coverage.from}>{dateTime(coverage.from)}</time>
        <span aria-hidden> – </span><span className="sr-only"> to </span>
        <time dateTime={coverage.to}>{dateTime(coverage.to)}</time> · Local time · {buckets[coverage.bucket]} buckets
      </p>
      {archived && (
        <p className="analytics-note analytics-archive">
          This window includes UTC daily rollups. Exact window-wide latency percentiles
          {showArchiveNote ? " and status-code counts are unavailable for archived periods." : " are unavailable for archived periods."}
          {mode === "p95" && hasP95 && " The P95 trend shows buckets with retained raw samples."}
        </p>
      )}
    </div>
  );
}

export function UptimeChart({ series, coverage }: { series: Point[]; coverage: Coverage }) {
  return (
    <section className="dashboard-panel dashboard-chart analytics-trend" aria-label="Uptime over time">
      <div className="dashboard-chart-head"><h2>Uptime trend</h2><p>{buckets[coverage.bucket]} buckets · Local time</p></div>
      <Trend series={series} coverage={coverage} metric="uptime" />
    </section>
  );
}

export function UptimeHistory({ series, coverage }: { series: Point[]; coverage: Coverage }) {
  const hasChecks = series.some(bucket => bucket.total_checks > 0);
  return (
    <section className="dashboard-chart analytics-uptime-history" aria-label="Uptime over time">
      <div className="dashboard-chart-head"><h2>Uptime history</h2><p>Local time</p></div>
      <UptimeCandles series={series} end={coverage.to} label="Uptime trend" />
      {!hasChecks && <p className="analytics-note uptime-candle-empty">No uptime observations in this range.</p>}
      <div className="uptime-candle-axis">
        <time dateTime={coverage.from}>{dateTime(coverage.from)}</time>
        <time dateTime={coverage.to}>{dateTime(coverage.to)}</time>
      </div>
    </section>
  );
}

function Distribution({ values, empty }: { values: { label: string; amount: number; warning?: boolean }[]; empty: string }) {
  const total = values.reduce((sum, row) => sum + row.amount, 0);
  if (!total) return <p className="dashboard-blank">{empty}</p>;
  return (
    <ul className="analytics-distribution">
      {values.map(({ label, amount, warning }) => (
        <li key={label}>
          <span>{label}</span>
          <span className="analytics-distribution-bar" aria-hidden>
            <span data-warning={warning || undefined} style={{ width: `${amount / total * 100}%` }} />
          </span>
          <span>{count(amount)}</span>
        </li>
      ))}
    </ul>
  );
}

export function CheckOutcomes({ successful, failed }: { successful: number; failed: number }) {
  return (
    <section className="dashboard-panel" aria-label="Check outcomes">
      <header className="dashboard-panel-head"><h2>Check outcomes</h2></header>
      <Distribution empty="No check outcomes in this range." values={[
        { label: "Successful", amount: successful },
        { label: "Failed", amount: failed, warning: true },
      ]} />
    </section>
  );
}

export function StatusCodeDistribution({ distribution }: { distribution: StatusCodeCount[] | null }) {
  return (
    <section className="dashboard-panel" aria-label="HTTP status codes">
      <header className="dashboard-panel-head"><h2>HTTP status codes</h2></header>
      {distribution === null ? <p className="dashboard-blank">Status-code counts require raw checks for the entire window.</p> :
        <Distribution empty="No HTTP status counts in this range." values={distribution.map(({ status_code, count }) => ({
          label: status_code === null ? "No HTTP response" : String(status_code),
          amount: count,
          warning: status_code === null || status_code >= 400,
        }))} />}
    </section>
  );
}
