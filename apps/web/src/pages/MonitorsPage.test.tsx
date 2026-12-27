import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { User } from "../api/client";
import type { Monitor, MonitorConfig, MonitorState } from "../api/monitors";
import { AuthProvider } from "../auth/AuthProvider";
import { monitorKeys } from "../features/monitors/useMonitors";
import { AppRoutes } from "../routes";

vi.mock("../landing/WaveBackground", () => ({ WaveBackground: () => null }));

const now = "2026-12-27T12:00:00.000Z";
const owner: User = {
  id: "owner-a", name: "Alex Morgan", email: "alex@example.test", avatar_url: null,
  email_verified_at: now, created_at: now, updated_at: now,
};
const other: User = { ...owner, id: "owner-b", name: "Jordan Taylor", email: "jordan@example.test" };
const base = "/api/v1/monitors";
const fetchMock = vi.fn<typeof fetch>();

function state(id: string, status: MonitorState["status"]): MonitorState {
  return {
    monitor_id: id, status, last_status_code: 200, last_response_time_ms: 83, last_checked_at: now,
    consecutive_failures: 0, consecutive_successes: 1, last_processed_at: now, updated_at: now,
  };
}

function monitor(id: string, name: string, patch?: Partial<Monitor>): Monitor {
  return {
    id, user_id: owner.id, name, url: `https://${id}.example.test/health`, method: "GET",
    interval_seconds: 60, timeout_ms: 5000, expected_status: 200, failure_threshold: 3,
    recovery_threshold: 2, next_check_at: now, created_at: now, updated_at: now,
    is_active: true, state: state(id, "UP"), ...patch,
  };
}

let account: User;
let records: Monitor[];
let expired: boolean;
let writeResponse: ((method: string) => Promise<Response> | Response) | undefined;

function calls(method: string, path?: string) {
  return fetchMock.mock.calls.filter(([url, init]) => init?.method === method && (!path || String(url) === path));
}

function renderPage(path = "/app/monitors") {
  const cache = new QueryClient({ defaultOptions: {
    queries: { staleTime: 30_000, retry: false, refetchOnWindowFocus: false },
  } });
  render(
    <QueryClientProvider client={cache}>
      <MemoryRouter initialEntries={[path]}>
        <AuthProvider><AppRoutes /></AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return cache;
}

function click(name: string, scope: Pick<typeof screen, "getByRole"> = screen) {
  fireEvent.click(scope.getByRole("button", { name }));
}

function fill(label: string, value: string, scope: Pick<typeof screen, "getByLabelText"> = screen) {
  fireEvent.change(scope.getByLabelText(label), { target: { value } });
}

function choose(name: string, label: string) {
  const trigger = screen.getByLabelText(`Actions for ${name}`);
  fireEvent.click(trigger);
  const menu = trigger.closest("details")!;
  expect(menu.open).toBe(true);
  click(label, within(menu));
}

beforeEach(() => {
  account = owner;
  expired = false;
  writeResponse = undefined;
  records = [monitor("store", "Storefront"), monitor("alerts", "Alerts", {
    is_active: false, method: "HEAD", state: null,
  })];
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubEnv("VITE_GOOGLE_CLIENT_ID", "");
  fetchMock.mockReset().mockImplementation(async (input, options) => {
    const url = new URL(String(input), "http://localhost");
    const method = options?.method ?? "GET";
    if (url.pathname === "/api/v1/auth/refresh") {
      return expired ? Response.json({ error: "unauthorized" }, { status: 401 }) : Response.json({ accessToken: account.id });
    }
    if (url.pathname === "/api/v1/auth/logout") return new Response(null, { status: 204 });
    if (url.pathname === "/api/v1/auth/login") {
      account = other;
      return Response.json({ accessToken: account.id, user: account });
    }
    if (url.pathname === "/api/v1/auth/me") return Response.json(account);
    if (expired) return Response.json({ error: "unauthorized" }, { status: 401 });
    if (!url.pathname.startsWith(base)) return Response.json({}, { status: 503 });
    expect(new Headers(options?.headers).get("Authorization")).toBe(`Bearer ${account.id}`);

    const [id, action] = url.pathname.slice(base.length + 1).split("/");
    if (method === "GET" && !id) {
      const limit = Number(url.searchParams.get("limit"));
      const offset = Number(url.searchParams.get("offset"));
      const items = records.filter(monitor => monitor.user_id === account.id).slice(offset, offset + limit);
      return Response.json({ items, limit, offset });
    }
    if (writeResponse && method !== "GET") return writeResponse(method);

    if (method === "POST" && !id) {
      const values = JSON.parse(String(options?.body)) as MonitorConfig;
      const item = monitor("new", values.name, { ...values, user_id: account.id, state: null });
      records.unshift(item);
      return Response.json(item, { status: 201 });
    }

    const item = records.find(monitor => monitor.id === id && monitor.user_id === account.id);
    if (!item) return Response.json({ error: "monitor_not_found" }, { status: 404 });
    if (method === "GET" && action === "analytics") {
      return Response.json({
        to: now, summary: { uptime_percentage: 66.67 },
        time_series: [
          { bucket_start: "2026-12-27T09:00:00.000Z", successful_checks: 2, failed_checks: 0 },
          { bucket_start: "2026-12-27T10:00:00.000Z", successful_checks: 0, failed_checks: 0 },
          { bucket_start: "2026-12-27T11:00:00.000Z", successful_checks: 0, failed_checks: 1 },
        ],
      });
    }
    if (method === "DELETE") {
      records = records.filter(monitor => monitor !== item);
      return new Response(null, { status: 204 });
    }
    if (method === "PATCH") Object.assign(item, JSON.parse(String(options?.body)));
    if (action === "pause") item.is_active = false;
    if (action === "resume") {
      item.is_active = true;
      item.state = null;
    }
    return Response.json(item);
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

it("renders real observation columns, detail links, and offset-based pagination", async () => {
  records.push(...Array.from({ length: 20 }, (_, index) => monitor(`site-${index}`, `Site ${index}`)));
  renderPage();
  const row = await screen.findByRole("row", { name: /Storefront/ });
  expect(within(row).getByRole("link", { name: /Storefront/ }).getAttribute("href")).toBe("/app/monitors/store");
  expect(within(row).getByText("Up")).toBeTruthy();
  expect(within(row).getByText("83 ms")).toBeTruthy();
  expect(within(row).getByText("Unavailable")).toBeTruthy();
  const paused = screen.getByRole("row", { name: /Alerts/ });
  expect(within(paused).getByText("Paused")).toBeTruthy();
  const actions = within(paused).getByLabelText("Actions for Alerts");
  fireEvent.click(actions);
  const menu = within(actions.closest("details")!);
  expect(menu.getByText("HEAD")).toBeTruthy();
  expect(menu.getByText("1 min")).toBeTruthy();
  fireEvent.keyDown(actions, { key: "Escape" });
  expect(calls("GET", `${base}?limit=21&offset=0`)).toHaveLength(1);
  click("Next");
  await screen.findByText("Site 19");
  expect(screen.queryByText("Storefront")).toBeNull();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Next" }).disabled).toBe(true);
  expect(calls("GET", `${base}?limit=21&offset=20`)).toHaveLength(1);
  click("Previous");
  await screen.findByText("Storefront");
  expect(calls("GET").filter(([url]) => String(url).startsWith(base + "/"))).toHaveLength(0);
});

it("loads 24-hour uptime candles only when a monitor preview is activated", async () => {
  renderPage();
  const preview = await screen.findByRole("group", { name: "24-hour uptime history for Storefront" });
  const analytics = base + "/store/analytics?range=24h";
  expect(calls("GET", analytics)).toHaveLength(0);
  expect(preview.querySelector('[data-status="pending"]')).toBeTruthy();
  fireEvent.pointerOver(preview);
  await screen.findByText("66.67%");
  expect(calls("GET", analytics)).toHaveLength(1);
  expect(calls("GET", base + "/alerts/analytics?range=24h")).toHaveLength(0);
  expect([...preview.querySelectorAll(".uptime-candle")].map(candle => candle.getAttribute("data-status")))
    .toEqual(["healthy", "empty", "failed"]);
  fireEvent.keyDown(preview, { key: "End" });
  expect(within(preview).getByRole("status").textContent).toContain("0 successful · 1 failed");
  expect(preview.querySelectorAll("[data-emphasized]").length).toBe(2);
});

it("searches beyond the first inventory page by name and URL and reuses the same data for filters", async () => {
  records.push(...Array.from({ length: 100 }, (_, index) => monitor(`site-${index}`, `Sample monitor ${index}`)));
  records.push(monitor("incident", "Checkout", { state: state("incident", "DOWN") }));
  renderPage();
  await screen.findByText("Storefront");
  fill("Search monitors", "INCIDENT.example");
  await screen.findByText("Checkout");
  expect(screen.queryByText("Storefront")).toBeNull();
  fill("Search monitors", "checkOUT");
  fill("Filter by status", "DOWN");
  expect(screen.getByText("Checkout")).toBeTruthy();
  fill("Filter by status", "paused");
  await screen.findByText("No matching monitors");
  fill("Search monitors", "");
  await screen.findByText("Alerts");
  expect(screen.queryByText("Checkout")).toBeNull();
  expect(calls("GET", `${base}?limit=100&offset=0`)).toHaveLength(1);
  expect(calls("GET", `${base}?limit=100&offset=100`)).toHaveLength(1);
  fill("Search monitors", "does not exist");
  click("Clear filters");
  await screen.findByText("Storefront");
});

it("keeps the latest inventory statuses when returning to All statuses", async () => {
  records[1].state = state("alerts", "DOWN");
  records.push(monitor("waiting", "Waiting API", { state: null }));
  renderPage();
  const storefront = () => within(screen.getByRole("row", { name: /Storefront/ }));
  await screen.findByText("Storefront");
  expect(storefront().getByText("Up")).toBeTruthy();

  records[0].state = state("store", "DOWN");
  fill("Filter by status", "DOWN");
  await screen.findByText("Storefront");
  expect(storefront().getByText("Down")).toBeTruthy();
  expect(screen.queryByText("Alerts")).toBeNull();
  fill("Filter by status", "UNKNOWN");
  expect(screen.getByText("Waiting API")).toBeTruthy();
  expect(screen.queryByText("Storefront")).toBeNull();
  fill("Filter by status", "all");
  expect(storefront().getByText("Down")).toBeTruthy();
  expect(within(screen.getByRole("row", { name: /Alerts/ })).getByText("Paused")).toBeTruthy();
  expect(within(screen.getByRole("row", { name: /Waiting API/ })).getByText("Unknown")).toBeTruthy();
  expect(calls("GET", `${base}?limit=21&offset=0`)).toHaveLength(1);
  expect(calls("GET", `${base}?limit=100&offset=0`)).toHaveLength(1);
});

it("shows the table skeleton during initial loading and replaces it with monitor rows", async () => {
  const respondToOtherRequests = fetchMock.getMockImplementation()!;
  let respond!: (response: Response) => void;
  fetchMock.mockImplementation((input, options) => String(input).startsWith(base + "?")
    ? new Promise(resolve => { respond = resolve; })
    : respondToOtherRequests(input, options));
  renderPage();
  await screen.findByText("Loading monitors…");
  expect(screen.queryByRole("link", { name: /Storefront/ })).toBeNull();
  respond(Response.json({ items: records, limit: 21, offset: 0 }));
  await screen.findByText("Storefront");
  expect(screen.queryByText("Loading monitors…")).toBeNull();
});

it("validates configuration, prevents duplicate submissions and refreshes both caches after creation", async () => {
  records = [];
  const cache = renderPage("/app/monitors?create=1");
  cache.setQueryData(["dashboard", owner.id, "24h"], {});
  cache.setQueryData(["dashboard", other.id, "24h"], {});
  const dialog = within(await screen.findByRole("dialog", { name: "New monitor" }));
  fill("Endpoint URL", "https://example.test/health#fragment", dialog);
  fill("Check interval (seconds)", "29", dialog);
  fill("Request timeout (ms)", "15001", dialog);
  click("Create monitor", dialog);
  expect(dialog.getByText(/Use 1 to 100 characters/)).toBeTruthy();
  expect(dialog.getByText(/without credentials or a fragment/)).toBeTruthy();
  expect(dialog.getByText("Enter a whole number from 30 to 86400.")).toBeTruthy();
  expect(dialog.getByText("Enter a whole number from 100 to 15000.")).toBeTruthy();
  expect(calls("POST", base)).toHaveLength(0);

  fill("Monitor name", "Inventory API", dialog);
  fill("Endpoint URL", "https://inventory.example.test/health", dialog);
  fill("Method", "HEAD", dialog);
  fill("Check interval (seconds)", "30", dialog);
  fill("Request timeout (ms)", "15000", dialog);
  fill("Expected status", "204", dialog);
  fill("Failure threshold", "4", dialog);
  fill("Recovery threshold", "1", dialog);
  let respond!: (response: Response) => void;
  writeResponse = () => new Promise(resolve => { respond = resolve; });
  click("Create monitor", dialog);
  const pending = await dialog.findByRole<HTMLButtonElement>("button", { name: "Creating…" });
  expect(pending.disabled).toBe(true);
  fireEvent.click(pending);
  const create = calls("POST", base);
  expect(create).toHaveLength(1);
  const body = JSON.parse(String(create[0][1]?.body));
  expect(body).toEqual({
    name: "Inventory API", url: "https://inventory.example.test/health", method: "HEAD",
    interval_seconds: 30, timeout_ms: 15000, expected_status: 204, failure_threshold: 4, recovery_threshold: 1,
  });
  records.push(monitor("inventory", body.name, { ...body, state: null }));
  respond(Response.json(records[0], { status: 201 }));
  await screen.findByText("Inventory API was created.");
  const row = await screen.findByRole("row", { name: /Inventory API/ });
  expect(within(row).getByText("Unknown")).toBeTruthy();
  expect(cache.getQueryState(["dashboard", owner.id, "24h"])?.isInvalidated).toBe(true);
  expect(cache.getQueryState(["dashboard", other.id, "24h"])?.isInvalidated).toBe(false);
});

it("keeps values after backend validation failures and shows the actual monitor limit", async () => {
  renderPage();
  await screen.findByText("Storefront");
  click("New monitor");
  const dialog = within(screen.getByRole("dialog", { name: "New monitor" }));
  fill("Monitor name", "Inventory", dialog);
  fill("Endpoint URL", "https://inventory.example.test/health", dialog);
  writeResponse = () => Response.json({ error: "invalid_request_body", details: [{ field: "url", code: "custom" }] }, { status: 400 });
  click("Create monitor", dialog);
  await dialog.findByText(/The server rejected this value/);
  expect(dialog.getByLabelText<HTMLInputElement>("Endpoint URL").value).toBe("https://inventory.example.test/health");
  writeResponse = () => Response.json({ error: "monitor_limit_reached", limit: 42 }, { status: 409 });
  click("Create monitor", dialog);
  await dialog.findByText("Your account has reached its monitor limit of 42.");
  expect(dialog.getByLabelText<HTMLInputElement>("Monitor name").value).toBe("Inventory");
});

it("loads current configuration for an edit and PATCHes only edited settings", async () => {
  renderPage();
  await screen.findByText("Storefront");
  records[0].timeout_ms = 9000;
  choose("Storefront", "Edit monitor");
  const dialog = within(await screen.findByRole("dialog", { name: "Edit monitor" }));
  const timeout = await dialog.findByLabelText<HTMLInputElement>("Request timeout (ms)");
  expect(timeout.value).toBe("9000");
  click("Save changes", dialog);
  await dialog.findByText("Change a setting before saving.");
  expect(calls("PATCH", base + "/store")).toHaveLength(0);
  fill("Monitor name", "Storefront v2", dialog);
  fill("Check interval (seconds)", "91", dialog);
  click("Save changes", dialog);
  await screen.findByText("Storefront v2 was updated.");
  expect(calls("GET", base + "/store")).toHaveLength(1);
  expect(JSON.parse(String(calls("PATCH", base + "/store")[0][1]?.body))).toEqual({
    name: "Storefront v2", interval_seconds: 91,
  });
  await screen.findByRole("link", { name: /Storefront v2/ });
});

it("confirms pause and resume and renders the health returned by each refetch", async () => {
  renderPage();
  await screen.findByText("Storefront");
  choose("Storefront", "Pause monitor");
  let dialog = within(screen.getByRole("dialog", { name: "Pause monitor?" }));
  expect(dialog.getByText(/stops future scheduled checks/)).toBeTruthy();
  expect(calls("POST", base + "/store/pause")).toHaveLength(0);
  click("Pause monitor", dialog);
  await screen.findByText("Storefront was paused.");
  await within(screen.getByRole("row", { name: /Storefront/ })).findByText("Paused");
  choose("Storefront", "Resume monitor");
  dialog = within(screen.getByRole("dialog", { name: "Resume monitor?" }));
  expect(dialog.getByText(/after one configured check interval/)).toBeTruthy();
  click("Resume monitor", dialog);
  await screen.findByText("Storefront was resumed.");
  await within(screen.getByRole("row", { name: /Storefront/ })).findByText("Unknown");
  for (const action of ["pause", "resume"]) {
    expect(JSON.parse(String(calls("POST", `${base}/store/${action}`)[0][1]?.body))).toEqual({});
  }
});

it("sends DELETE only after confirmation and waits for the server before removing the row", async () => {
  renderPage();
  await screen.findByText("Storefront");
  choose("Storefront", "Delete monitor");
  click("Cancel", within(screen.getByRole("dialog", { name: "Delete monitor?" })));
  expect(calls("DELETE")).toHaveLength(0);
  choose("Storefront", "Delete monitor");
  const dialog = within(screen.getByRole("dialog", { name: "Delete monitor?" }));
  expect(dialog.getByText(/Historical records follow the retention policy/)).toBeTruthy();
  let respond!: (response: Response) => void;
  writeResponse = () => new Promise(resolve => { respond = resolve; });
  click("Delete monitor", dialog);
  await dialog.findByRole("button", { name: "Deleting…" });
  expect(screen.getByRole("link", { name: /Storefront/ })).toBeTruthy();
  records = records.filter(item => item.id !== "store");
  respond(new Response(null, { status: 204 }));
  await screen.findByText("Storefront was deleted.");
  await waitFor(() => expect(screen.queryByRole("link", { name: /Storefront/ })).toBeNull());
  expect(calls("DELETE", base + "/store")).toHaveLength(1);
});

it("handles missing monitors and redirects after an unauthorized refresh", async () => {
  const cache = renderPage();
  await screen.findByText("Storefront");
  records = records.filter(item => item.id !== "store");
  choose("Storefront", "Edit monitor");
  await screen.findByText("This monitor is no longer available.");
  fireEvent.click(screen.getByRole("dialog").querySelector("button")!);
  expired = true;
  click("Refresh");
  await screen.findByRole("heading", { name: "Sign in to Argus" });
  expect(screen.queryByText("Storefront")).toBeNull();
  expect(cache.getQueryData(monitorKeys.page(owner.id, 21, 0))).toBeUndefined();
  expect(calls("POST", "/api/v1/auth/refresh")).toHaveLength(2);
});

it("isolates cached lists when signing out and switching accounts", async () => {
  records.push(monitor("different", "Other workspace", { user_id: other.id }));
  const cache = renderPage();
  await screen.findByText("Storefront");
  expect(screen.queryByText("Other workspace")).toBeNull();
  expect(cache.getQueryData(monitorKeys.page(owner.id, 21, 0))).toBeTruthy();
  click("Log out");
  await screen.findByRole("heading", { name: "Sign in to Argus" });
  expect(cache.getQueryData(monitorKeys.page(owner.id, 21, 0))).toBeUndefined();
  fill("Email", other.email);
  fill("Password", "a disposable password");
  click("Sign in");
  const nav = await screen.findByRole("navigation", { name: "Application" });
  fireEvent.click(within(nav).getByRole("link", { name: "Monitors" }));
  await screen.findByText("Other workspace");
  expect(screen.queryByText("Storefront")).toBeNull();
  expect(cache.getQueryData(monitorKeys.page(other.id, 21, 0))).toBeTruthy();
});

it("polls on the visible page and skips hidden-tab intervals", async () => {
  vi.useFakeTimers();
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  renderPage();
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const path = `${base}?limit=21&offset=0`;
  await advance(100);
  expect(calls("GET", path)).toHaveLength(1);
  await advance(30_000);
  expect(calls("GET", path)).toHaveLength(2);
  visibility.mockReturnValue("hidden");
  fireEvent(document, new Event("visibilitychange"));
  await advance(60_000);
  expect(calls("GET", path)).toHaveLength(2);
  visibility.mockReturnValue("visible");
  fireEvent(document, new Event("visibilitychange"));
  await advance(30_000);
  expect(calls("GET", path)).toHaveLength(3);
});
