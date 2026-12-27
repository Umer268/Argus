import { ChevronLeft, ChevronRight, Filter } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { checkErrorLabels, type CheckFilters, type CheckRecord } from "../../api/checkHistory";
import { ApiError } from "../../api/client";
import { dateTime, dateTimeWithSeconds, latency, parseLocalDateTime } from "../../dashboard/format";
import { Button, ErrorState, Input, Select, Skeleton } from "../../ui";
import { hourMs } from "../analytics/useAnalytics";
import { useCheckHistory, type HistoryScope } from "../analytics/useCheckHistory";
import { monitorError, monitorsPath, useMonitorInventory } from "./useMonitors";

function CheckRows({ checks, accountWide }: { checks: CheckRecord[]; accountWide: boolean }) {
  return (
    <div className="checks-scroll">
      <table className="checks-table" aria-label="Check history">
        <thead><tr>
          {accountWide && <th scope="col">Monitor</th>}
          <th scope="col">Scheduled</th>
          <th scope="col">Started</th>
          <th scope="col">Result</th>
          <th scope="col">HTTP</th>
          <th scope="col">Latency</th>
          <th scope="col">Error category</th>
        </tr></thead>
        <tbody>{checks.map(check => (
          <tr key={check.id}>
            {accountWide && <td className="checks-monitor">
              <Link to={`${monitorsPath}/${encodeURIComponent(check.monitor_id)}`}>{check.monitor_name}</Link>
            </td>}
            <td><span className="checks-label">Scheduled</span>
              <time dateTime={check.scheduled_at}>{dateTimeWithSeconds(check.scheduled_at)}</time>
            </td>
            <td><span className="checks-label">Started</span>
              <time dateTime={check.started_at} title={`Completed ${dateTimeWithSeconds(check.completed_at)}`}>
                {dateTimeWithSeconds(check.started_at)}
              </time>
            </td>
            <td><span className="checks-label">Result</span>
              <span className={check.is_success ? undefined : "text-down"}>{check.is_success ? "Success" : "Failed"}</span>
            </td>
            <td><span className="checks-label">HTTP</span>{check.status_code ?? "No response"}</td>
            <td><span className="checks-label">Latency</span>{check.response_time_ms === null ? "—" : latency(check.response_time_ms)}</td>
            <td><span className="checks-label">Error category</span>{check.error_type ? checkErrorLabels[check.error_type] : "—"}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

function HistoryResults(scope: HistoryScope) {
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const page = cursors.length;
  const query = useCheckHistory(scope, cursors[page - 1]);
  const error = query.error;
  const cutoffError = error instanceof ApiError && error.code === "raw_history_unavailable" ? error.availableFrom : undefined;
  const rawFrom = query.data?.rawFrom ?? scope.cutoff;
  const next = query.data?.next_cursor;

  return (
    <>
      {rawFrom && <p className="analytics-note checks-note">Raw checks available from {dateTime(rawFrom)}.</p>}
      {query.data?.partial && !query.data.archived && (
        <p className="analytics-note checks-note">
          {scope.window ? "Older checks in this incident window have been archived."
            : "Older checks in this window have been archived. The trends above include available daily rollups."}
        </p>
      )}
      {query.data?.limited && <p className="analytics-note checks-note">Showing the last 30 days of this incident window.</p>}
      {query.isPending && <div className="checks-loading" role="status">
        <span className="sr-only">Loading check history…</span>
        {Array.from({ length: 4 }, (_, row) => <Skeleton key={row} />)}
      </div>}
      {query.data && query.isFetching && <p className="sr-only" role="status">Refreshing check history…</p>}
      {error && <ErrorState
        title={query.data ? "Couldn’t refresh checks" : "Couldn’t load checks"}
        description={cutoffError
          ? `The raw retention window has moved. Raw checks are available from ${dateTime(cutoffError)}.`
          : error instanceof ApiError && error.status === 400 ? "Check the filters and the requested time window."
            : monitorError(error, "Try refreshing check history.")}
        action={page > 1 && (cutoffError || (error instanceof ApiError && error.status === 400))
          ? <Button size="small" onClick={() => setCursors([null])}>Back to latest checks</Button>
          : <Button size="small" disabled={query.isFetching} onClick={() => void query.refetch()}>Try again</Button>}
      />}
      {query.data?.archived && <p className="dashboard-blank">{scope.window
        ? "Raw check history for this incident has expired."
        : "This window is outside raw retention. Choose more recent dates for individual checks."}</p>}
      {query.data && !query.data.archived && query.data.items.length === 0 && (
        <p className="dashboard-blank">No raw checks match this window and filters.</p>
      )}
      {query.data && query.data.items.length > 0 && <CheckRows checks={query.data.items} accountWide={!scope.monitorId} />}
      {(page > 1 || next) && (
        <nav aria-label="Check history pages" className="monitor-pagination">
          <span>Page {page}</span>
          <div>
            <Button size="small" disabled={page === 1} onClick={() => setCursors(current => current.slice(0, -1))}>
              <ChevronLeft size={15} aria-hidden /> Previous
            </Button>
            <Button size="small" disabled={!next || query.isFetching || Boolean(cutoffError)} onClick={() => {
              if (next) setCursors(current => current.length === page ? [...current, next] : current);
            }}>Next <ChevronRight size={15} aria-hidden /></Button>
          </div>
        </nav>
      )}
    </>
  );
}

function readFilters(form: HTMLFormElement, accountWide: boolean): CheckFilters | string {
  const formData = new FormData(form);
  const read = (name: string) => String(formData.get(name) ?? "").trim();
  const status = read("status_code");
  if (status && !/^[1-5][0-9]{2}$/.test(status)) return "Enter an HTTP status from 100 to 599.";
  const result = read("is_success");
  const category = read("error_type");
  const fromText = read("from");
  const toText = read("to");
  const from = fromText ? parseLocalDateTime(fromText) : undefined;
  const to = toText ? parseLocalDateTime(toText) : undefined;
  if ((fromText && !from) || (toText && !to)) return "Enter valid local dates and times.";
  const end = to?.getTime() ?? Date.now();
  if (from && (+from >= end || end - +from > 30 * 24 * hourMs)) {
    return "The start must precede the end and the window can be at most 30 days.";
  }
  return {
    monitor_id: accountWide ? read("monitor_id") || undefined : undefined,
    is_success: result === "true" || result === "false" ? result : undefined,
    error_type: Object.hasOwn(checkErrorLabels, category) ? category as keyof typeof checkErrorLabels : undefined,
    status_code: status || undefined,
    from: from?.toISOString(),
    to: to?.toISOString(),
  };
}

export function CheckHistoryTable({ loading = false, title = "Latest checks", ...scope }: Omit<HistoryScope, "filters"> & {
  loading?: boolean;
  title?: string;
}) {
  const [filters, setFilters] = useState<CheckFilters>({});
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const form = useRef<HTMLFormElement>(null);
  const inventory = useMonitorInventory(scope.userId, open && !scope.monitorId);
  const filterCount = Object.values(filters).filter(value => value !== undefined).length;

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next = readFilters(event.currentTarget, !scope.monitorId);
    if (typeof next === "string") setError(next);
    else {
      setError("");
      setFilters(next);
    }
  }

  return (
    <section className="dashboard-panel checks-panel" aria-label={title}>
      <header className="dashboard-panel-head">
        <h2>{title}</h2>
        <span className="analytics-note">Raw records · Local time</span>
      </header>
      {scope.window && <p className="analytics-note checks-note">Checks recorded for this monitor during the incident window. Check configuration versions are unavailable.</p>}
      <details className="checks-filters" onToggle={event => setOpen(event.currentTarget.open)}>
        <summary><Filter size={15} aria-hidden /> Filter checks{filterCount > 0 ? ` (${filterCount})` : ""}</summary>
        <form ref={form} noValidate onSubmit={apply}>
          {!scope.monitorId && (
            <>
              <Select label="Monitor" name="monitor_id">
                <option value="">All monitors</option>
                {inventory.data?.map(monitor => <option key={monitor.id} value={monitor.id}>{monitor.name}</option>)}
              </Select>
              {inventory.isFetching && <p className="analytics-note">Loading monitors…</p>}
              {inventory.isError && <p className="analytics-note">Monitor choices are unavailable. <button type="button"
                className="analytics-under" onClick={() => void inventory.refetch()}>Retry</button></p>}
            </>
          )}
          <Select label="Result" name="is_success"><option value="">All results</option><option value="true">Successful</option><option value="false">Failed</option></Select>
          <Input label="HTTP status code" name="status_code" inputMode="numeric" maxLength={3} placeholder="Any" />
          <Select label="Error category" name="error_type"><option value="">All categories</option>
            {Object.entries(checkErrorLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </Select>
          {!scope.window && <>
            <Input label="From (local time)" name="from" type="datetime-local" />
            <Input label="To (local time)" name="to" type="datetime-local" />
          </>}
          {error && <p role="alert" className="text-down">{error}</p>}
          <div className="checks-filter-actions">
            <Button size="small" onClick={() => { form.current?.reset(); setFilters({}); setError(""); }}>Clear</Button>
            <Button size="small" variant="primary" type="submit">Apply filters</Button>
          </div>
        </form>
      </details>
      {loading ? <div className="checks-loading" role="status">
        <span className="sr-only">Loading check history…</span><Skeleton /><Skeleton /><Skeleton />
      </div> : <HistoryResults key={JSON.stringify([scope.range, scope.cutoff, scope.window, filters])} {...scope} filters={filters} />}
    </section>
  );
}
