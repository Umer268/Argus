import { Pause, Pencil, Play } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link, useNavigate, useOutletContext, useParams } from "react-router";
import { monitorRanges, type AnalyticsRange } from "../api/analytics";
import { ApiError, type User } from "../api/client";
import { CheckOutcomes, ResponseTimeChart, StatusCodeDistribution, TimeRangeSelector, UptimeHistory } from "../features/analytics/AnalyticsCharts";
import { AnalyticsError, AnalyticsSkeleton } from "../features/analytics/AnalyticsState";
import { MonitorAnalyticsSummaryTiles } from "../features/analytics/AnalyticsSummary";
import { useMonitorAnalytics } from "../features/analytics/useAnalytics";
import { CheckHistoryTable } from "../features/monitors/CheckHistoryTable";
import { ConfirmMonitorAction, type MonitorAction } from "../features/monitors/MonitorActions";
import { MonitorDialog } from "../features/monitors/MonitorDialog";
import { MonitorConfiguration } from "../features/monitors/MonitorOverview";
import { monitorError, monitorsPath, useMonitorConfig } from "../features/monitors/useMonitors";
import { Button, ErrorState, StatusIndicator } from "../ui";

function MonitorTrends({ userId, monitorId, range, active, configuration }: {
  userId: string;
  monitorId: string;
  range: AnalyticsRange;
  active: boolean;
  configuration: ReactNode;
}) {
  const analytics = useMonitorAnalytics(userId, monitorId, range, { poll: active });
  const data = analytics.data;

  return (
    <>
      {analytics.isPending && <AnalyticsSkeleton label="Loading monitor analytics…" />}
      {analytics.error && <AnalyticsError error={analytics.error} hasData={Boolean(data)}
        refreshing={analytics.isFetching} retry={() => void analytics.refetch()} />}
      {data && (
        <section className="dashboard-panel" aria-label="Monitor performance">
          <MonitorAnalyticsSummaryTiles summary={data.summary} />
          <UptimeHistory series={data.time_series} coverage={data} />
          <ResponseTimeChart key={range} series={data.time_series} coverage={data} showArchiveNote />
        </section>
      )}
      <p className="sr-only" role="status">{data && analytics.isFetching ? "Refreshing monitor analytics…" : ""}</p>
      <div className="analytics-split">
        <CheckHistoryTable userId={userId} monitorId={monitorId} range={range} cutoff={data?.raw_available_from}
          loading={analytics.isPending} poll={active} />
        {configuration}
      </div>
      {data && <div className="analytics-split">
        <CheckOutcomes successful={data.summary.successful_checks} failed={data.summary.failed_checks} />
        <StatusCodeDistribution distribution={data.status_code_distribution} />
      </div>}
    </>
  );
}

function MonitorDetails({ id }: { id: string }) {
  const { id: userId } = useOutletContext<User>();
  const navigate = useNavigate();
  const config = useMonitorConfig(userId, id, true);
  const [range, setRange] = useState<AnalyticsRange>("24h");
  const [action, setAction] = useState<MonitorAction>();
  const monitor = config.data;
  const unavailable = config.error instanceof ApiError && [400, 403, 404].includes(config.error.status);

  if (config.isPending) return <AnalyticsSkeleton label="Loading monitor…" />;
  if (!monitor || unavailable) {
    return (
      <ErrorState title="Monitor unavailable" description={config.error && monitorError(config.error, "Try loading the monitor again.")}
        action={<div className="flex justify-center gap-2">
          <Link className="btn small secondary" to={monitorsPath}>All monitors</Link>
          {!unavailable && <Button size="small" disabled={config.isFetching} onClick={() => void config.refetch()}>Try again</Button>}
        </div>} />
    );
  }

  return (
    <>
      <div className="dashboard-heading analytics-heading">
        <div className="analytics-heading-copy"><h1>{monitor.name}</h1><p>{monitor.method} {monitor.url}</p></div>
        <div className="dashboard-actions">
          <Button size="small" onClick={() => setAction("edit")}><Pencil size={15} aria-hidden /> Edit</Button>
          {monitor.is_active
            ? <Button size="small" onClick={() => setAction("pause")}><Pause size={15} aria-hidden /> Pause</Button>
            : <Button size="small" variant="primary" onClick={() => setAction("resume")}><Play size={15} aria-hidden /> Resume</Button>}
        </div>
      </div>
      <div className="analytics-toolbar">
        <StatusIndicator status={monitor.state?.status ?? null} paused={!monitor.is_active} upLabel="Up" />
        <TimeRangeSelector options={monitorRanges} range={range} onChange={setRange} />
      </div>
      {config.error && <p className="analytics-note analytics-load-warning" role="alert">Couldn’t refresh the monitor configuration. Showing the last available settings.</p>}
      <p className="sr-only" role="status">{config.isFetching ? "Refreshing monitor configuration…" : ""}</p>
      <MonitorTrends userId={userId} monitorId={id} range={range} active={monitor.is_active}
        configuration={<MonitorConfiguration monitor={monitor} onDelete={() => setAction("delete")} />} />
      {action === "edit"
        ? <MonitorDialog userId={userId} monitorId={id} onClose={() => setAction(undefined)} onSaved={() => setAction(undefined)} />
        : action && <ConfirmMonitorAction userId={userId} action={action} monitor={monitor}
          onClose={() => setAction(undefined)}
          onDone={() => {
            setAction(undefined);
            if (action === "delete") navigate(monitorsPath, { replace: true });
          }} />}
    </>
  );
}

export function MonitorDetailsPage() {
  const { monitorId } = useParams<"monitorId">();
  return monitorId && <MonitorDetails key={monitorId} id={monitorId} />;
}
