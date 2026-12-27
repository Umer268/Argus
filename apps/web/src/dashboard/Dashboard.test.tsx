import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { User } from "../api/client";
import type { DashboardOverview, DashboardRange } from "../api/dashboard";
import type { Monitor, MonitorPage } from "../api/monitors";
import { AuthProvider } from "../auth/AuthProvider";
import { AppProviders } from "../providers";
import { AppRoutes } from "../routes";

vi.mock("../landing/WaveBackground", () => ({ WaveBackground: () => null }));

const fetchMock = vi.fn<typeof fetch>();
const overviewPath = "/api/v1/dashboard/overview?range=";
const monitorsPath = "/api/v1/monitors?limit=21&offset=0";
const now = "2026-12-27T12:00:00.000Z";
const localClock = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const localTooltip = new Intl.DateTimeFormat(undefined, {
  day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZoneName: "short",
});
const user: User = {
  id: "account-one", name: "Alex Morgan", email: "alex@example.test", avatar_url: null,
  email_verified_at: now, created_at: now, updated_at: now,
};

function overview(range: DashboardRange = "24h"): DashboardOverview {
  const count = { total_checks: 5, successful_checks: 5, failed_checks: 0, uptime_percentage: 100 };
  return {
    range, bucket: range === "1h" ? "5m" : range === "30d" ? "1d" : "1h",
    from: "2026-12-26T12:00:00.000Z", to: now, raw_available_from: null,
    monitor_summary: {
      total_monitors: 5, active_monitors: 4, paused_monitors: 1, up_monitors: 1,
      down_monitors: 1, suspect_monitors: 1, unknown_monitors: 1,
    },
    check_summary: {
      total_checks: 54, successful_checks: 50, failed_checks: 4, uptime_percentage: 92.59,
      avg_response_time_ms: 135.45, p95_response_time_ms: 200, latency_sample_count: 50,
    },
    incident_summary: { open_incidents: 2, opened_incidents: 1, recovered_incidents: 1 },
    recent_incidents: [
      {
        id: "incident-open", monitor_id: "checkout", monitor_name: "Checkout",
        started_at: now, detected_at: now, resolved_at: null,
        status: "OPEN", failure_reason: "TIMEOUT", resolution_reason: null,
      },
      {
        id: "incident-recovered", monitor_id: "store", monitor_name: "Storefront",
        started_at: now, detected_at: now, resolved_at: now,
        status: "CLOSED", failure_reason: "UNEXPECTED_STATUS", resolution_reason: "RECOVERED",
      },
      {
        id: "incident-closed", monitor_id: "internal", monitor_name: "Internal",
        started_at: now, detected_at: now, resolved_at: now,
        status: "CLOSED", failure_reason: "TLS_ERROR", resolution_reason: "CONFIGURATION_CHANGED",
      },
    ],
    monitors_requiring_attention: [{
      monitor_id: "checkout", monitor_name: "Checkout", status: "DOWN", last_checked_at: now,
      last_response_time_ms: 52, last_status_code: 503,
    }],
    time_series: [
      { ...count, bucket_start: "2026-12-26T12:00:00.000Z", avg_response_time_ms: 132.5 },
      {
        total_checks: 0, successful_checks: 0, failed_checks: 0, uptime_percentage: null,
        bucket_start: "2026-12-26T13:00:00.000Z", avg_response_time_ms: null,
      },
      { ...count, bucket_start: "2026-12-26T14:00:00.000Z", avg_response_time_ms: 182 },
      { ...count, bucket_start: "2026-12-26T15:00:00.000Z", avg_response_time_ms: 120 },
    ],
  };
}

function emptyOverview(range?: DashboardRange): DashboardOverview {
  const result = overview(range);
  return {
    ...result,
    monitor_summary: {
      total_monitors: 0, active_monitors: 0, paused_monitors: 0, up_monitors: 0,
      down_monitors: 0, suspect_monitors: 0, unknown_monitors: 0,
    },
    check_summary: {
      total_checks: 0, successful_checks: 0, failed_checks: 0, uptime_percentage: null,
      avg_response_time_ms: null, p95_response_time_ms: null, latency_sample_count: 0,
    },
    incident_summary: { open_incidents: 0, opened_incidents: 0, recovered_incidents: 0 },
    recent_incidents: [], monitors_requiring_attention: [], time_series: [],
  };
}

function monitor(id: string, name: string, status: NonNullable<Monitor["state"]>["status"] | null, isActive = true): Monitor {
  return {
    id, user_id: user.id, name, url: `https://${id}.example.test/health`,
    interval_seconds: 60, method: "GET", timeout_ms: 5000, expected_status: 200,
    failure_threshold: 3, recovery_threshold: 2, is_active: isActive,
    next_check_at: now, created_at: now, updated_at: now,
    state: status && {
      monitor_id: id, status, consecutive_failures: 0, consecutive_successes: 1,
      last_response_time_ms: isActive ? 52 : null, last_status_code: status === "DOWN" ? 503 : 200,
      last_processed_at: now, last_checked_at: now, updated_at: now,
    },
  };
}

const monitorPage: MonitorPage = {
  items: [
    monitor("store", "Storefront", "UP"), monitor("checkout", "Checkout", "DOWN"),
    monitor("payments", "Payments", "SUSPECT"), monitor("search", "Search", null),
    monitor("internal", "Internal", "UP", false),
  ],
  limit: 21, offset: 0,
};

function installApi(readDashboard: (range: DashboardRange) => Response | Promise<Response> =
  range => Response.json(overview(range))) {
  fetchMock.mockImplementation(async path => {
    const url = String(path);
    if (url === "/api/v1/auth/refresh") return Response.json({ accessToken: "signed-in-token" });
    if (url === "/api/v1/auth/me") return Response.json(user);
    if (url === "/api/v1/auth/logout") return new Response(null, { status: 204 });
    if (url === monitorsPath) return Response.json(monitorPage);
    if (url === "/api/v1/monitors/checkout") return Response.json(monitorPage.items.find(item => item.id === "checkout"));
    if (url.startsWith("/api/v1/checks?")) return Response.json({ items: [], next_cursor: null });
    if (url.startsWith(overviewPath)) return readDashboard(url.slice(overviewPath.length) as DashboardRange);
    throw new Error("Unexpected request " + url);
  });
}

function renderDashboard() {
  const cache = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 30_000, refetchOnWindowFocus: false } },
  });
  render(
    <QueryClientProvider client={cache}>
      <MemoryRouter initialEntries={["/app/dashboard"]}>
        <AuthProvider><AppRoutes /></AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return cache;
}

function requests(path: string) {
  return fetchMock.mock.calls.filter(([url]) => String(url).startsWith(path));
}

function click(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubEnv("VITE_DASHBOARD_REFRESH_SECONDS", "");
  fetchMock.mockReset();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("reuses a single application cache across routes and clears it on logout", async () => {
  installApi();
  history.replaceState(null, "", "/app/dashboard");
  const clients = new Set<QueryClient>();
  function ClientProbe() {
    useLocation();
    clients.add(useQueryClient());
    return null;
  }
  const app = render(<AppProviders><ClientProbe /><AppRoutes /></AppProviders>);
  const visit = (name: string) => {
    const navigation = within(screen.getByRole("navigation", { name: "Application" }));
    fireEvent.click(navigation.getByRole("link", { name }));
  };
  try {
    const dashboardList = within(await screen.findByRole("region", { name: "Monitors" }));
    await dashboardList.findByRole("link", { name: /Checkout/ });
    visit("Monitors");
    await screen.findByRole("table", { name: "Monitors" });
    visit("Analytics");
    await screen.findByText("No raw checks match this window and filters.");
    visit("Dashboard");
    await screen.findByText("92.59%");
    visit("Monitors");
    await screen.findByRole("table", { name: "Monitors" });
    visit("Analytics");
    await screen.findByText("No raw checks match this window and filters.");

    expect(clients.size).toBe(1);
    const [cache] = clients;
    expect(cache.getDefaultOptions().queries).toMatchObject({ staleTime: 30_000, gcTime: 5 * 60_000 });
    expect(requests(overviewPath)).toHaveLength(1);
    expect(requests(monitorsPath)).toHaveLength(1);
    expect(requests("/api/v1/checks?")).toHaveLength(1);
    expect(requests("/api/v1/auth/refresh")).toHaveLength(1);
    click("Log out");
    await screen.findByRole("heading", { name: "Sign in to Argus" });
    expect(cache.getQueryCache().getAll()).toHaveLength(0);
  } finally {
    app.unmount();
    for (const cache of clients) cache.clear();
    history.replaceState(null, "", "/");
  }
});

describe("Dashboard", () => {
  it("loads account metrics, monitor health, and linked incident outcomes with bearer auth", async () => {
    installApi();
    const cache = renderDashboard();
    await screen.findByText("92.59%");
    expect(screen.getByText("135.45 ms")).toBeTruthy();
    expect(screen.getByText("/ 4 active")).toBeTruthy();
    expect(screen.getByText("1 paused")).toBeTruthy();
    expect(screen.getByRole("link", { name: "2 open incidents" }).getAttribute("href")).toBe("/app/incidents");
    expect(within(screen.getByRole("complementary")).getByText(user.email)).toBeTruthy();

    const monitors = within(await screen.findByRole("region", { name: "Monitors" }));
    const checkout = await monitors.findByRole("link", { name: /Checkout/ });
    expect(checkout.getAttribute("href")).toBe("/app/monitors/checkout");
    expect(within(checkout).getByText("https://checkout.example.test/health")).toBeTruthy();
    expect(within(checkout).getByText("52 ms")).toBeTruthy();
    expect(within(checkout).getByText("503")).toBeTruthy();
    for (const label of ["Operational", "Down", "Suspect", "Unknown", "Paused"]) {
      expect(monitors.getByText(label)).toBeTruthy();
    }

    const incidents = within(screen.getByRole("region", { name: "Recent incidents" }));
    expect(incidents.getByRole("link", { name: /Checkout.*Open/ }).getAttribute("href")).toBe("/app/incidents/incident-open");
    expect(incidents.getByRole("link", { name: /Storefront.*Recovered/ })).toBeTruthy();
    expect(incidents.getByRole("link", { name: /Internal.*Configuration changed.*Closed/ })).toBeTruthy();
    const attention = within(screen.getByRole("region", { name: "Monitors requiring attention" }));
    expect(attention.getByRole("link", { name: /Checkout.*Down/ }).getAttribute("href")).toBe("/app/monitors/checkout");

    for (const path of [overviewPath + "24h", monitorsPath]) {
      const calls = requests(path);
      expect(calls).toHaveLength(1);
      expect(new Headers(calls[0][1]?.headers).get("Authorization")).toBe("Bearer signed-in-token");
      expect(calls[0][1]?.credentials).toBe("omit");
    }
    expect(cache.getQueryData(["dashboard", user.id, "24h"])).toEqual(overview());
    expect(cache.getQueryData(["monitors", user.id, { limit: 21, offset: 0 }])).toEqual(monitorPage);
    fireEvent.click(checkout);
    await screen.findByRole("heading", { name: "Checkout" });
  });

  it("offers onboarding for an empty workspace and marks null readings unavailable", async () => {
    installApi(range => Response.json(emptyOverview(range)));
    renderDashboard();
    await screen.findByRole("heading", { name: "Create your first monitor" });
    expect(screen.getAllByText("Unavailable")).toHaveLength(2);
    expect(screen.getByText("No latency samples in this range.")).toBeTruthy();
    expect(requests(monitorsPath)).toHaveLength(0);
    fireEvent.click(screen.getByRole("link", { name: "Create monitor" }));
    await screen.findByRole("heading", { name: "Monitors" });
    await screen.findByRole("dialog", { name: "New monitor" });
  });

  it("shows loading and request errors and lets the user retry", async () => {
    let respond!: (response: Response) => void;
    installApi(() => new Promise(resolve => { respond = resolve; }));
    renderDashboard();
    await screen.findByText("Loading dashboard…");
    expect(screen.queryByText("Unavailable")).toBeNull();
    respond(Response.json({ error: "service_unavailable" }, { status: 503, headers: { "X-Request-ID": "trace-123" } }));
    await screen.findByRole("alert");
    expect(screen.getByText("Request ID trace-123")).toBeTruthy();
    click("Try again");
    respond(Response.json(overview()));
    await screen.findByText("92.59%");
  });

  it("switches contract ranges, aborts a replaced request, and reuses monitor data", async () => {
    let respond!: (response: Response) => void;
    installApi(range => range === "7d"
      ? new Promise(resolve => { respond = resolve; })
      : Response.json(overview(range)));
    const cache = renderDashboard();
    await screen.findByText("92.59%");
    await screen.findByText("https://checkout.example.test/health");
    const ranges = within(screen.getByRole("group", { name: "Time range" }));
    expect(ranges.getAllByRole("button").map(button => button.textContent)).toEqual(["1h", "24h", "7d", "30d"]);
    expect(ranges.getByRole("button", { name: "24h" }).getAttribute("aria-pressed")).toBe("true");
    click("7d");
    await screen.findByText("Loading dashboard…");
    expect(screen.queryByText("92.59%")).toBeNull();
    const outdated = requests(overviewPath + "7d")[0][1]?.signal;
    click("30d");
    expect(outdated?.aborted).toBe(true);
    await screen.findByText("Average · Daily · Local time");
    await act(async () => respond(Response.json(emptyOverview("7d"))));
    expect(cache.getQueryData(["dashboard", user.id, "7d"])).toBeUndefined();
    expect(cache.getQueryData(["dashboard", user.id, "30d"])).toEqual(overview("30d"));
    expect(requests(monitorsPath)).toHaveLength(1);
  });

  it("loads the one-hour overview with five-minute buckets and time labels", async () => {
    const hourly = overview("1h");
    hourly.from = "2026-12-27T11:00:00.000Z";
    hourly.time_series = hourly.time_series.map((bucket, index) => ({
      ...bucket, bucket_start: new Date(Date.parse(hourly.from) + index * 300_000).toISOString(),
    }));
    installApi(range => Response.json(range === "1h" ? hourly : overview(range)));
    renderDashboard();
    await screen.findByText("Average · Hourly · Local time");
    click("1h");
    await screen.findByText("Average · 5-minute buckets · Local time");
    expect(screen.getByRole("button", { name: "1h" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText(localClock.format(new Date(hourly.time_series[1].bucket_start)).replace(/\s+/g, " "))).toBeTruthy();
    expect(requests(overviewPath + "1h")).toHaveLength(1);
  });

  it("draws disconnected chart segments and exposes bucket timestamps and missing samples", async () => {
    installApi();
    renderDashboard();
    const chart = await screen.findByRole("group", { name: "Average response time chart" });
    const line = chart.querySelector(".latency-line")!;
    const path = line.getAttribute("d")!;
    expect(path.match(/M/g)).toHaveLength(2);
    expect(path.match(/L/g)).toHaveLength(1);
    expect(line.hasAttribute("pathLength")).toBe(false);
    expect(screen.getByText("Gaps indicate intervals without latency samples.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /p95/i })).toBeNull();
    const [first, next, third] = overview().time_series;
    expect(screen.getByText(localClock.format(new Date(third.bucket_start)).replace(/\s+/g, " "))).toBeTruthy();
    fireEvent.focus(chart);
    expect(within(chart).getByRole("status").textContent).toBe(`${localTooltip.format(new Date(first.bucket_start))} · 132.5 ms`);
    fireEvent.keyDown(chart, { key: "ArrowRight" });
    expect(within(chart).getByRole("status").textContent).toBe(`${localTooltip.format(new Date(next.bucket_start))} · Unavailable`);
  });

  it("redirects on session expiration during refresh and clears private cache", async () => {
    installApi();
    const cache = renderDashboard();
    await screen.findByText("92.59%");
    await screen.findByText("https://checkout.example.test/health");
    fetchMock.mockImplementation(async () => Response.json({ error: "unauthorized" }, { status: 401 }));
    click("Refresh");
    await screen.findByRole("heading", { name: "Sign in to Argus" });
    expect(screen.queryByText("92.59%")).toBeNull();
    expect(cache.getQueryData(["dashboard", user.id, "24h"])).toBeUndefined();
    expect(cache.getQueryData(["monitors", user.id, { limit: 21, offset: 0 }])).toBeUndefined();
    expect(requests("/api/v1/auth/refresh")).toHaveLength(2);
  });

  it("refreshes both queries at 30 seconds and skips hidden-tab intervals", async () => {
    vi.useFakeTimers();
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    installApi();
    renderDashboard();
    const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    await advance(100);
    expect(requests(overviewPath)).toHaveLength(1);
    expect(requests(monitorsPath)).toHaveLength(1);
    await advance(29_000);
    expect(requests(overviewPath)).toHaveLength(1);
    await advance(1_000);
    expect(requests(overviewPath)).toHaveLength(2);
    expect(requests(monitorsPath)).toHaveLength(2);

    visibility.mockReturnValue("hidden");
    fireEvent(document, new Event("visibilitychange"));
    await advance(60_000);
    expect(requests(overviewPath)).toHaveLength(2);
    expect(requests(monitorsPath)).toHaveLength(2);

    visibility.mockReturnValue("visible");
    fireEvent(document, new Event("visibilitychange"));
    await advance(30_000);
    expect(requests(overviewPath)).toHaveLength(3);
    expect(requests(monitorsPath)).toHaveLength(3);
    click("Refresh");
    await advance(100);
    expect(requests(overviewPath)).toHaveLength(4);
    expect(requests(monitorsPath)).toHaveLength(4);
  });

  it("polls the monitor list without repeatedly polling historical or unmounted overviews", async () => {
    vi.useFakeTimers();
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    installApi();
    renderDashboard();
    const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    await advance(100);
    click("7d");
    await advance(100);
    await advance(31_000);
    expect(requests(overviewPath + "7d")).toHaveLength(1);
    expect(requests(monitorsPath)).toHaveLength(2);
    const primaryNav = within(screen.getByRole("navigation", { name: "Application" }));
    fireEvent.click(primaryNav.getByRole("link", { name: "Monitors" }));
    await advance(31_000);
    expect(requests(overviewPath)).toHaveLength(2);
    expect(requests(monitorsPath)).toHaveLength(3);
  });

  it("allows polling to be disabled while preserving manual refresh", async () => {
    vi.useFakeTimers();
    vi.stubEnv("VITE_DASHBOARD_REFRESH_SECONDS", "0");
    installApi(range => Response.json(emptyOverview(range)));
    renderDashboard();
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(requests(overviewPath)).toHaveLength(1);
    click("Refresh");
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(requests(overviewPath)).toHaveLength(2);
  });
});
