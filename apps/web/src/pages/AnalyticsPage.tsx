import { useState } from "react";
import { useOutletContext } from "react-router";
import type { User } from "../api/client";
import { dashboardRanges, type DashboardRange } from "../api/dashboard";
import { CheckOutcomes, ResponseTimeChart, TimeRangeSelector, UptimeChart } from "../features/analytics/AnalyticsCharts";
import { AnalyticsError, AnalyticsSkeleton } from "../features/analytics/AnalyticsState";
import { GlobalAnalyticsSummaryTiles } from "../features/analytics/AnalyticsSummary";
import { useGlobalAnalytics } from "../features/analytics/useAnalytics";
import { CheckHistoryTable } from "../features/monitors/CheckHistoryTable";

export function AnalyticsPage() {
  const { id: userId } = useOutletContext<User>();
  const [range, setRange] = useState<DashboardRange>("24h");
  const analytics = useGlobalAnalytics(userId, range);
  const data = analytics.data;

  return (
    <>
      <div className="dashboard-heading analytics-heading">
        <div><h1>Analytics</h1><p>Response times and check results across all monitors.</p></div>
        <TimeRangeSelector options={dashboardRanges} range={range} onChange={setRange} />
      </div>
      {analytics.isPending && <AnalyticsSkeleton label="Loading account analytics…" />}
      {analytics.error && <AnalyticsError error={analytics.error} hasData={Boolean(data)}
        refreshing={analytics.isFetching} retry={() => void analytics.refetch()} />}
      {data && (
        <>
          <section className="dashboard-panel" aria-label="Account performance">
            <GlobalAnalyticsSummaryTiles summary={data.check_summary} />
            <ResponseTimeChart key={range} series={data.time_series} coverage={data} />
          </section>
          <div className="analytics-split">
            <UptimeChart series={data.time_series} coverage={data} />
            <CheckOutcomes successful={data.check_summary.successful_checks} failed={data.check_summary.failed_checks} />
          </div>
        </>
      )}
      <p className="sr-only" role="status">{data && analytics.isFetching ? "Refreshing account analytics…" : ""}</p>
      <CheckHistoryTable userId={userId} range={range} cutoff={data?.raw_available_from} loading={analytics.isPending}
        poll={Boolean(data?.monitor_summary.active_monitors)} />
    </>
  );
}
