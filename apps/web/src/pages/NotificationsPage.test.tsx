import { QueryClient, QueryClientProvider, focusManager } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { User } from "../api/client";
import type { NotificationStatus } from "../api/notifications";
import { AuthProvider } from "../auth/AuthProvider";
import { AppRoutes } from "../routes";

vi.mock("../landing/WaveBackground", () => ({ WaveBackground: () => null }));

const historyPath = "/api/v1/notifications";
const pagePath = "/app/notifications";
const now = "2026-12-27T12:00:00.000Z";
const created = "2026-12-27T10:01:00.000001Z";
const completed = "2026-12-27T10:01:03.000001Z";
const monitorId = "00000000-0000-4000-8000-000000000001";
const incidentId = "00000000-0000-4000-8000-000000000002";
const owner: User = {
  id: "notification-owner", name: "Alex Morgan", email: "alex@example.test", avatar_url: null,
  email_verified_at: now, created_at: now, updated_at: now,
};
const other = { ...owner, id: "other-owner", name: "Jordan Taylor", email: "jordan@example.test" };
const rawDiagnostic = "Debug response: provider token and stack trace";

function record(index: number, status: NotificationStatus, patch: Record<string, unknown> = {}) {
  return {
    id: `00000000-0000-4000-8000-00000000001${index}`, monitor_id: monitorId, incident_id: incidentId,
    monitor_name: "Payments API", event_type: index % 2 ? "OPENED" : "RESOLVED", channel: "EMAIL", status,
    recipient: "private@example.test", created_at: created, completed_at: status === "PENDING" ? null : completed,
    sent_at: status === "SENT" ? completed : undefined, attempts: status === "PENDING" ? 0 : 1, ...patch,
  };
}

const sent = record(1, "SENT");
const pending = record(2, "PENDING");
const failed = record(3, "FAILED", { failure_reason: rawDiagnostic });
const suppressed = record(4, "SUPPRESSED", { failure_reason: "test_recipient_mismatch" });
const unknown = record(5, "UNKNOWN", { failure_reason: "request_timeout" });
const historical = record(6, "SENT", { monitor_name: "Deleted webhook" });
const wrapped = (items: unknown[], next_cursor: string | null = null) => Response.json({ items, next_cursor });

const api = vi.fn<typeof fetch>();
let account: User;
let route: (url: URL) => Response | Promise<Response>;

function defaultRoute(url: URL) {
  if (url.pathname === historyPath) return wrapped([pending, sent, failed, suppressed, unknown, historical]);
  if (url.pathname === "/api/v1/monitors") return Response.json({ items: [{ id: monitorId, name: "Payments API" }], limit: 100, offset: 0 });
  const item = [pending, sent, failed, suppressed, unknown, historical].find(data => url.pathname === `${historyPath}/${data.id}`);
  if (item) return Response.json({ ...item, delivery_uncertain: item.status === "UNKNOWN", provider_message_id: "internal-provider-id",
    prepared_email: { text: "Rendered email contents" }, last_error: rawDiagnostic });
  return Response.json({ error: "notification_not_found" }, { status: 404 });
}

function requests(path: string) {
  return api.mock.calls.map(([request]) => new URL(String(request), "http://localhost")).filter(url => url.pathname === path);
}

function renderPage(path = pagePath) {
  const cache = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: false, refetchOnWindowFocus: false } } });
  render(<QueryClientProvider client={cache}>
    <MemoryRouter initialEntries={[path]}><AuthProvider><AppRoutes /></AuthProvider></MemoryRouter>
  </QueryClientProvider>);
  return cache;
}

function openNotification(name: RegExp) {
  fireEvent.click(within(screen.getByRole("list", { name: "Notification history" })).getByRole("button", { name }));
}

const deepLink = (id: string) => `${pagePath}?notification=${id}`;

beforeEach(() => {
  route = defaultRoute;
  account = owner;
  vi.spyOn(Date, "now").mockReturnValue(Date.parse(now));
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.stubEnv("VITE_GOOGLE_CLIENT_ID", "");
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  api.mockReset().mockImplementation(async (input, options) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === "/api/v1/auth/refresh") return Response.json({ accessToken: account.id });
    if (url.pathname === "/api/v1/auth/me") return Response.json(account);
    if (url.pathname === "/api/v1/auth/logout") return new Response(null, { status: 204 });
    if (url.pathname === "/api/v1/auth/login") {
      account = other;
      return Response.json({ accessToken: account.id, user: account });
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

it("renders the authenticated list with every delivery outcome and sanitized reasons", async () => {
  const cache = renderPage();
  const list = within(await screen.findByRole("list", { name: "Notification history" }));
  expect(list.getAllByRole("listitem")).toHaveLength(6);
  for (const label of ["Pending", "Accepted by provider", "Delivery failed", "Suppressed", "Delivery outcome unknown"]) {
    expect(list.getAllByText(label).length).toBeGreaterThan(0);
  }
  expect(list.getByText("Test delivery is limited to the configured test recipient.")).toBeTruthy();
  expect(list.getByText("The email provider did not respond in time.")).toBeTruthy();
  expect(list.getByText("Further details about the delivery issue are unavailable.")).toBeTruthy();
  expect(list.getByText("Deleted webhook · Email")).toBeTruthy();
  expect(list.getAllByText("0 attempts")).toHaveLength(1);
  expect(requests(historyPath)[0].search).toBe("?limit=20");
  expect(requests("/api/v1/monitors")).toHaveLength(0);
  expect(api.mock.calls.some(([url]) => String(url).startsWith(historyPath + "/"))).toBe(false);
  const cached = JSON.stringify(cache.getQueriesData({ queryKey: ["notifications", owner.id] }));
  expect(cached).not.toContain(rawDiagnostic);
  expect(cached).not.toContain("private@example.test");
});

it("forwards opaque cursors and resets to the first page when applying supported filters", async () => {
  const cursor = "opaque+cursor.token";
  route = url => {
    if (url.pathname !== historyPath) return defaultRoute(url);
    if (url.searchParams.has("cursor")) return wrapped([historical]);
    if (url.searchParams.has("status")) return wrapped([sent]);
    return wrapped([pending], cursor);
  };
  renderPage();
  fireEvent.click(await screen.findByRole("button", { name: "Next" }));
  await screen.findByText("Deleted webhook · Email");
  expect([...requests(historyPath).at(-1)!.searchParams]).toEqual([["cursor", cursor]]);
  fireEvent.click(screen.getByText("Filter notifications"));
  const filters = [
    ["Delivery status", "SENT"], ["Channel", "EMAIL"], ["Event", "OPENED"], ["Monitor", monitorId], ["Incident ID", incidentId],
    ["Created from (local time)", "2026-12-26T10:00"], ["Created before (local time)", "2026-12-27T10:00"],
  ];
  for (const [label, value] of filters) fireEvent.change(screen.getByLabelText(label), { target: { value } });
  fireEvent.click(screen.getByRole("button", { name: "Apply filters" }));
  const list = within(await screen.findByRole("list", { name: "Notification history" }));
  expect(list.getByText("Incident opened")).toBeTruthy();
  expect(screen.queryByText("Page 2")).toBeNull();
  expect(Object.fromEntries(requests(historyPath).at(-1)!.searchParams)).toEqual({
    monitor_id: monitorId, incident_id: incidentId, status: "SENT", channel: "EMAIL", event_type: "OPENED", limit: "20",
    from: new Date(filters[5][1]).toISOString(), to: new Date(filters[6][1]).toISOString(),
  });
  fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(await screen.findByText("Page 1")).toBeTruthy();
  expect(requests(historyPath)).toHaveLength(3);
});

it("validates date windows and distinguishes filtered empty results from empty history", async () => {
  route = url => url.pathname === historyPath ? wrapped([]) : defaultRoute(url);
  renderPage();
  await screen.findByText("No recent notifications");
  fireEvent.click(screen.getByText("Filter notifications"));
  fireEvent.change(screen.getByLabelText("Created from (local time)"), { target: { value: "2026-01-01T12:00" } });
  fireEvent.change(screen.getByLabelText("Created before (local time)"), { target: { value: "2026-02-02T12:00" } });
  fireEvent.click(screen.getByRole("button", { name: "Apply filters" }));
  expect(screen.getByRole("alert").textContent).toBe("Choose a window of up to 30 days.");
  expect(requests(historyPath)).toHaveLength(1);
  fireEvent.change(screen.getByLabelText("Created before (local time)"), { target: { value: "2026-01-04T12:00" } });
  fireEvent.click(screen.getByRole("button", { name: "Apply filters" }));
  expect(await screen.findByText("No matching notifications")).toBeTruthy();
});

it("loads details only for the selected row and links to its associated incident", async () => {
  const cache = renderPage();
  await screen.findByRole("list", { name: "Notification history" });
  openNotification(/Incident opened.*Delivery outcome unknown/);
  const dialog = within(await screen.findByRole("dialog", { name: "Notification details" }));
  expect(await dialog.findByText("Provider acceptance could not be confirmed.")).toBeTruthy();
  expect(dialog.getByText("The email provider did not respond in time.")).toBeTruthy();
  expect(dialog.getByText("Processing completed")).toBeTruthy();
  expect(dialog.getByRole("link", { name: "View incident" }).getAttribute("href")).toBe(`/app/incidents/${incidentId}`);
  expect(requests(`${historyPath}/${unknown.id}`)).toHaveLength(1);
  const cached = JSON.stringify(cache.getQueriesData({ queryKey: ["notifications", owner.id, "detail"] }));
  for (const secret of [rawDiagnostic, "internal-provider-id", "Rendered email contents", "private@example.test"]) {
    expect(cached).not.toContain(secret);
    expect(dialog.queryByText(secret)).toBeNull();
  }
  fireEvent.click(dialog.getByRole("button", { name: "Close" }));
  openNotification(/Incident opened.*Delivery outcome unknown/);
  expect(await within(screen.getByRole("dialog")).findByText("Provider acceptance could not be confirmed.")).toBeTruthy();
  expect(requests(`${historyPath}/${unknown.id}`)).toHaveLength(1);
});

it("shows a historical notification even when its monitor has no active details route", async () => {
  renderPage(deepLink(historical.id));
  const dialog = within(await screen.findByRole("dialog", { name: "Notification details" }));
  expect(await dialog.findByText("Deleted webhook")).toBeTruthy();
  expect(dialog.getByText("Provider accepted")).toBeTruthy();
  expect(dialog.getByText("Accepted by provider")).toBeTruthy();
  expect(requests("/api/v1/monitors")).toHaveLength(0);
  expect(requests(`/api/v1/monitors/${monitorId}`)).toHaveLength(0);
});

it.each([403, 404])("handles a missing or inaccessible notification (%s) without showing other data", async status => {
  route = url => url.pathname.startsWith(historyPath + "/")
    ? Response.json({ error: "notification_not_found" }, { status }) : defaultRoute(url);
  renderPage(deepLink(sent.id));
  const dialog = within(await screen.findByRole("dialog", { name: "Notification details" }));
  expect(await dialog.findByText("Notification unavailable")).toBeTruthy();
  expect(dialog.queryByRole("link", { name: "View incident" })).toBeNull();
});

it("shows loading and lets the user retry a notification list error", async () => {
  let resolve!: (result: Response) => void;
  route = url => url.pathname === historyPath ? new Promise(answer => { resolve = answer; }) : defaultRoute(url);
  renderPage();
  await screen.findByText("Loading notifications…");
  await act(() => resolve(Response.json({ error: "service_unavailable" }, { status: 503 })));
  await screen.findByText("Couldn’t load notifications");
  route = defaultRoute;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("list", { name: "Notification history" })).toBeTruthy();
  expect(requests(historyPath)).toHaveLength(2);
});

it("reuses the list on navigation and clears list and detail caches on logout", async () => {
  route = url => account.id === other.id && url.pathname === historyPath ? wrapped([]) : defaultRoute(url);
  const cache = renderPage(deepLink(sent.id));
  await within(await screen.findByRole("dialog")).findByText("Provider accepted");
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }));
  const nav = within(screen.getByRole("navigation", { name: "Application" }));
  fireEvent.click(nav.getByRole("link", { name: "Settings" }));
  fireEvent.click(screen.getByRole("link", { name: "Open notifications" }));
  await screen.findByRole("list", { name: "Notification history" });
  expect(requests(historyPath)).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Log out" }));
  await screen.findByRole("heading", { name: "Sign in to Argus" });
  expect(cache.getQueriesData({ queryKey: ["notifications", owner.id] })).toEqual([]);
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: other.email } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "disposable password" } });
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  fireEvent.click(await screen.findByRole("link", { name: "Open notifications" }));
  expect(await screen.findByText("No recent notifications")).toBeTruthy();
  expect(screen.queryByText("Deleted webhook · Email")).toBeNull();
  expect(cache.getQueriesData({ queryKey: ["notifications", other.id, "list"] })).toHaveLength(1);
});

it("polls the visible list and pending details once a minute and stops pending polls at completion", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse(now));
  focusManager.setFocused(true);
  renderPage(deepLink(pending.id));
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const detail = `${historyPath}/${pending.id}`;
  await advance(100);
  expect(requests(historyPath)).toHaveLength(1);
  expect(requests(detail)).toHaveLength(1);
  await advance(59_000);
  expect(requests(historyPath)).toHaveLength(1);
  focusManager.setFocused(false);
  await advance(61_000);
  expect(requests(historyPath)).toHaveLength(1);
  expect(requests(detail)).toHaveLength(1);
  route = url => url.pathname === detail ? Response.json({ ...pending, status: "SENT", sent_at: completed,
    completed_at: completed, attempts: 1, delivery_uncertain: false }) : defaultRoute(url);
  focusManager.setFocused(true);
  await advance(60_000);
  expect(within(screen.getByRole("dialog")).getByText("Provider accepted")).toBeTruthy();
  expect(requests(detail)).toHaveLength(2);
  await advance(60_000);
  expect(requests(historyPath)).toHaveLength(3);
  expect(requests(detail)).toHaveLength(2);
});
