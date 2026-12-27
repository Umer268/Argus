import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Plus, RefreshCw } from "lucide-react";
import { useState } from "react";
import { Link, useOutletContext } from "react-router";
import { ApiError, type User } from "../api/client";
import { dashboardRanges, type DashboardOverview, type DashboardRange } from "../api/dashboard";
import { useAuth } from "../auth/AuthProvider";
import { dashboardOverviewOptions, isLiveRange } from "../features/analytics/useAnalytics";
import { createMonitorPath, useMonitorPage } from "../features/monitors/useMonitors";
import { liveRefreshMs } from "../queryPolicy";
import { Button, ErrorState, Skeleton } from "../ui";
import { LatencyChart } from "../ui/LatencyChart";
import { DashboardActivity } from "./DashboardActivity";
import { MonitorOverview } from "./MonitorOverview";
import { count, dateTime, day, hour, latency, uptime, zonedDateTime } from "./format";

const bucketLabels = { "5m": "5-minute buckets", "1h": "Hourly", "1d": "Daily" };

function refreshInterval(setting?: string): number | false {
  if (!setting?.trim()) return liveRefreshMs;
  const seconds = Number(setting.trim());
  if (!Number.isSafeInteger(seconds) || seconds < 0 || seconds * 1000 > 2_147_483_647) return liveRefreshMs;
  return seconds === 0 ? false : seconds * 1000;
}

function DashboardLoading() {
  return (
    <div className="dashboard-panel" role="status">
      <span className="sr-only">Loading dashboard…</span>
      <div className="dashboard-ledger">
        {Array.from({ length: 4 }, (_, index) => (
          <div key={index}><Skeleton className="w-24 max-w-full" /><Skeleton className="mt-3 h-7 w-16" /></div>
        ))}
      </div>
      <div className="dashboard-chart">
        <h2>Response time</h2>
        <Skeleton className="mt-5 h-40" />
      </div>
    </div>
  );
}

function DashboardTrends({ overview }: { overview: DashboardOverview }) {
  const { check_summary: checks, monitor_summary: monitors, incident_summary: incidents } = overview;
  const series = overview.time_series;
  const labelFormat = overview.bucket === "5m" || (overview.range === "24h" && overview.bucket === "1h") ? hour : day;
  const labelCount = Math.min(series.length, 5);
  const labels = Array.from({ length: labelCount }, (_, index) => {
    const sampleIndex = labelCount > 1 ? Math.round(index * (series.length - 1) / (labelCount - 1)) : 0;
    return labelFormat.format(new Date(series[sampleIndex].bucket_start));
  });

  return (
    <section className="dashboard-panel" aria-labelledby="dashboard-response-time">
      <dl className="dashboard-ledger">
        <div>
          <dt>Observed uptime</dt>
          <dd className="dashboard-value" data-unavailable={checks.uptime_percentage === null}>{uptime(checks.uptime_percentage)}</dd>
          <dd className="dashboard-metric-note">{count(checks.total_checks)} recorded checks</dd>
        </div>
        <div>
          <dt>Avg. response time</dt>
          <dd className="dashboard-value" data-unavailable={checks.avg_response_time_ms === null}>{latency(checks.avg_response_time_ms)}</dd>
          <dd className="dashboard-metric-note">{count(checks.latency_sample_count)} latency samples</dd>
        </div>
        <div>
          <dt>Operational monitors</dt>
          <dd className="dashboard-value">{count(monitors.up_monitors)} <small>/ {count(monitors.active_monitors)} active</small></dd>
          <dd className="dashboard-metric-note">{count(monitors.paused_monitors)} paused</dd>
        </div>
        <div>
          <dt>Open incidents</dt>
          <dd className="dashboard-value">
            <Link
              to="/app/incidents"
              aria-label={`${count(incidents.open_incidents)} open ${incidents.open_incidents === 1 ? "incident" : "incidents"}`}
              className={incidents.open_incidents > 0 ? "text-down" : undefined}
            >
              {count(incidents.open_incidents)}
            </Link>
          </dd>
        </div>
      </dl>
      <div className="dashboard-chart">
        <div className="dashboard-chart-head">
          <h2 id="dashboard-response-time">Response time</h2>
          <p>Average · {bucketLabels[overview.bucket]} · Local time</p>
        </div>
        <LatencyChart
          points={series.map(bucket => bucket.avg_response_time_ms)}
          labels={labels}
          timestamps={series.map(bucket => zonedDateTime(bucket.bucket_start))}
        />
        <p className="dashboard-coverage">
          <time dateTime={overview.from}>{dateTime(overview.from)}</time>
          <span aria-hidden> – </span><span className="sr-only"> to </span>
          <time dateTime={overview.to}>{dateTime(overview.to)}</time>
        </p>
      </div>
    </section>
  );
}

export function Dashboard() {
  const { request } = useAuth();
  const { id } = useOutletContext<User>();
  const [range, setRange] = useState<DashboardRange>("24h");
  const interval = refreshInterval(import.meta.env.VITE_DASHBOARD_REFRESH_SECONDS);
  const overview = useQuery({
    ...dashboardOverviewOptions(request, id, range),
    placeholderData: keepPreviousData,
    refetchInterval: query => isLiveRange(range) && query.state.data?.monitor_summary.active_monitors ? interval : false,
  });
  // The monitor list is independent of chart range. Keep it enabled during a range change.
  const total = overview.data?.monitor_summary.total_monitors;
  const hasMonitors = total !== undefined && total > 0;
  const monitors = useMonitorPage(id, 0, hasMonitors, interval);
  const dashboard = overview.isPlaceholderData ? undefined : overview.data;
  const refreshing = overview.isFetching || (hasMonitors && monitors.isFetching);
  const requestId = overview.error instanceof ApiError ? overview.error.requestId : null;
  const monitorPanel = total === undefined ? null : <MonitorOverview total={total} query={monitors} />;

  function refresh() {
    void overview.refetch({ cancelRefetch: false });
    if (hasMonitors) void monitors.refetch({ cancelRefetch: false });
  }

  return (
    <>
      <div className="dashboard-heading">
        <div>
          <h1>Dashboard</h1>
          <p>Uptime, response times, and monitor health.</p>
        </div>
        <div className="dashboard-actions">
          <div className="dashboard-ranges" role="group" aria-label="Time range">
            {dashboardRanges.map(option => (
              <button key={option} type="button" aria-pressed={option === range} onClick={() => setRange(option)}>
                {option}
              </button>
            ))}
          </div>
          <Button size="small" className="dashboard-refresh" aria-label="Refresh" title="Refresh dashboard"
            disabled={refreshing} onClick={refresh}>
            <RefreshCw size={15} aria-hidden /> <span>Refresh</span>
          </Button>
          <Link to={createMonitorPath} className="btn small primary">
            <Plus size={16} aria-hidden /> New monitor
          </Link>
        </div>
      </div>
      {(overview.isPending || overview.isPlaceholderData) && <DashboardLoading />}
      {overview.isError && (
        <div className="dashboard-panel">
          <ErrorState title={dashboard ? "Couldn’t refresh dashboard" : "Couldn’t load dashboard"}
            description={
              <>
                {dashboard ? "Showing the last available overview." : "Try refreshing the dashboard."}
                {requestId && <span className="block">Request ID {requestId}</span>}
              </>
            }
            action={<Button size="small" disabled={refreshing} onClick={refresh}>Try again</Button>}
          />
        </div>
      )}
      {dashboard && total === 0 && monitorPanel}
      {dashboard && <DashboardTrends key={dashboard.range} overview={dashboard} />}
      {hasMonitors && monitorPanel}
      {dashboard && total !== 0 && (
        <DashboardActivity incidents={dashboard.recent_incidents} attention={dashboard.monitors_requiring_attention} />
      )}
    </>
  );
}
