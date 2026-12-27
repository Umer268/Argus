import { QueryClient, QueryClientProvider, focusManager } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { User } from "../api/client";
import type { DashboardIncident, DashboardOverview } from "../api/dashboard";
import type { IncidentNotification } from "../api/notifications";
import { AuthProvider } from "../auth/AuthProvider";
import { AppRoutes } from "../routes";

vi.mock("../landing/WaveBackground", () => ({ WaveBackground: () => null }));

const now = "2026-12-27T12:00:00.000Z";
const overviewPath = "/api/v1/dashboard/overview";
const monitorPath = "/api/v1/monitors/inventory";
const listPath = "/app/incidents";
const open: DashboardIncident = {
  id: "00000000-0000-4000-8000-000000000001", monitor_id: "inventory", monitor_name: "Inventory API",
  started_at: "2026-12-27T11:58:00.000Z", detected_at: "2026-12-27T11:59:01.000001Z",
  failure_reason: "UNEXPECTED_STATUS", status: "OPEN", resolved_at: null, resolution_reason: null,
};
const recovered: DashboardIncident = {
  ...open, id: "00000000-0000-4000-8000-000000000002",
  started_at: "2026-12-26T11:58:00.000001Z", detected_at: "2026-12-26T11:59:01.000002Z",
  status: "CLOSED", resolved_at: "2026-12-26T12:00:37.000003Z", resolution_reason: "RECOVERED",
};
const closed: DashboardIncident = {
  ...recovered, id: "00000000-0000-4000-8000-000000000003", monitor_id: "billing", monitor_name: "Billing API",
  resolution_reason: "CONFIGURATION_CHANGED",
};
const deletedId = "00000000-0000-4000-8000-000000000004";
const foreignId = "00000000-0000-4000-8000-000000000005";
const owner: User = {
  id: "incident-owner", name: "Alex Morgan", email: "alex@example.test", avatar_url: null,
  email_verified_at: now, created_at: now, updated_at: now,
};
const other = { ...owner, id: "other-owner", name: "Jordan Taylor", email: "jordan@example.test" };
const monitor = { id: open.monitor_id, name: open.monitor_name, url: "https://inventory.example.test/health" };

function overview(incidents = [open, recovered, closed], cutoff: string | null = null): DashboardOverview {
  return {
    range: "24h", bucket: "1h", from: "2026-12-26T12:00:00.000Z", to: now, raw_available_from: cutoff,
    monitor_summary: { total_monitors: 8, active_monitors: 8, paused_monitors: 0, up_monitors: 1, down_monitors: 7,
      suspect_monitors: 0, unknown_monitors: 0 },
    check_summary: { total_checks: 0, successful_checks: 0, failed_checks: 0, uptime_percentage: null,
      avg_response_time_ms: null, p95_response_time_ms: null, latency_sample_count: 0 },
    incident_summary: { open_incidents: incidents.length ? 7 : 0, opened_incidents: 2, recovered_incidents: 1 },
    recent_incidents: incidents, monitors_requiring_attention: [], time_series: [],
  };
}

function notification(incidentId: string, monitorName = open.monitor_name): IncidentNotification & { recipient: string } {
  return {
    id: "note-1", incident_id: incidentId, monitor_id: open.monitor_id, monitor_name: monitorName, event_type: "OPENED",
    channel: "EMAIL", status: "SENT", attempts: 1, created_at: "2026-12-26T11:59:01.000001Z",
    sent_at: "2026-12-26T11:59:02.000Z", completed_at: "2026-12-26T11:59:02.000Z", recipient: "private@example.test",
  };
}

function relatedCheck(passed: boolean) {
  return {
    id: passed ? "9007199254740992" : "9007199254740993", monitor_id: open.monitor_id, monitor_name: open.monitor_name,
    scheduled_at: recovered.started_at, started_at: recovered.started_at, completed_at: recovered.detected_at,
    is_success: passed, status_code: passed ? 200 : 503, response_time_ms: 45, error_type: passed ? null : "UNEXPECTED_STATUS",
    error_message: null, response_size_bytes: "25",
  };
}

const api = vi.fn<typeof fetch>();
let account: User;
let route: (url: URL) => Response | Promise<Response>;
const json = (data: unknown, status = 200) => Response.json(data, { status });

function defaultRoute(url: URL) {
  switch (url.pathname) {
    case overviewPath: return json(overview());
    case "/api/v1/monitors": return json({ items: [monitor], limit: 100, offset: 0 });
    case monitorPath: return json(monitor);
    case `${monitorPath}/checks`: return json(url.searchParams.has("cursor")
      ? { items: [relatedCheck(true)], next_cursor: null } : { items: [relatedCheck(false)], next_cursor: "opaque+token" });
    case "/api/v1/notifications": return json({ items: url.searchParams.get("incident_id") === recovered.id
      ? [notification(recovered.id)] : [], next_cursor: null });
    default: return json({ error: "not_found" }, 404);
  }
}

function requests(path: string) {
  return api.mock.calls.map(([url]) => new URL(String(url), "http://localhost")).filter(url => url.pathname === path);
}

function renderPage(path = listPath) {
  const cache = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: false } } });
  render(<QueryClientProvider client={cache}>
    <MemoryRouter initialEntries={[path]}><AuthProvider><AppRoutes /></AuthProvider></MemoryRouter>
  </QueryClientProvider>);
  return cache;
}

const detailPath = (id: string) => `${listPath}/${id}`;

beforeEach(() => {
  account = owner;
  route = defaultRoute;
  vi.spyOn(Date, "now").mockReturnValue(Date.parse(now));
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.stubEnv("VITE_GOOGLE_CLIENT_ID", "");
  api.mockReset().mockImplementation(async (input, options) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === "/api/v1/auth/refresh") return json({ accessToken: account.id });
    if (url.pathname === "/api/v1/auth/me") return json(account);
    if (url.pathname === "/api/v1/auth/logout") return new Response(null, { status: 204 });
    if (url.pathname === "/api/v1/auth/login") {
      account = other;
      return json({ accessToken: other.id, user: other });
    }
    expect(new Headers(options?.headers).get("Authorization")).toBe(`Bearer ${account.id}`);
    return route(url);
  });
  vi.stubGlobal("fetch", api);
});

afterEach(() => {
  cleanup();
  focusManager.setFocused(undefined);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("renders real recent incidents and filters them by status, monitor and detection date", async () => {
  renderPage();
  const list = within(await screen.findByRole("list", { name: "Recent incidents" }));
  expect(list.getAllByRole("listitem")).toHaveLength(3);
  expect(screen.getByText("7 open now")).toBeTruthy();
  expect(await list.findAllByText(monitor.url)).toHaveLength(2);
  expect(list.getByText("Configuration changed")).toBeTruthy();
  expect(list.getByText("Recovered")).toBeTruthy();
  expect(list.getAllByText("2m 37s")).toHaveLength(2);
  expect(list.getAllByText("Detected")).toHaveLength(3);
  fireEvent.click(screen.getByRole("button", { name: "Open" }));
  expect(list.getAllByRole("listitem")).toHaveLength(1);
  expect(list.getByRole("link").getAttribute("href")).toBe(detailPath(open.id));
  fireEvent.click(screen.getByRole("button", { name: "Closed" }));
  expect(list.getAllByRole("listitem")).toHaveLength(2);
  fireEvent.change(screen.getByLabelText("Monitor"), { target: { value: "billing" } });
  expect(list.getByRole("link").getAttribute("href")).toBe(detailPath(closed.id));
  fireEvent.change(screen.getByLabelText("Detected from (local date)"), { target: { value: "2027-01-01" } });
  expect(screen.getByText("No matching incidents")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(within(screen.getByRole("list", { name: "Recent incidents" })).getAllByRole("listitem")).toHaveLength(3);
  expect(screen.queryByRole("button", { name: "Next" })).toBeNull();
  expect(requests(overviewPath)).toHaveLength(1);
  expect(requests("/api/v1/monitors")).toHaveLength(1);
  expect(requests(monitorPath)).toHaveLength(0);
});

it("filters by the local calendar date of detection around midnight", async () => {
  const localMidnight = new Date("2026-12-26T00:00");
  // Pick the edge of December 26 that lands on a different UTC day in non-UTC zones.
  const detectedAt = localMidnight.getTimezoneOffset() > 0 ? new Date("2026-12-26T23:59") : localMidnight;
  const incident = {
    ...closed, started_at: new Date(+detectedAt - 60_000).toISOString(), detected_at: detectedAt.toISOString(),
    resolved_at: new Date(+detectedAt + 60_000).toISOString(),
  };
  route = url => url.pathname === overviewPath ? json(overview([incident])) : defaultRoute(url);
  renderPage();
  await screen.findByRole("list", { name: "Recent incidents" });
  fireEvent.change(screen.getByLabelText("Detected from (local date)"), { target: { value: "2026-12-26" } });
  fireEvent.change(screen.getByLabelText("Detected through (local date)"), { target: { value: "2026-12-26" } });
  expect(within(screen.getByRole("list", { name: "Recent incidents" })).getByRole("link").getAttribute("href")).toBe(detailPath(closed.id));
  expect(requests(overviewPath)).toHaveLength(1);
});

it("opens a recovered incident, shows actual timeline events and uses the check-history cursor", async () => {
  const cache = renderPage();
  fireEvent.click(await screen.findByRole("link", { name: /Inventory API.*Recovered/ }));
  expect(await screen.findByRole("heading", { name: open.monitor_name })).toBeTruthy();
  const timeline = within(screen.getByRole("region", { name: "Incident timeline" }));
  expect(timeline.getByText("First observed failure")).toBeTruthy();
  expect(timeline.getByText("Incident detected")).toBeTruthy();
  const firstFailure = timeline.getByText("First observed failure").parentElement?.querySelector("time");
  const localTimestamp = new Intl.DateTimeFormat(undefined, {
    year: "numeric", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
  expect(firstFailure?.dateTime).toBe(recovered.started_at);
  expect(firstFailure?.textContent).toBe(localTimestamp.format(new Date(recovered.started_at)));
  expect(timeline.getByText("Monitor recovered")).toBeTruthy();
  expect(await timeline.findByText("Accepted by provider")).toBeTruthy();
  expect(timeline.getAllByRole("listitem").map(item => item.querySelector("strong")?.textContent)).toEqual([
    "First observed failure", "Incident detected", "Incident opened email created", "Accepted by provider", "Monitor recovered",
  ]);
  expect(screen.queryByText("private@example.test")).toBeNull();
  expect(JSON.stringify(cache.getQueriesData({ queryKey: ["incident-notifications"] }))).not.toContain("private@example.test");
  expect((await screen.findByRole("link", { name: "View monitor" })).getAttribute("href")).toBe("/app/monitors/inventory");
  const check = within(await screen.findByRole("table", { name: "Check history" }));
  for (const value of ["503", "Failed", "45 ms", "Unexpected HTTP status"]) expect(check.getByText(value)).toBeTruthy();
  const [firstPage] = requests(`${monitorPath}/checks`);
  expect(firstPage.searchParams.get("from")).toBe(recovered.started_at);
  expect(firstPage.searchParams.get("to")).toBe(recovered.resolved_at);
  const pages = within(screen.getByRole("navigation", { name: "Check history pages" }));
  fireEvent.click(pages.getByRole("button", { name: "Next" }));
  expect(await screen.findByText("Success")).toBeTruthy();
  expect([...requests(`${monitorPath}/checks`).at(-1)!.searchParams]).toEqual([["cursor", "opaque+token"]]);
  fireEvent.click(pages.getByRole("button", { name: "Previous" }));
  expect(await screen.findByText("503")).toBeTruthy();
  expect(requests(overviewPath)).toHaveLength(1);
});

it("preserves an administrative closure when the current monitor is unavailable", async () => {
  renderPage(detailPath(closed.id));
  const timeline = within(await screen.findByRole("region", { name: "Incident timeline" }));
  expect(timeline.getByText("Incident closed")).toBeTruthy();
  expect(timeline.getByText("Configuration changed")).toBeTruthy();
  expect(timeline.queryByText("Monitor recovered")).toBeNull();
  expect(screen.getByText("Monitor details are unavailable.")).toBeTruthy();
  expect(screen.queryByRole("link", { name: "View monitor" })).toBeNull();
});

it("ticks duration locally and polls active records only while focused", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse(now));
  vi.spyOn(Date, "now").mockImplementation(() => new Date().getTime());
  focusManager.setFocused(true);
  renderPage(detailPath(open.id));
  await act(() => vi.advanceTimersByTimeAsync(100));
  expect(screen.getByText("2m 0s")).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  expect(screen.getByText("2m 1s")).toBeTruthy();
  expect(requests(overviewPath)).toHaveLength(1);
  focusManager.setFocused(false);
  await act(() => vi.advanceTimersByTimeAsync(30_000));
  expect(requests(overviewPath)).toHaveLength(1);
  route = url => url.pathname === overviewPath ? json(overview([{ ...open, status: "CLOSED", resolved_at: now, resolution_reason: "RECOVERED" }])) : defaultRoute(url);
  await act(async () => { focusManager.setFocused(true); });
  await act(() => vi.advanceTimersByTimeAsync(30_000));
  expect(screen.getByText("Monitor recovered")).toBeTruthy();
  const requestsAfterRecovery = requests(overviewPath).length;
  expect(requestsAfterRecovery).toBeGreaterThan(1);
  await act(() => vi.advanceTimersByTimeAsync(30_000));
  expect(requests(overviewPath)).toHaveLength(requestsAfterRecovery);
});

it("explains when an incident predates the raw check retention window", async () => {
  route = url => url.pathname === overviewPath ? json(overview([recovered], now)) : defaultRoute(url);
  renderPage(detailPath(recovered.id));
  expect(await screen.findByText("Raw check history for this incident has expired.")).toBeTruthy();
  expect(screen.getByText("Monitor recovered")).toBeTruthy();
  expect(requests(`${monitorPath}/checks`)).toHaveLength(0);
});

it("shows retained notifications for a deleted monitor without constructing an incident record", async () => {
  route = url => url.pathname === "/api/v1/notifications"
    ? json({ items: [notification(deletedId, "Deleted monitor")], next_cursor: null }) : defaultRoute(url);
  renderPage(detailPath(deletedId));
  expect(await screen.findByRole("heading", { name: "Incident record unavailable" })).toBeTruthy();
  expect(screen.getByText("Deleted monitor")).toBeTruthy();
  expect(screen.getByText("Accepted by provider")).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Incident timeline" })).toBeNull();
  expect(screen.queryByRole("link", { name: "View monitor" })).toBeNull();
  expect(requests(monitorPath)).toHaveLength(0);
  expect(requests("/api/v1/notifications")[0].searchParams.get("incident_id")).toBe(deletedId);
});

it.each([foreignId, "bad-id"])("shows the same unavailable state for missing or unauthorized links", async id => {
  renderPage(detailPath(id));
  expect(await screen.findByText("Incident unavailable")).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Incident details" })).toBeNull();
  expect(requests("/api/v1/notifications")).toHaveLength(id === foreignId ? 1 : 0);
});

it("keeps incident and related notification caches isolated when switching accounts", async () => {
  route = url => account.id === other.id && url.pathname === overviewPath ? json(overview([])) : defaultRoute(url);
  const cache = renderPage(detailPath(recovered.id));
  expect(await within(await screen.findByRole("region", { name: "Related notifications" })).findByText("Accepted by provider")).toBeTruthy();
  expect(cache.getQueriesData({ queryKey: ["incident-notifications", owner.id], stale: false })
    .filter(([, data]) => data !== undefined)).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Log out" }));
  await screen.findByRole("heading", { name: "Sign in to Argus" });
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: other.email } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "valid password" } });
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  const nav = within(await screen.findByRole("navigation", { name: "Application" }));
  fireEvent.click(nav.getByRole("link", { name: "Incidents" }));
  expect(await screen.findByText("No recent incidents")).toBeTruthy();
  expect(screen.queryByText(open.monitor_name)).toBeNull();
  expect(cache.getQueryData(["dashboard", owner.id, "24h"])).toBeUndefined();
  expect(cache.getQueriesData({ queryKey: ["incident-notifications", owner.id] })).toHaveLength(0);
});

it("shows an overview error with retry and keeps the timeline when notifications fail", async () => {
  let finish!: (result: Response) => void;
  route = url => url.pathname === overviewPath ? new Promise(resolve => { finish = resolve; }) : defaultRoute(url);
  renderPage(detailPath(recovered.id));
  await screen.findByText("Loading incident…");
  await act(() => finish(json({ error: "internal_error" }, 500)));
  await screen.findByText("Couldn’t load incident");
  route = url => url.pathname === "/api/v1/notifications" ? json({ error: "internal_error" }, 500) : defaultRoute(url);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("Couldn’t load related notifications")).toBeTruthy();
  await waitFor(() => expect(screen.getByText("Monitor recovered")).toBeTruthy());
});
