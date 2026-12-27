import { ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";
import { useState } from "react";
import { useOutletContext, useSearchParams } from "react-router";
import { ApiError, type User } from "../api/client";
import type { NotificationFilters as Filters } from "../api/notifications";
import { NotificationDetailsDialog } from "../features/notifications/NotificationDetailsDialog";
import { NotificationFilters } from "../features/notifications/NotificationFilters";
import { NotificationTable } from "../features/notifications/NotificationTable";
import { useNotifications } from "../features/notifications/useNotifications";
import { Button, EmptyState, ErrorState, Skeleton } from "../ui";

export function NotificationsPage() {
  const { id: userId } = useOutletContext<User>();
  const [params, setParams] = useSearchParams();
  const selected = params.get("notification");
  const [view, setView] = useState<{ filters: Filters; cursors: (string | null)[] }>({ filters: {}, cursors: [null] });
  const page = view.cursors.length;
  const query = useNotifications(userId, view.filters, view.cursors[page - 1]);
  const filtersActive = Object.values(view.filters).some(Boolean);
  const defaultWindow = !view.filters.from && !view.filters.to;
  const cursorError = page > 1 && query.error instanceof ApiError && query.error.status === 400;

  function selectNotification(id: string | null) {
    const next = new URLSearchParams(params);
    if (id === null) next.delete("notification");
    else next.set("notification", id);
    setParams(next, { replace: true });
  }

  return (
    <>
      <div className="dashboard-heading analytics-heading">
        <div><h1>Notifications</h1><p>Review incident email delivery.</p></div>
        <button type="button" className="workspace-icon" title="Refresh notifications" aria-label="Refresh notifications"
          disabled={query.isFetching} onClick={() => void query.refetch({ cancelRefetch: false })}>
          <RefreshCw size={16} aria-hidden />
        </button>
      </div>
      <NotificationFilters userId={userId} records={query.data?.items ?? []} filters={view.filters}
        onApply={filters => setView({ filters, cursors: [null] })} />
      <p className="notification-list-meta analytics-note">{defaultWindow ? "Last 24 hours · " : ""}Local time</p>
      <p className="sr-only" role="status">{query.data && query.isFetching ? "Refreshing notifications…" : ""}</p>
      <section className="dashboard-panel" aria-label="Notification delivery history">
        {query.isPending && <div className="notification-loading" role="status">
          <span className="sr-only">Loading notifications…</span><Skeleton /><Skeleton /><Skeleton />
        </div>}
        {query.error && <ErrorState title={query.data ? "Couldn’t refresh notifications" : "Couldn’t load notifications"}
          description={cursorError ? "This page is unavailable. Open the latest results to continue."
            : query.data ? "Showing the last available notifications." : "Try loading notification history again."}
          action={cursorError ? <Button size="small" onClick={() => setView({ ...view, cursors: [null] })}>Back to latest</Button>
            : <Button size="small" disabled={query.isFetching} onClick={() => void query.refetch()}>Try again</Button>} />}
        {query.data && query.data.items.length > 0 && (
          <NotificationTable items={query.data.items} onOpen={item => selectNotification(item.id)} />
        )}
        {query.data?.items.length === 0 && !query.isError && (
          <EmptyState title={filtersActive ? "No matching notifications" : "No recent notifications"}
            description={filtersActive ? "Try a different filter or date window." : "Incident emails appear here. Change the dates to review earlier activity."} />
        )}
        {(page > 1 || query.data?.next_cursor) && (
          <nav aria-label="Notification history pages" className="monitor-pagination">
            <span>Page {page}</span>
            <div>
              <Button size="small" disabled={page === 1} onClick={() => setView(current => ({
                ...current, cursors: current.cursors.slice(0, -1),
              }))}><ChevronLeft size={15} aria-hidden /> Previous</Button>
              <Button size="small" disabled={query.isFetching || !query.data?.next_cursor || cursorError} onClick={() => {
                const next = query.data?.next_cursor;
                if (next) setView(current => current.cursors.length === page
                  ? { ...current, cursors: [...current.cursors, next] } : current);
              }}>Next <ChevronRight size={15} aria-hidden /></Button>
            </div>
          </nav>
        )}
      </section>
      {selected !== null && <NotificationDetailsDialog key={selected} userId={userId}
        id={selected.toLowerCase()} onClose={() => selectNotification(null)} />}
    </>
  );
}
