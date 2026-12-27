import type { UseQueryResult } from "@tanstack/react-query";
import { Activity, ChevronRight, Plus } from "lucide-react";
import { Link } from "react-router";
import type { MonitorPage } from "../api/monitors";
import { createMonitorPath, monitorPageSize } from "../features/monitors/useMonitors";
import { Button, ErrorState, Skeleton, StatusIndicator } from "../ui";
import { dateTime, latency } from "./format";

export function MonitorOverview({ total, query }: {
  total: number;
  query: UseQueryResult<MonitorPage>;
}) {
  return (
    <section className="dashboard-panel" aria-labelledby="dashboard-monitors">
      <header className="dashboard-panel-head">
        <h2 id="dashboard-monitors">Monitors</h2>
        {total > 0 && <Link to="/app/monitors">Manage monitors</Link>}
      </header>
      {total === 0 ? (
        <div className="dashboard-onboarding">
          <span className="dashboard-onboarding-icon"><Activity size={24} aria-hidden /></span>
          <h3>Create your first monitor</h3>
          <p>Add an endpoint to start tracking uptime, response times, and incidents.</p>
          <Link className="btn small primary" to={createMonitorPath}>
            <Plus size={16} aria-hidden /> Create monitor
          </Link>
        </div>
      ) : (
        <>
          {query.isError && (
            <ErrorState title="Couldn’t load monitors"
              description={query.data ? "Showing the last monitor list." : undefined}
              action={<Button size="small" onClick={() => void query.refetch()} disabled={query.isFetching}>Retry monitors</Button>}
            />
          )}
          {query.isPending && <div className="dashboard-monitor-loading" role="status">
            <span className="sr-only">Loading monitors…</span>
            <Skeleton />
            <Skeleton />
          </div>}
          {query.data?.items.length === 0 && <p className="dashboard-blank">No monitors in this list.</p>}
          {query.data && query.data.items.length > 0 && (
            <>
              <div className="dashboard-monitor-row dashboard-monitor-head" aria-hidden>
                <span>Monitor</span>
                <span>Status</span>
                <span>Latest latency</span>
                <span className="dashboard-wide">Last HTTP status</span>
                <span className="dashboard-wide">Last checked</span>
              </div>
              <ul>
                {query.data.items.slice(0, monitorPageSize).map(monitor => (
                  <li key={monitor.id}>
                    <Link className="dashboard-monitor-row" to={`/app/monitors/${monitor.id}`}>
                      <span className="dashboard-monitor-name">
                        <strong>{monitor.name}</strong>
                        <span className="dashboard-subline" title={monitor.url}>{monitor.url}</span>
                      </span>
                      <StatusIndicator status={monitor.state?.status ?? null} paused={!monitor.is_active} />
                      <span><span className="sr-only">Latest latency </span>{latency(monitor.state?.last_response_time_ms)}</span>
                      <span className="dashboard-wide"><span className="sr-only">Last HTTP status </span>{monitor.state?.last_status_code ?? "Unavailable"}</span>
                      <span className="dashboard-wide">
                        <span className="sr-only">Last checked </span>
                        {monitor.state?.last_checked_at
                          ? <time dateTime={monitor.state.last_checked_at}>{dateTime(monitor.state.last_checked_at)}</time>
                          : "Unavailable"}
                      </span>
                      <ChevronRight size={15} aria-hidden className="text-muted" />
                    </Link>
                  </li>
                ))}
              </ul>
              {total > monitorPageSize && <p className="dashboard-list-note">Showing the newest {Math.min(query.data.items.length, monitorPageSize)} monitors.</p>}
            </>
          )}
        </>
      )}
    </section>
  );
}
