import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, useNavigate } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { User } from "../api/client";
import type { DashboardOverview } from "../api/dashboard";
import { AuthProvider, useAuth } from "../auth/AuthProvider";
import { AppRoutes } from "../routes";

vi.mock("../landing/WaveBackground", () => ({ WaveBackground: () => null }));

const now = "2026-12-27T12:00:00.000Z";
const overviewPath = "/api/v1/dashboard/overview";
const first: User = {
  id: "settings-first", name: "Alex Morgan", email: "alex@example.test", email_verified_at: now,
  avatar_url: "https://avatars.example.test/alex.png", created_at: now, updated_at: now,
};
const second: User = {
  ...first, id: "settings-second", name: "Jordan Taylor", email: "jordan@example.test", avatar_url: null, email_verified_at: null,
};
const api = vi.fn<typeof fetch>();
let account: User;
let restored: boolean;
let logoutFails: boolean;
let loadUsage: () => Response | Promise<Response>;

function usage(total: number, active: number, paused: number): DashboardOverview {
  return {
    range: "24h", bucket: "1h", from: "2026-12-26T12:00:00.000Z", to: now, raw_available_from: null,
    monitor_summary: { total_monitors: total, active_monitors: active, paused_monitors: paused, up_monitors: 0,
      down_monitors: 0, suspect_monitors: 0, unknown_monitors: active },
    check_summary: { total_checks: 0, successful_checks: 0, failed_checks: 0, uptime_percentage: null,
      avg_response_time_ms: null, p95_response_time_ms: null, latency_sample_count: 0 },
    incident_summary: { open_incidents: 0, opened_incidents: 0, recovered_incidents: 0 },
    recent_incidents: [], monitors_requiring_attention: [], time_series: [],
  };
}

function requests(path: string) {
  return api.mock.calls.filter(([url]) => new URL(String(url), "http://localhost").pathname === path);
}

function GoogleSignInFixture() {
  const auth = useAuth();
  const navigate = useNavigate();
  return <button type="button" onClick={() => void auth.googleLogin("local-test-credential").then(() => navigate("/app/settings"))}>
    Confirm Google sign-in
  </button>;
}

function renderPage(path = "/app/settings", google = false) {
  const cache = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: false } } });
  render(<QueryClientProvider client={cache}>
    <MemoryRouter initialEntries={[path]}><AuthProvider>
      {google && <GoogleSignInFixture />}<AppRoutes />
    </AuthProvider></MemoryRouter>
  </QueryClientProvider>);
  return cache;
}

async function openSettings() {
  const nav = within(await screen.findByRole("navigation", { name: "Application" }));
  fireEvent.click(nav.getByRole("link", { name: "Settings" }));
  await screen.findByRole("heading", { name: "Settings" });
}

function signIn(user: User) {
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: user.email } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "disposable account password" } });
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
}

beforeEach(() => {
  account = first;
  restored = true;
  logoutFails = false;
  loadUsage = () => Response.json(account.id === first.id ? usage(32, 24, 8) : usage(3, 1, 2));
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.stubEnv("VITE_GOOGLE_CLIENT_ID", "");
  api.mockReset().mockImplementation(async (input, options) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === "/api/v1/auth/refresh") return restored ? Response.json({ accessToken: account.id })
      : Response.json({ error: "invalid_refresh_token" }, { status: 401 });
    if (url.pathname === "/api/v1/auth/logout") {
      if (logoutFails) throw new Error("Connection lost");
      return new Response(null, { status: 204 });
    }
    if (url.pathname === "/api/v1/auth/login" || url.pathname === "/api/v1/auth/google") {
      return Response.json({ user: account, accessToken: account.id });
    }
    expect(new Headers(options?.headers).get("Authorization")).toBe(`Bearer ${account.id}`);
    if (url.pathname === "/api/v1/auth/me") return Response.json(account);
    if (url.pathname === overviewPath) return loadUsage();
    if (url.pathname === "/api/v1/monitors") return Response.json({ items: [], limit: 21, offset: 0 });
    return Response.json({ error: "not_found" }, { status: 404 });
  });
  vi.stubGlobal("fetch", api);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("shows the authenticated profile and account totals without assuming a monitor limit or sign-in method", async () => {
  renderPage();
  const profile = within(await screen.findByRole("region", { name: "Profile" }));
  expect(profile.getByText(first.name)).toBeTruthy();
  expect(profile.getByText(first.email)).toBeTruthy();
  expect(profile.getByText("Verified")).toBeTruthy();
  expect(profile.getByRole("img", { name: "Profile avatar" }).getAttribute("src")).toBe(first.avatar_url);
  expect(profile.getByText("Member since").parentElement?.querySelector("time")?.dateTime).toBe(first.created_at);
  const monitors = within(screen.getByRole("region", { name: "Monitor usage" }));
  expect(await monitors.findByText("32")).toBeTruthy();
  expect(monitors.getByText("24")).toBeTruthy();
  expect(monitors.getByText("8")).toBeTruthy();
  expect(monitors.queryByText(/limit/i)).toBeNull();
  expect(monitors.queryByRole("progressbar")).toBeNull();
  expect(requests("/api/v1/monitors")).toHaveLength(0);
  expect(requests("/api/v1/auth/me")).toHaveLength(1);
  expect(within(screen.getByRole("region", { name: "Security" })).getByText("Unavailable")).toBeTruthy();
  expect(screen.queryByRole("link", { name: "Reset password" })).toBeNull();
  const retention = within(screen.getByRole("region", { name: "Data retention" }));
  for (const label of ["Deployment defaults", "7 days", "90 days"]) expect(retention.getByText(label)).toBeTruthy();
  expect(retention.getByText(/ranges up to 30 days/)).toBeTruthy();
});

it("falls back to initials for missing and failed avatars and shows unverified email", async () => {
  account = { ...second, avatar_url: "https://avatars.example.test/broken.png" };
  renderPage();
  const profile = within(await screen.findByRole("region", { name: "Profile" }));
  fireEvent.error(profile.getByRole("img", { name: "Profile avatar" }));
  expect(profile.getByRole("img", { name: "Profile initials" }).textContent).toBe("JT");
  expect(profile.getByText("Unverified")).toBeTruthy();
});

it("links a verified password sign-in to the existing recovery form using the shared session", async () => {
  restored = false;
  renderPage("/signin");
  await screen.findByRole("heading", { name: "Sign in to Argus" });
  signIn(first);
  await openSettings();
  const security = within(screen.getByRole("region", { name: "Security" }));
  expect(security.getByText("Password")).toBeTruthy();
  fireEvent.click(security.getByRole("link", { name: "Reset password" }));
  expect(await screen.findByRole("heading", { name: "Forgot password?" })).toBeTruthy();
  expect(requests("/api/v1/auth/forgot-password")).toHaveLength(0);
});

it("shows Google after a confirmed Google sign-in without offering password recovery", async () => {
  account = { ...second, email_verified_at: now };
  restored = false;
  renderPage("/signin", true);
  await screen.findByRole("heading", { name: "Sign in to Argus" });
  fireEvent.click(screen.getByRole("button", { name: "Confirm Google sign-in" }));
  await screen.findByRole("heading", { name: "Settings" });
  const security = within(screen.getByRole("region", { name: "Security" }));
  expect(security.getByText("Google")).toBeTruthy();
  expect(security.queryByRole("link", { name: "Reset password" })).toBeNull();
  expect(requests("/api/v1/auth/forgot-password")).toHaveLength(0);
  expect(within(screen.getByRole("region", { name: "Profile" })).getByRole("img", { name: "Profile initials" }).textContent).toBe("JT");
});

it("keeps password recovery unavailable after an unverified password sign-in", async () => {
  account = second;
  restored = false;
  renderPage("/signin");
  await screen.findByRole("heading", { name: "Sign in to Argus" });
  signIn(second);
  await openSettings();
  const security = within(screen.getByRole("region", { name: "Security" }));
  expect(security.getByText("Password")).toBeTruthy();
  expect(security.getByText("Password recovery requires a verified email address.")).toBeTruthy();
  expect(security.queryByRole("link", { name: "Reset password" })).toBeNull();
});

it("reuses the dashboard account summary when navigating to Settings", async () => {
  renderPage("/app/dashboard");
  await screen.findByText("/ 24 active");
  await openSettings();
  expect(within(screen.getByRole("region", { name: "Monitor usage" })).getByText("32")).toBeTruthy();
  expect(requests(overviewPath)).toHaveLength(1);
});

it("keeps the profile visible while monitor usage loads and after a failed request", async () => {
  let respond!: (response: Response) => void;
  loadUsage = () => new Promise(resolve => { respond = resolve; });
  renderPage();
  await screen.findByText("Loading monitor usage…");
  expect(within(screen.getByRole("region", { name: "Profile" })).getByText(first.email)).toBeTruthy();
  await act(() => respond(Response.json({ error: "service_unavailable" }, { status: 503 })));
  expect(await screen.findByText("Couldn’t load monitor usage")).toBeTruthy();
  loadUsage = () => Response.json(usage(0, 0, 0));
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  const monitors = within(screen.getByRole("region", { name: "Monitor usage" }));
  expect(await monitors.findAllByText("0")).toHaveLength(3);
});

it("signs out with the session cookie and isolates Settings when a second user signs in", async () => {
  const cache = renderPage();
  await screen.findByText("32");
  expect(cache.getQueryData(["dashboard", first.id, "24h"])).toBeDefined();
  fireEvent.click(within(screen.getByRole("region", { name: "Session" })).getByRole("button", { name: "Sign out" }));
  await screen.findByRole("heading", { name: "Sign in to Argus" });
  expect(requests("/api/v1/auth/logout")[0][1]).toMatchObject({ method: "POST", credentials: "include", body: "{}" });
  expect(cache.getQueriesData({ queryKey: ["dashboard", first.id] })).toEqual([]);
  account = second;
  signIn(second);
  await openSettings();
  expect(within(screen.getByRole("region", { name: "Profile" })).getByText(second.email)).toBeTruthy();
  const monitorTotal = within(screen.getByRole("region", { name: "Monitor usage" }));
  expect(await monitorTotal.findByText("3")).toBeTruthy();
  expect(monitorTotal.queryByText("32")).toBeNull();
  expect(screen.queryByText(first.email)).toBeNull();
});

it("preserves the server logout failure message and retries through the existing endpoint", async () => {
  logoutFails = true;
  const cache = renderPage();
  await screen.findByText("32");
  fireEvent.click(within(screen.getByRole("region", { name: "Session" })).getByRole("button", { name: "Sign out" }));
  const failure = await screen.findByRole("alert");
  expect(failure.textContent).toContain("Could not end the server session");
  expect(cache.getQueriesData({ queryKey: ["dashboard", first.id] })).toEqual([]);
  logoutFails = false;
  await act(() => fireEvent.click(within(failure).getByRole("button", { name: "Retry logout" })));
  expect(requests("/api/v1/auth/logout")).toHaveLength(2);
  expect(screen.queryByRole("alert")).toBeNull();
});
