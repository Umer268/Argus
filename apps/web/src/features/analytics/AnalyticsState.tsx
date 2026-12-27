import { Button, ErrorState, Skeleton } from "../../ui";
import { monitorError } from "../monitors/useMonitors";

export function AnalyticsSkeleton({ label }: { label: string }) {
  return (
    <div className="dashboard-panel" role="status">
      <span className="sr-only">{label}</span>
      <div className="dashboard-ledger">
        {Array.from({ length: 4 }, (_, column) => <div key={column}>
          <Skeleton className="w-24 max-w-full" /><Skeleton className="mt-3 h-7 w-16 max-w-full" />
        </div>)}
      </div>
      <div className="dashboard-chart"><h2>Response time</h2><Skeleton className="mt-5 h-40" /></div>
    </div>
  );
}

export function AnalyticsError({ error, hasData, refreshing, retry }: {
  error: Error;
  hasData: boolean;
  refreshing: boolean;
  retry: () => void;
}) {
  return (
    <div className="dashboard-panel">
      <ErrorState title={hasData ? "Couldn’t refresh analytics" : "Couldn’t load analytics"}
        description={hasData ? "Showing the last available measurements." : monitorError(error, "Try loading this range again.")}
        action={<Button size="small" disabled={refreshing} onClick={retry}>Try again</Button>} />
    </div>
  );
}
