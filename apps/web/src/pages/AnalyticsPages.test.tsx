import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { monitorAnalyticsKey, type AnalyticsRange, type MonitorAnalytics } from "../api/analytics";
import type { User } from "../api/client";
import type { DashboardOverview, DashboardRange } from "../api/dashboard";
import type { Monitor } from "../api/monitors";
import { AuthProvider } from "../auth/AuthProvider";
import { AppRoutes } from "../routes";

vi.mock("../landing/WaveBackground", () => ({ WaveBackground: () => null }));

const now = "2026-12-27T12:00:00.000Z";
const yesterday = "2026-12-26T12:00:00.000Z";
const cutoff = "2026-12-20T00:00:00.000Z";
const localTimestamp = new Intl.DateTimeFormat(undefined, {
  day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
});
const id = "inventory";
const owner: User = {
  id: "analytics-owner", name: "Alex Morgan", email: "alex@example.test", avatar_url: null,
  email_verified_at: now, created_at: now, updated_at: now,
};
const other = { ...owner, id: "different-account", name: "Jordan Taylor", email: "jordan@example.test" };
const monitored: Monitor = {
  id, user_id: owner.id, name: "Inventory API", url: "https://inventory.example.test/health",
  method: "HEAD", interval_seconds: 90, timeout_ms: 4500, expected_status: 204,
  failure_threshold: 4, recovery_threshold: 2, is_active: true,
  next_check_at: "2026-12-27T12:02:00.000Z", created_at: yesterday, updated_at: now,
  state: { monitor_id: id, status: "UP", consecutive_failures: 0, consecutive_successes: 2,
    last_response_time_ms: 135, last_status_code: 204, last_processed_at: now, last_checked_at: now, updated_at: now },
};

const api = vi.fn<typeof fetch>();
const base = `/api/v1/monitors/${id}`;
let account: User;
let route: (url: URL, options?: RequestInit) => Response | Promise<Response>;
let monitor: Monitor;
const json = (value: unknown, status = 200) => Response.json(value, { status });

function analytics(range: AnalyticsRange = "24h"): MonitorAnalytics {
  const summary = { total_checks: 120, successful_checks: 113, failed_checks: 7, uptime_percentage: 94.17,
    avg_response_time_ms: 162.59, min_response_time_ms: 32, max_response_time_ms: 410, p50_response_time_ms: 137,
    p95_response_time_ms: 301, p99_response_time_ms: 390, latency_sample_count: 113 };
  return {
    monitor_id: id, range, from: yesterday, to: now, bucket: range === "1h" ? "5m" : "1h",
    raw_available_from: null, summary,
    status_code_distribution: [{ status_code: 204, count: 113 }, { status_code: null, count: 7 }],
    time_series: [
      { bucket_start: yesterday, total_checks: 5, successful_checks: 4, failed_checks: 1,
        uptime_percentage: 80, avg_response_time_ms: 140, p95_response_time_ms: 190 },
      { bucket_start: "2026-12-26T13:00:00.000Z", total_checks: 0, successful_checks: 0, failed_checks: 0,
        uptime_percentage: null, avg_response_time_ms: null, p95_response_time_ms: null },
      { bucket_start: "2026-12-26T14:00:00.000Z", total_checks: 4, successful_checks: 4, failed_checks: 0,
        uptime_percentage: 100, avg_response_time_ms: 160, p95_response_time_ms: 260 },
    ],
  };
}

function dashboard(range: DashboardRange): DashboardOverview {
  const data = analytics(range);
  const from = range === "1h" ? "2026-12-27T11:00:00.000Z" : data.from;
  return {
    range, bucket: range === "1h" ? "5m" : range === "30d" ? "1d" : "1h", from, to: data.to, raw_available_from: null,
    monitor_summary: { total_monitors: 2, active_monitors: 2, paused_monitors: 0, up_monitors: 1, down_monitors: 1,
      suspect_monitors: 0, unknown_monitors: 0 },
    check_summary: { ...data.summary, uptime_percentage: 91.27, avg_response_time_ms: 127.42 },
    incident_summary: { open_incidents: 0, opened_incidents: 0, recovered_incidents: 0 },
    recent_incidents: [], monitors_requiring_attention: [],
    time_series: data.time_series.map(({ p95_response_time_ms, ...point }, index) => ({
      ...point, bucket_start: range === "1h" ? new Date(Date.parse(from) + index * 300_000).toISOString() : point.bucket_start,
    })),
  };
}

function check(id: string, passed: boolean, name = "Inventory API") {
  return {
    id, monitor_id: monitored.id, monitor_name: name, scheduled_at: "2026-12-27T11:58:00.000001Z",
    started_at: "2026-12-27T11:58:01.000001Z", completed_at: "2026-12-27T11:58:02.000001Z",
    response_time_ms: passed ? 148 : null, status_code: passed ? 204 : null, is_success: passed,
    error_type: passed ? null : "TIMEOUT", error_message: "diagnostic text should stay hidden", response_size_bytes: "9007199254740993",
  };
}

function defaultRoute(url: URL): Response {
  if (url.pathname === base) return json(monitor);
  if (url.pathname === base + "/analytics") return json(analytics(url.searchParams.get("range") as AnalyticsRange));
  if (url.pathname === "/api/v1/dashboard/overview") return json(dashboard(url.searchParams.get("range") as DashboardRange));
  if (url.pathname.endsWith("/checks")) {
    return json({ items: [check("9007199254740992", true), check("9007199254740993", false)], next_cursor: null });
  }
  if (url.pathname === "/api/v1/monitors") return json({ items: [monitor], limit: 100, offset: 0 });
  return json({ error: "not_found" }, 404);
}

function requests(path: string) {
  return api.mock.calls.map(([url, options]) => ({ url: new URL(String(url), "http://localhost"), options }))
    .filter(request => request.url.pathname === path);
}

function renderPage(path = "/app/monitors/" + id) {
  const cache = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: false } } });
  render(
    <QueryClientProvider client={cache}>
      <MemoryRouter initialEntries={[path]}><AuthProvider><AppRoutes /></AuthProvider></MemoryRouter>
    </QueryClientProvider>,
  );
  return cache;
}

function click(name: string, root: Pick<typeof screen, "getByRole"> = screen) {
  fireEvent.click(root.getByRole("button", { name }));
}

beforeEach(() => {
  monitor = monitored;
  account = owner;
  route = defaultRoute;
  vi.spyOn(Date, "now").mockReturnValue(Date.parse(now));
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.stubEnv("VITE_GOOGLE_CLIENT_ID", "");
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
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
    return route(url, options);
  });
  vi.stubGlobal("fetch", api);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("renders monitor configuration, backend summary metrics, chart gaps and safe check fields", async () => {
  renderPage();
  await screen.findByRole("heading", { name: "Inventory API" });
  expect(screen.getByText("HEAD https://inventory.example.test/health")).toBeTruthy();
  const config = within(screen.getByRole("region", { name: "Configuration" }));
  for (const value of ["HEAD", "90 s", "4,500 ms", "HTTP 204", "4", "2", "Active"]) {
    expect(config.getByText(value)).toBeTruthy();
  }
  expect(config.getByText("Next check").parentElement?.querySelector("time")?.textContent)
    .toBe(localTimestamp.format(new Date(monitored.next_check_at)));
  const performance = within(await screen.findByRole("region", { name: "Monitor performance" }));
  for (const value of ["94.17%", "162.59 ms", "301 ms", "390 ms", "137 ms", "32 ms", "410 ms", "113", "7", "120"]) {
    expect(performance.getByText(value)).toBeTruthy();
  }
  const chart = performance.getByRole("group", { name: "Average response time chart" });
  expect(chart.querySelector(".latency-line")?.getAttribute("d")?.match(/M/g)).toHaveLength(2);
  click("P95", performance);
  expect(performance.getByRole("group", { name: "P95 response time chart" })).toBeTruthy();
  expect(performance.getByText("Gaps indicate intervals without P95 data.")).toBeTruthy();
  const candles = screen.getByRole("group", { name: "Uptime trend" });
  expect([...candles.querySelectorAll(".uptime-candle")].map(candle => candle.getAttribute("data-status")))
    .toEqual(["failed", "empty", "healthy"]);
  expect(within(screen.getByRole("region", { name: "HTTP status codes" })).getByText("No HTTP response")).toBeTruthy();
  const history = within(await screen.findByRole("table", { name: "Check history" }));
  expect(history.getAllByRole("row")).toHaveLength(3);
  expect(history.getByText("No response")).toBeTruthy();
  expect(history.getByText("Timeout")).toBeTruthy();
  expect(history.queryByText(/diagnostic text/)).toBeNull();
  expect(history.queryByText("9007199254740993")).toBeNull();
});

it("changes ranges, cancels obsolete reads and respects archive cutoff and nullable P95", async () => {
  route = url => {
    if (url.pathname !== base + "/analytics") return defaultRoute(url);
    const range = url.searchParams.get("range") as AnalyticsRange;
    if (range === "1h") return new Promise(() => {});
    if (range === "30d") {
      const data = analytics(range);
      return json({ ...data, bucket: "1d", from: "2026-11-28T00:00:00.000Z", raw_available_from: cutoff,
        summary: { ...data.summary, p50_response_time_ms: null, p95_response_time_ms: null, p99_response_time_ms: null },
        time_series: data.time_series.map(point => ({ ...point, p95_response_time_ms: null })), status_code_distribution: null });
    }
    return defaultRoute(url);
  };
  renderPage();
  await screen.findByRole("table", { name: "Check history" });
  click("Last 1 hour");
  await screen.findByText("Loading monitor analytics…");
  const pending = requests(base + "/analytics").at(-1)!;
  expect(pending.url.search).toBe("?range=1h");
  click("Last 30 days");
  expect(pending.options?.signal?.aborted).toBe(true);
  await screen.findByText(/window includes UTC daily rollups/);
  expect(within(screen.getByRole("region", { name: "Monitor performance" })).getByText(/1-day buckets/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "P95" })).toBeNull();
  expect(screen.getByText(/Status-code counts require raw checks/)).toBeTruthy();
  await screen.findByText(/Older checks in this window have been archived/);
  expect(requests(base + "/checks").at(-1)?.url.searchParams.get("from")).toBe(cutoff);
});

it("shows empty and null metrics for a paused monitor without a next check", async () => {
  monitor = { ...monitored, is_active: false, state: null };
  route = url => {
    if (url.pathname.endsWith("/checks")) return json({ items: [], next_cursor: null });
    if (!url.pathname.endsWith("/analytics")) return defaultRoute(url);
    const data = analytics();
    return json({ ...data, summary: {
      ...data.summary, total_checks: 0, successful_checks: 0, failed_checks: 0, latency_sample_count: 0,
      avg_response_time_ms: null, min_response_time_ms: null, max_response_time_ms: null, uptime_percentage: null,
      p50_response_time_ms: null, p95_response_time_ms: null, p99_response_time_ms: null,
    }, status_code_distribution: [], time_series: [] });
  };
  renderPage();
  await screen.findByText("No latency samples in this range.");
  expect(screen.getByText("No uptime observations in this range.")).toBeTruthy();
  await screen.findByText("No raw checks match this window and filters.");
  expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy();
  expect(screen.getByText("Next check").parentElement?.querySelector("time")).toBeNull();
  expect(within(screen.getByRole("region", { name: "Monitor performance" })).getAllByText("Unavailable")).toHaveLength(7);
});

it("uses the detail cache when opening edit and pauses polling for an inactive monitor", async () => {
  vi.useFakeTimers();
  monitor = { ...monitored, is_active: false };
  renderPage();
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  await advance(100);
  click("Edit");
  const editor = within(screen.getByRole("dialog", { name: "Edit monitor" }));
  expect(editor.getByLabelText<HTMLInputElement>("Monitor name").value).toBe(monitored.name);
  expect(requests(base)).toHaveLength(1);
  click("Cancel", editor);
  await advance(65_000);
  expect(requests(base)).toHaveLength(1);
  expect(requests(base + "/analytics")).toHaveLength(1);
  expect(requests(base + "/checks")).toHaveLength(1);
});

it("sends opaque cursors unchanged and applies supported history filters from the first page", async () => {
  const cursor = "opaque.cursor";
  route = url => {
    if (url.pathname !== base + "/checks") return defaultRoute(url);
    if (url.searchParams.has("cursor")) return json({ items: [check("9007199254740994", false)], next_cursor: null });
    if (url.searchParams.has("is_success")) return json({ items: [], next_cursor: null });
    return json({ items: [check("9007199254740993", true)], next_cursor: cursor });
  };
  renderPage();
  await screen.findByRole("table", { name: "Check history" });
  click("Next");
  await screen.findByText("No response");
  expect(requests(base + "/checks").at(-1)?.url.search).toBe("?cursor=opaque.cursor");
  fireEvent.click(screen.getByText("Filter checks"));
  fireEvent.change(screen.getByLabelText("Result"), { target: { value: "false" } });
  fireEvent.change(screen.getByLabelText("HTTP status code"), { target: { value: "503" } });
  fireEvent.change(screen.getByLabelText("Error category"), { target: { value: "UNEXPECTED_STATUS" } });
  const from = "2026-12-26T18:30";
  const to = "2026-12-27T04:30";
  fireEvent.change(screen.getByLabelText("From (local time)"), { target: { value: from } });
  fireEvent.change(screen.getByLabelText("To (local time)"), { target: { value: to } });
  click("Apply filters");
  await screen.findByText("No raw checks match this window and filters.");
  const params = requests(base + "/checks").at(-1)?.url.searchParams;
  expect(params?.get("cursor")).toBeNull();
  expect(params?.get("is_success")).toBe("false");
  expect(params?.get("status_code")).toBe("503");
  expect(params?.get("error_type")).toBe("UNEXPECTED_STATUS");
  expect(params?.get("from")).toBe(new Date(from).toISOString());
  expect(params?.get("to")).toBe(new Date(to).toISOString());
  expect(params?.get("monitor_id")).toBeNull();
});

it("recovers when the history cutoff advances between analytics and history reads", async () => {
  route = url => {
    if (url.pathname !== base + "/checks" || url.searchParams.get("from") === "2026-12-27T00:00:00.000Z") return defaultRoute(url);
    return json({ error: "raw_history_unavailable", available_from: "2026-12-27T00:00:00.000Z" }, 422);
  };
  renderPage();
  await screen.findByText(/Older checks in this window have been archived/);
  await screen.findByRole("table", { name: "Check history" });
  expect(requests(base + "/checks").map(({ url }) => url.searchParams.get("from"))).toEqual([
    yesterday, "2026-12-27T00:00:00.000Z",
  ]);
});

it("shows an analytics error while keeping history accessible and supports retry", async () => {
  route = url => url.pathname.endsWith("/analytics") ? json({ error: "service_unavailable" }, 503) : defaultRoute(url);
  renderPage();
  await screen.findByRole("heading", { name: "Couldn’t load analytics" });
  await screen.findByRole("table", { name: "Check history" });
  route = defaultRoute;
  click("Try again");
  await screen.findByRole("region", { name: "Monitor performance" });
});

it("handles an inaccessible monitor without attempting to load private analytics or history", async () => {
  route = url => url.pathname === base ? json({ error: "monitor_not_found" }, 404) : defaultRoute(url);
  renderPage();
  await screen.findByRole("heading", { name: "Monitor unavailable" });
  expect(screen.getByRole("link", { name: "All monitors" }).getAttribute("href")).toBe("/app/monitors");
  expect(requests(base + "/analytics")).toHaveLength(0);
  expect(requests(base + "/checks")).toHaveLength(0);
});

it("uses weighted account-wide data and global history without an analytics request per monitor", async () => {
  renderPage("/app/analytics");
  const performance = within(await screen.findByRole("region", { name: "Account performance" }));
  expect(performance.getByText("91.27%")).toBeTruthy();
  expect(performance.getByText("127.42 ms")).toBeTruthy();
  await screen.findByRole("table", { name: "Check history" });
  expect(screen.getByRole("button", { name: "Last 24 hours" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.queryByRole("region", { name: "HTTP status codes" })).toBeNull();
  expect(requests(base + "/analytics")).toHaveLength(0);
  expect(requests("/api/v1/monitors")).toHaveLength(0);
  expect(requests("/api/v1/checks")).toHaveLength(1);
  fireEvent.click(screen.getByText("Filter checks"));
  const filter = await screen.findByLabelText("Monitor");
  await within(filter).findByRole("option", { name: "Inventory API" });
  fireEvent.change(filter, { target: { value: id } });
  click("Apply filters");
  await screen.findByRole("table", { name: "Check history" });
  expect(requests("/api/v1/checks").at(-1)?.url.searchParams.get("monitor_id")).toBe(id);
  expect(requests(base + "/analytics")).toHaveLength(0);
});

it("loads five-minute account analytics and check history for the last hour", async () => {
  renderPage("/app/analytics");
  await screen.findByRole("table", { name: "Check history" });
  click("Last 1 hour");
  await screen.findByText(/5-minute buckets/, { selector: ".dashboard-coverage" });
  await screen.findByRole("table", { name: "Check history" });
  expect(screen.getByRole("button", { name: "Last 1 hour" }).getAttribute("aria-pressed")).toBe("true");
  expect(requests("/api/v1/dashboard/overview").map(({ url }) => url.search)).toEqual(["?range=24h", "?range=1h"]);
  expect(requests("/api/v1/checks").at(-1)?.url.searchParams.get("from")).toBe("2026-12-27T11:00:00.000Z");
  expect(requests("/api/v1/checks").at(-1)?.url.searchParams.get("to")).toBe(now);
});

it("clears analytics and check history when changing accounts", async () => {
  route = url => {
    if (account.id === other.id && url.pathname === base) return json({ error: "monitor_not_found" }, 404);
    if (account.id === other.id && url.pathname === "/api/v1/checks") return json({ items: [], next_cursor: null });
    return defaultRoute(url);
  };
  const cache = renderPage();
  await screen.findByRole("table", { name: "Check history" });
  expect(cache.getQueryData([...monitorAnalyticsKey(owner.id, id), "24h"])).toBeTruthy();
  await act(async () => click("Log out"));
  await screen.findByRole("heading", { name: "Sign in to Argus" });
  expect(cache.getQueryData([...monitorAnalyticsKey(owner.id, id), "24h"])).toBeUndefined();
  expect(cache.getQueriesData({ queryKey: ["check-history", owner.id] })).toEqual([]);
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: other.email } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "valid password" } });
  click("Sign in");
  const nav = await screen.findByRole("navigation", { name: "Application" });
  fireEvent.click(within(nav).getByRole("link", { name: "Analytics" }));
  await screen.findByText("No raw checks match this window and filters.");
  expect(screen.queryByText("Inventory API")).toBeNull();
  expect(cache.getQueryData([...monitorAnalyticsKey(owner.id, id), "24h"])).toBeUndefined();
  expect(cache.getQueriesData({ queryKey: ["check-history", other.id] })).toHaveLength(1);
});
