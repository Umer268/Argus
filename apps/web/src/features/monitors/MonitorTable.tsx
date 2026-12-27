import { ChevronRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import type { Monitor } from "../../api/monitors";
import { latency, uptime } from "../../dashboard/format";
import { Skeleton, StatusIndicator } from "../../ui";
import { UptimeCandles } from "../analytics/UptimeCandles";
import { useMonitorAnalytics } from "../analytics/useAnalytics";
import { MonitorActions, type MonitorAction } from "./MonitorActions";
import { monitorsPath } from "./useMonitors";

function MonitorColumns() {
  return (
    <div className="monitor-row monitor-columns" role="row">
      <span role="columnheader">Monitor</span>
      <span role="columnheader">Status</span>
      <span role="columnheader" className="monitor-uptime">Uptime</span>
      <span role="columnheader">Latency</span>
      <span role="columnheader" className="monitor-history">History · 24h</span>
      <span role="columnheader" aria-label="Actions" />
    </div>
  );
}

export function MonitorTableSkeleton() {
  return (
    <div role="status">
      <span className="sr-only">Loading monitors…</span>
      <div aria-hidden="true">
        <MonitorColumns />
        {Array.from({ length: 4 }, (_, row) => (
          <div className="monitor-row" key={row}>
            <div className="monitor-skeleton-endpoint"><Skeleton /><Skeleton /></div>
            <Skeleton className="monitor-skeleton-status" />
            <Skeleton className="monitor-skeleton-value monitor-uptime" />
            <Skeleton className="monitor-skeleton-value" />
            <Skeleton className="monitor-skeleton-history monitor-history" />
            <Skeleton className="monitor-skeleton-action" />
          </div>
        ))}
      </div>
    </div>
  );
}

function MonitorRow({ userId, monitor, onAction }: {
  userId: string;
  monitor: Monitor;
  onAction: (action: MonitorAction, monitor: Monitor) => void;
}) {
  const [requested, setRequested] = useState(false);
  const intent = useRef<number | undefined>(undefined);
  const history = useMonitorAnalytics(userId, monitor.id, "24h", { enabled: requested, poll: false });
  const percentage = history.data?.summary.uptime_percentage ?? null;

  useEffect(() => () => window.clearTimeout(intent.current), []);

  function startPreview() {
    if (!requested && !history.data) {
      window.clearTimeout(intent.current);
      intent.current = window.setTimeout(() => setRequested(true), 150);
    }
  }

  function activatePreview() {
    if (history.isError) {
      if (!history.isFetching) void history.refetch();
    } else {
      setRequested(true);
    }
  }

  return (
    <div className="monitor-row" role="row">
      <div role="cell" className="monitor-endpoint">
        <Link to={`${monitorsPath}/${encodeURIComponent(monitor.id)}`}>
          <strong>{monitor.name}</strong>
          <span title={monitor.url}>{monitor.url.replace(/^https?:\/\//i, "")}</span>
        </Link>
      </div>
      <div role="cell" className="monitor-health">
        <StatusIndicator status={monitor.state?.status ?? null} paused={!monitor.is_active} upLabel="Up" />
      </div>
      <div role="cell" className={`monitor-uptime${percentage === null ? " monitor-missing" : ""}`}>
        {percentage === null ? <><span aria-hidden>—</span><span className="sr-only">Unavailable</span></> : uptime(percentage)}
      </div>
      <div role="cell" className="monitor-latency">
        {monitor.state?.last_response_time_ms == null
          ? <><span aria-hidden>—</span><span className="sr-only">Unavailable</span></>
          : latency(monitor.state.last_response_time_ms)}
      </div>
      <div role="cell" className="monitor-history" onPointerEnter={startPreview} onPointerLeave={() => window.clearTimeout(intent.current)}>
        <UptimeCandles
          series={history.data?.time_series}
          end={history.data?.to}
          label={`24-hour uptime history for ${monitor.name}`}
          loading={history.isFetching}
          hint={history.data ? undefined : history.isError ? "Uptime history is unavailable. Press Enter or click to retry."
            : "Hover or focus to load the last 24 hours of uptime."}
          onActivate={activatePreview}
        />
      </div>
      <div role="cell" className="monitor-row-actions">
        <MonitorActions monitor={monitor} onSelect={action => onAction(action, monitor)} />
        <ChevronRight className="monitor-chevron" size={15} aria-hidden />
      </div>
    </div>
  );
}

export function MonitorTable({ userId, monitors, onAction }: {
  userId: string;
  monitors: Monitor[];
  onAction: (action: MonitorAction, monitor: Monitor) => void;
}) {
  return (
    <div className="monitor-table" role="table" aria-label="Monitors">
      <MonitorColumns />
      {monitors.map(monitor => <MonitorRow key={monitor.id} userId={userId} monitor={monitor} onAction={onAction} />)}
    </div>
  );
}
