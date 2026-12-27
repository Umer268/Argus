import type { MonitorAnalyticsSummary } from "../../api/analytics";
import type { DashboardOverview } from "../../api/dashboard";
import { count, latency, uptime } from "../../dashboard/format";

type Metric = { label: string; value: string | null };
const timing = (value: number | null) => value === null ? null : latency(value);
const coverage = (value: number | null) => value === null ? null : uptime(value);

function Metrics({ tiles, primary = false }: { tiles: Metric[]; primary?: boolean }) {
  return (
    <dl className={primary ? "dashboard-ledger analytics-ledger" : "analytics-secondary-metrics"}>
      {tiles.map(({ label, value }) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd className={primary ? "dashboard-value" : undefined} data-unavailable={value === null}>
            {value === null ? <><span aria-hidden>—</span><span className="sr-only">Unavailable</span></> : value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function MonitorAnalyticsSummaryTiles({ summary }: { summary: MonitorAnalyticsSummary }) {
  return (
    <>
      <Metrics primary tiles={[
        { label: "Uptime", value: coverage(summary.uptime_percentage) },
        { label: "Avg. latency", value: timing(summary.avg_response_time_ms) },
        { label: "P95 latency", value: timing(summary.p95_response_time_ms) },
        { label: "Total checks", value: count(summary.total_checks) },
      ]} />
      <Metrics tiles={[
        { label: "Successful checks", value: count(summary.successful_checks) },
        { label: "Failed checks", value: count(summary.failed_checks) },
        { label: "Min latency", value: timing(summary.min_response_time_ms) },
        { label: "Max latency", value: timing(summary.max_response_time_ms) },
        { label: "P50 latency", value: timing(summary.p50_response_time_ms) },
        { label: "P99 latency", value: timing(summary.p99_response_time_ms) },
      ]} />
    </>
  );
}

export function GlobalAnalyticsSummaryTiles({ summary }: { summary: DashboardOverview["check_summary"] }) {
  return (
    <>
      <Metrics primary tiles={[
        { label: "Total checks", value: count(summary.total_checks) },
        { label: "Failed checks", value: count(summary.failed_checks) },
        { label: "Avg. latency", value: timing(summary.avg_response_time_ms) },
        { label: "P95 latency", value: timing(summary.p95_response_time_ms) },
      ]} />
      <Metrics tiles={[
        { label: "Observed uptime", value: coverage(summary.uptime_percentage) },
        { label: "Successful checks", value: count(summary.successful_checks) },
      ]} />
    </>
  );
}
