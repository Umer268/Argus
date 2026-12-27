import { ChevronLeft, ChevronRight, Plus, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { useOutletContext, useSearchParams } from "react-router";
import type { User } from "../api/client";
import type { Monitor, MonitorStatus } from "../api/monitors";
import { ConfirmMonitorAction, type MonitorAction } from "../features/monitors/MonitorActions";
import { MonitorDialog } from "../features/monitors/MonitorDialog";
import { MonitorTable, MonitorTableSkeleton } from "../features/monitors/MonitorTable";
import { monitorError, monitorPageSize, useMonitors } from "../features/monitors/useMonitors";
import { Button, EmptyState, ErrorState, Input, Select } from "../ui";

const healthOptions: Record<MonitorStatus, string> = {
  UP: "Up", DOWN: "Down", SUSPECT: "Suspect", UNKNOWN: "Unknown",
};
const outcomes = { create: "created", edit: "updated", pause: "paused", resume: "resumed", delete: "deleted" };
type StatusFilter = "all" | "active" | "paused" | MonitorStatus;

function matchesStatus(monitor: Monitor, filter: StatusFilter) {
  if (filter === "all") return true;
  if (filter === "paused") return !monitor.is_active;
  return monitor.is_active && (filter === "active" || (monitor.state?.status ?? "UNKNOWN") === filter);
}

export function MonitorsPage() {
  const { id: userId } = useOutletContext<User>();
  const [params, setParams] = useSearchParams();
  const creating = params.get("create") === "1";
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [page, setPage] = useState(0);
  const [selection, setSelection] = useState<{ action: MonitorAction; monitor: Monitor }>();
  const [feedback, setFeedback] = useState("");

  useEffect(() => {
    if (!feedback) return;
    const timeout = window.setTimeout(() => setFeedback(""), 4000);
    return () => window.clearTimeout(timeout);
  }, [feedback]);

  const term = search.trim().toLowerCase();
  const filtering = term !== "" || status !== "all";
  const { paged, inventory } = useMonitors(userId, page, filtering);
  const list = filtering ? inventory : paged;
  // Returning to All statuses can expose a page cached before the filtered inventory was loaded.
  const showInventory = filtering || (inventory.data !== undefined && inventory.dataUpdatedAt >= paged.dataUpdatedAt);
  const hasData = (showInventory ? inventory.data : paged.data) !== undefined;
  const matches = inventory.data?.filter(monitor =>
    (term === "" || monitor.name.toLowerCase().includes(term) || monitor.url.toLowerCase().includes(term)) &&
    matchesStatus(monitor, status)
  ) ?? [];
  const currentPage = showInventory ? Math.min(page, Math.max(0, Math.ceil(matches.length / monitorPageSize) - 1)) : page;
  const start = currentPage * monitorPageSize;
  const rows = showInventory ? matches.slice(start, start + monitorPageSize) : paged.data?.items.slice(0, monitorPageSize) ?? [];
  const hasNext = showInventory ? start + monitorPageSize < matches.length : (paged.data?.items.length ?? 0) > monitorPageSize;
  const workspaceEmpty = showInventory ? inventory.data?.length === 0 : page === 0 && paged.data?.items.length === 0;

  function setCreating(open: boolean) {
    const next = new URLSearchParams(params);
    if (open) {
      setFeedback("");
      next.set("create", "1");
    } else {
      next.delete("create");
    }
    setParams(next, { replace: true });
  }

  function clearFilters() {
    setSearch("");
    setStatus("all");
    setPage(0);
  }

  function finish(action: keyof typeof outcomes, name: string) {
    setFeedback(`${name} was ${outcomes[action]}.`);
    if (action === "create" || action === "delete") setPage(0);
    if (action === "create") setCreating(false);
    else setSelection(undefined);
  }

  return (
    <>
      <div className="dashboard-heading monitor-heading">
        <div><h1>Monitors</h1><p>Manage checks and inspect individual endpoints.</p></div>
        <div className="dashboard-actions">
          <button type="button" className="workspace-icon monitor-refresh" title="Refresh monitors" aria-label="Refresh"
            disabled={list.isFetching} onClick={() => void list.refetch({ cancelRefetch: false })}>
            <RefreshCw size={16} aria-hidden />
          </button>
          <Button size="small" variant="primary" onClick={() => setCreating(true)}>
            <Plus size={16} aria-hidden /> New monitor
          </Button>
        </div>
      </div>
      <div className="monitor-toolbar">
        <Input label={<span className="sr-only">Search monitors</span>} type="search" placeholder="Search name or URL" value={search}
          onChange={event => { setSearch(event.target.value); setPage(0); }} />
        <Select label={<span className="sr-only">Filter by status</span>} value={status} onChange={event => {
          setStatus(event.target.value as StatusFilter);
          setPage(0);
        }}>
          <option value="all">All statuses</option>
          {Object.entries(healthOptions).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          <option value="active">Active</option>
          <option value="paused">Paused</option>
        </Select>
      </div>
      <div className="monitor-feedback" role="status">{feedback}</div>
      <p className="sr-only" role="status">{hasData && list.isFetching ? "Refreshing monitors…" : ""}</p>

      <section className="monitor-list" aria-label="Monitor list">
        {!hasData && list.isPending && <MonitorTableSkeleton />}
        {list.isError && (
          <ErrorState title={hasData ? "Couldn’t refresh monitors" : "Couldn’t load monitors"}
            description={monitorError(list.error, "Try refreshing the monitor list.")}
            action={<Button size="small" disabled={list.isFetching} onClick={() => void list.refetch()}>Try again</Button>} />
        )}
        {hasData && rows.length > 0 && <MonitorTable userId={userId} monitors={rows} onAction={(action, monitor) => {
          setFeedback("");
          setSelection({ action, monitor });
        }} />}
        {hasData && rows.length === 0 && !list.isError && (
          workspaceEmpty ? (
            <EmptyState title="Create your first monitor" description="Add a public endpoint to start monitoring."
              action={<Button variant="primary" onClick={() => setCreating(true)}>Create monitor</Button>} />
          ) : filtering ? (
            <EmptyState title="No matching monitors" description="Try a different name, URL, or filter."
              action={<Button onClick={clearFilters}>Clear filters</Button>} />
          ) : (
            <EmptyState title="No monitors on this page"
              action={<Button onClick={() => setPage(0)}>Back to first page</Button>} />
          )
        )}
        {hasData && (hasNext || currentPage > 0) && (
          <nav className="monitor-pagination" aria-label="Monitor pages">
            <span>{rows.length ? `${start + 1}–${start + rows.length}` : `Page ${currentPage + 1}`}
              {filtering && ` of ${matches.length}`}</span>
            <div>
              <Button size="small" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>
                <ChevronLeft size={15} aria-hidden /> Previous
              </Button>
              <Button size="small" disabled={!hasNext} onClick={() => setPage(currentPage + 1)}>
                Next <ChevronRight size={15} aria-hidden />
              </Button>
            </div>
          </nav>
        )}
      </section>

      {creating ? (
        <MonitorDialog key="create" userId={userId} onClose={() => setCreating(false)} onSaved={monitor => finish("create", monitor.name)} />
      ) : selection?.action === "edit" ? (
        <MonitorDialog key={selection.monitor.id} userId={userId} monitorId={selection.monitor.id} onClose={() => setSelection(undefined)}
          onSaved={monitor => finish("edit", monitor.name)} />
      ) : selection && (
        <ConfirmMonitorAction userId={userId} monitor={selection.monitor} action={selection.action}
          onClose={() => setSelection(undefined)} onDone={() => finish(selection.action, selection.monitor.name)} />
      )}
    </>
  );
}
