import { useQuery } from "@tanstack/react-query";
import { useAuth } from "../../auth/AuthProvider";
import { count } from "../../dashboard/format";
import { Button, ErrorState, Skeleton } from "../../ui";
import { dashboardOverviewOptions } from "../analytics/useAnalytics";

export function MonitorUsage({ userId }: { userId: string }) {
  const { request } = useAuth();
  const query = useQuery({
    ...dashboardOverviewOptions(request, userId, "24h"),
    select: overview => overview.monitor_summary,
    refetchInterval: false,
  });
  const summary = query.data;

  return (
    <section className="dashboard-panel settings-panel" aria-labelledby="settings-usage">
      <h2 id="settings-usage">Monitor usage</h2>
      {query.isPending && <div className="settings-loading" role="status">
        <span className="sr-only">Loading monitor usage…</span><Skeleton />
      </div>}
      {query.error && <ErrorState title={summary ? "Couldn’t refresh monitor usage" : "Couldn’t load monitor usage"}
        description={summary ? "Showing the last available counts." : undefined}
        action={<Button size="small" disabled={query.isFetching} onClick={() => void query.refetch()}>Try again</Button>} />}
      {summary && <dl className="settings-usage">
        <div><dt>Total monitors</dt><dd>{count(summary.total_monitors)}</dd></div>
        <div><dt>Active</dt><dd>{count(summary.active_monitors)}</dd></div>
        <div><dt>Paused</dt><dd>{count(summary.paused_monitors)}</dd></div>
      </dl>}
      {query.isSuccess && !summary && <p className="settings-note">Monitor usage is unavailable.</p>}
    </section>
  );
}
