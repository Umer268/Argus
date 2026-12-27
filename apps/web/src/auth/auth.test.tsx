import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppRoutes } from "../routes";
import { AuthProvider } from "./AuthProvider";

vi.mock("../landing/WaveBackground", () => ({ WaveBackground: () => null }));

const email = "user@example.test";
const password = "a long password";
const session = { accessToken: "access", user: { id: "one", email, name: "Alex" } };
const challenge = { challengeId: "challenge", expiresInSeconds: 60, resendCooldownSeconds: 2 };
const fetchMock = vi.fn<typeof fetch>();

function json(body: unknown, status = 200) {
  return Response.json(body, { status });
}

function Location() {
  const location = useLocation();
  return <span>{location.pathname + location.search + location.hash}</span>;
}

function renderApp(path: string, state?: unknown) {
  const cache = new QueryClient();
  render(
    <StrictMode>
      <QueryClientProvider client={cache}>
        <MemoryRouter initialEntries={[{ pathname: path, state }]}>
          <AuthProvider>
            <AppRoutes />
            <Location />
          </AuthProvider>
        </MemoryRouter>
      </QueryClientProvider>
    </StrictMode>,
  );
  return cache;
}

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

function click(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}

function post(index: number, path: string, body: unknown, cookies = false) {
  const [url, init] = fetchMock.mock.calls[index];
  expect(url).toBe("/api/v1/auth/" + path);
  expect(init?.method).toBe("POST");
  expect(init?.credentials).toBe(cookies ? "include" : "omit");
  expect(new Headers(init?.headers).get("Content-Type")).toBe("application/json");
  expect(JSON.parse(String(init?.body))).toEqual(body);
}

function mockSettingsUsage() {
  fetchMock.mockImplementation(async url => {
    if (url === "/api/v1/dashboard/overview?range=24h") {
      return json({ monitor_summary: { total_monitors: 0, active_monitors: 0, paused_monitors: 0 } });
    }
    throw new Error("Unexpected API request");
  });
}

function authPaths() {
  return fetchMock.mock.calls.map(([url]) => String(url)).filter(url => url.startsWith("/api/v1/auth/"));
}

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.stubEnv("VITE_GOOGLE_CLIENT_ID", "");
  fetchMock.mockReset().mockResolvedValueOnce(json({ error: "invalid_refresh_token" }, 401));
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("New monitor on the home page", () => {
  it("asks guests to sign in and resumes creation for the signed-in account", async () => {
    renderApp("/");
    await screen.findByRole("link", { name: "Login" });
    click("New monitor");
    await screen.findByText("/signin");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fill("Email", email);
    fill("Password", password);
    fetchMock.mockResolvedValueOnce(json(session));
    click("Sign in");
    await screen.findByRole("dialog", { name: "New monitor" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    click("Cancel");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("saves a real monitor once with bearer authorization and shows the confirmation", async () => {
    fetchMock.mockReset()
      .mockResolvedValueOnce(json({ accessToken: "fresh" }))
      .mockResolvedValueOnce(json(session.user));
    renderApp("/");
    await screen.findByRole("link", { name: "Dashboard" });
    click("New monitor");
    fill("Monitor name", "Inventory");
    fill("Endpoint URL", "https://example.test/health");
    fill("Method", "HEAD");
    fill("Expected status", "204");
    fill("Check interval (seconds)", "300");
    let accept!: (response: Response) => void;
    fetchMock.mockReturnValueOnce(new Promise(resolve => { accept = resolve; }));
    click("Create monitor");
    const pending = await screen.findByRole("button", { name: "Creating…" });
    expect((pending as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(pending);
    accept(json({ id: "saved", name: "Inventory" }, 201));
    await screen.findByRole("dialog", { name: "Monitor created" });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const [url, init] = fetchMock.mock.calls[2];
    expect(url).toBe("/api/v1/monitors");
    expect(init?.method).toBe("POST");
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer fresh");
    expect(JSON.parse(String(init?.body))).toEqual({
      name: "Inventory", url: "https://example.test/health", method: "HEAD",
      expected_status: 204, interval_seconds: 300, timeout_ms: 5000,
      failure_threshold: 3, recovery_threshold: 2,
    });
    click("Done");
    expect(screen.queryByText("Inventory")).toBeNull();
  });

  it("keeps the form open with its values when the account limit is reached", async () => {
    fetchMock.mockReset()
      .mockResolvedValueOnce(json({ accessToken: "fresh" }))
      .mockResolvedValueOnce(json(session.user));
    renderApp("/");
    await screen.findByRole("link", { name: "Dashboard" });
    click("New monitor");
    fill("Monitor name", "Inventory");
    fill("Endpoint URL", "https://example.test/health");
    fetchMock.mockResolvedValueOnce(json({ error: "monitor_limit_reached", limit: 20 }, 409));
    click("Create monitor");
    await screen.findByText(/reached its monitor limit/);
    expect((screen.getByLabelText("Monitor name") as HTMLInputElement).value).toBe("Inventory");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});

describe("authentication routes", () => {
  it("redirects a protected route, signs in without an OTP and logs out", async () => {
    mockSettingsUsage();
    const cache = renderApp("/app/settings");
    expect(screen.getByRole("status").textContent).toContain("Checking");
    expect(screen.queryByText("Settings")).toBeNull();
    await screen.findByText("/signin");
    post(0, "refresh", {}, true);
    fill("Email", email);
    fill("Password", "short");
    click("Show password");
    expect(screen.getByLabelText("Password").getAttribute("type")).toBe("text");
    fetchMock.mockResolvedValueOnce(json(session));
    click("Sign in");
    click("Signing in…");
    await screen.findByText("/app/settings");
    await screen.findByText("Total monitors");
    expect(authPaths()).toEqual(["/api/v1/auth/refresh", "/api/v1/auth/login"]);
    post(1, "login", { email, password: "short" }, true);
    cache.setQueryData(["private"], "old");
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    click("Log out");
    await screen.findByText("/signin");
    post(fetchMock.mock.calls.findIndex(([url]) => url === "/api/v1/auth/logout"), "logout", {}, true);
    expect(cache.getQueryData(["private"])).toBeUndefined();
  });

  it("rejects external return paths", async () => {
    renderApp("/signin", { from: { pathname: "//example.test" } });
    await screen.findByLabelText("Email");
    fill("Email", email);
    fill("Password", password);
    fetchMock.mockResolvedValueOnce(json(session));
    click("Sign in");
    await screen.findByText("/app/dashboard");
  });

  it("shows Dashboard on the home page after following the logo while signed in", async () => {
    vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    fetchMock.mockReset()
      .mockResolvedValueOnce(json({ accessToken: "fresh" }))
      .mockResolvedValueOnce(json(session.user));
    renderApp("/app/settings");
    await screen.findByRole("heading", { name: "Settings" });
    fireEvent.click(screen.getByRole("link", { name: "Argus" }));
    const dashboard = await screen.findByRole("link", { name: "Dashboard" });
    expect(screen.queryByRole("link", { name: "Login" })).toBeNull();
    fireEvent.click(dashboard);
    await screen.findByRole("heading", { name: "Dashboard" });
  });

  it("returns guests to the home page with a Login link", async () => {
    renderApp("/signin");
    fireEvent.click(await screen.findByRole("link", { name: "Back to home page" }));
    expect((await screen.findByRole("link", { name: "Login" })).getAttribute("href")).toBe("/signin");
  });

  it("restores the session exactly once in Strict Mode", async () => {
    fetchMock.mockReset()
      .mockResolvedValueOnce(json({ accessToken: "fresh" }))
      .mockResolvedValueOnce(json(session.user));
    mockSettingsUsage();
    renderApp("/app/settings");
    expect(screen.queryByRole("heading", { name: "Settings" })).toBeNull();
    await screen.findByRole("heading", { name: "Settings" });
    await screen.findByText("Total monitors");
    expect(authPaths()).toEqual(["/api/v1/auth/refresh", "/api/v1/auth/me"]);
    expect(fetchMock.mock.calls[1][0]).toBe("/api/v1/auth/me");
    expect(new Headers(fetchMock.mock.calls[1][1]?.headers).get("Authorization")).toBe("Bearer fresh");
    expect(fetchMock.mock.calls[1][1]?.credentials).toBe("omit");
  });

  it("keeps form values on invalid credentials and network errors", async () => {
    renderApp("/signin");
    await screen.findByLabelText("Email");
    fill("Email", email);
    fill("Password", password);
    fetchMock.mockResolvedValueOnce(json({ error: "invalid_credentials" }, 401));
    click("Sign in");
    await screen.findByText(/email or password is incorrect/);
    fetchMock.mockRejectedValueOnce(new Error("private details"));
    click("Sign in");
    await screen.findByText(/Check your connection/);
    expect(screen.queryByText("private details")).toBeNull();
    expect((screen.getByLabelText("Password") as HTMLInputElement).value).toBe(password);
  });
});

async function requestSignup() {
  renderApp("/signup");
  await screen.findByLabelText("Name");
  fill("Name", "Alex");
  fill("Email", email);
  fill("Password", password);
  fill("Confirm password", password);
  fetchMock.mockResolvedValueOnce(json(challenge, 202));
  click("Send verification code");
  await screen.findByLabelText("Six-digit code");
  post(1, "signup/request-otp", { email });
  expect(fetchMock).toHaveBeenCalledTimes(2);
}

describe("email verification", () => {
  it("submits the challenge with the original credentials and leading zeros", async () => {
    await requestSignup();
    expect(screen.getByText(/is eligible for signup/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Sign in" }).getAttribute("href")).toBe("/signin");
    fill("Six-digit code", "001234");
    fetchMock.mockResolvedValueOnce(json({ error: "invalid_signup_otp" }, 400));
    click("Verify and create account");
    await screen.findByText(/invalid or expired/);
    fetchMock.mockResolvedValueOnce(json(session.user, 201));
    click("Verify and create account");
    await screen.findByText("/signin");
    post(3, "signup", { name: "Alex", password, email, challengeId: "challenge", otp: "001234" });
    expect((screen.getByLabelText("Password") as HTMLInputElement).value).toBe("");
  });

  it("honors the resend cooldown, expires the code and replaces the challenge", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    await requestSignup();
    fill("Six-digit code", "000001");
    click("Resend in 2s");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    act(() => vi.advanceTimersByTime(60000));
    expect(screen.getByText("Code expired")).toBeTruthy();
    expect((screen.getByText("Verify and create account") as HTMLButtonElement).disabled).toBe(true);
    fetchMock.mockResolvedValueOnce(json({ ...challenge, challengeId: "latest" }, 202));
    await act(async () => click("Resend code"));
    expect((screen.getByLabelText("Six-digit code") as HTMLInputElement).value).toBe("");
    fill("Six-digit code", "001234");
    fetchMock.mockResolvedValueOnce(json(session.user, 201));
    await act(async () => click("Verify and create account"));
    post(3, "signup", { name: "Alex", email, password, challengeId: "latest", otp: "001234" });
  });

  it("allows correction of a signup email", async () => {
    await requestSignup();
    click("Change email");
    fill("Email", "corrected@example.test");
    fill("Password", password);
    fill("Confirm password", password);
    fetchMock.mockResolvedValueOnce(json(challenge, 202));
    click("Send verification code");
    await screen.findByLabelText("Six-digit code");
    post(2, "signup/request-otp", { email: "corrected@example.test" });
  });

  it("uses the longer resend deadline after acceptance and never retries automatically", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    await requestSignup();
    act(() => vi.advanceTimersByTime(2000));
    fetchMock.mockResolvedValueOnce(Response.json({ ...challenge, challengeId: "next" }, {
      status: 202, headers: { "Retry-After": "120" },
    }));
    await act(async () => click("Resend code"));
    expect(screen.getByText("Resend in 2m 0s")).toBeTruthy();
    act(() => vi.advanceTimersByTime(60000));
    expect(screen.getByText("Code expired")).toBeTruthy();
    expect(screen.getByText("Resend in 1m 0s")).toBeTruthy();
    act(() => vi.advanceTimersByTime(60000));
    expect((screen.getByText("Resend code") as HTMLButtonElement).disabled).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("allows verification of the current code while a resend is rate limited", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    await requestSignup();
    act(() => vi.advanceTimersByTime(2000));
    fetchMock.mockResolvedValueOnce(Response.json({ error: "rate_limit_exceeded" }, {
      status: 429, headers: { "Retry-After": "120" },
    }));
    await act(async () => click("Resend code"));
    expect(screen.getByText("Resend in 2m 0s")).toBeTruthy();
    fill("Six-digit code", "001234");
    fetchMock.mockResolvedValueOnce(json(session.user, 201));
    await act(async () => click("Verify and create account"));
    expect(screen.getByText("/signin")).toBeTruthy();
  });

  it("requests a reset with a generic response and returns to sign in after a 204", async () => {
    renderApp("/forgot-password");
    await screen.findByLabelText("Email");
    expect(screen.getByRole("link", { name: "Back to sign in" }).getAttribute("href")).toBe("/signin");
    expect(screen.queryByRole("link", { name: "Back to home page" })).toBeNull();
    fill("Email", email);
    fetchMock.mockResolvedValueOnce(json(challenge, 202));
    click("Send reset code");
    await screen.findByText(/If an account is eligible/);
    expect(screen.queryByRole("link", { name: "Back to home page" })).toBeNull();
    expect(screen.getByRole("link", { name: "Use a different email" }).getAttribute("href")).toBe("/forgot-password");
    post(1, "forgot-password", { email });
    fill("Six-digit code", "012345");
    fill("New password", password);
    fill("Confirm password", password);
    fetchMock.mockResolvedValueOnce(json({ error: "invalid_password_reset" }, 400));
    click("Reset password");
    await screen.findByText(/invalid or expired/);
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    click("Reset password");
    await screen.findByText("/signin");
    post(3, "reset-password", { email, challengeId: "challenge", otp: "012345", newPassword: password });
    expect(screen.queryByLabelText("Six-digit code")).toBeNull();
  });

  it("starts over after a direct visit to reset-password", async () => {
    renderApp("/reset-password");
    await screen.findByText("/forgot-password");
    expect(screen.queryByLabelText("Six-digit code")).toBeNull();
    expect(screen.queryByRole("link", { name: "Back to home page" })).toBeNull();
    fireEvent.click(screen.getByRole("link", { name: "Back to sign in" }));
    await screen.findByText("/signin");
  });

  it("honors Retry-After on reset requests before allowing another attempt", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    renderApp("/forgot-password");
    await screen.findByLabelText("Email");
    fill("Email", email);
    fetchMock.mockResolvedValueOnce(Response.json({ error: "rate_limit_exceeded" }, {
      status: 429, headers: { "Retry-After": "3" },
    }));
    await act(async () => click("Send reset code"));
    expect(screen.getByText("Try again in 3s.")).toBeTruthy();
    click("Send reset code");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    act(() => vi.advanceTimersByTime(3000));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    fetchMock.mockResolvedValueOnce(json(challenge, 202));
    await act(async () => click("Send reset code"));
    expect(screen.getByText("/reset-password")).toBeTruthy();
    expect(screen.getByText("Resend in 2s")).toBeTruthy();
  });

  it("rejects mismatched signup passwords before sending an email", async () => {
    renderApp("/signup");
    await screen.findByLabelText("Name");
    fill("Name", "Alex");
    fill("Email", email);
    fill("Password", password);
    fill("Confirm password", "another password");
    click("Send verification code");
    expect(screen.getByText("Passwords do not match.")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("Google Identity Services", () => {
  function mockIdentity() {
    vi.stubEnv("VITE_GOOGLE_CLIENT_ID", "public-client");
    const initialize = vi.fn<NonNullable<Window["google"]>["accounts"]["id"]["initialize"]>();
    const renderButton = vi.fn();
    vi.stubGlobal("google", { accounts: { id: { initialize, renderButton } } });
    fetchMock.mockResolvedValueOnce(json({ nonce: "server-nonce" }));
    renderApp("/signin");
    return { initialize, renderButton };
  }

  it("fits the Google button to the card after resizing without requesting another nonce", async () => {
    let resize!: () => void;
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: () => void) { resize = callback; }
      observe() {}
      disconnect() {}
    });
    const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(354);
    const { renderButton } = mockIdentity();
    await waitFor(() => expect(renderButton).toHaveBeenCalledTimes(1));
    expect(renderButton).toHaveBeenLastCalledWith(expect.any(HTMLElement), expect.objectContaining({ width: 354 }));
    width.mockReturnValue(308);
    resize();
    expect(renderButton).toHaveBeenLastCalledWith(expect.any(HTMLElement), expect.objectContaining({ width: 308 }));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("passes the server nonce to Google and posts only the credential with cookies", async () => {
    const { initialize } = mockIdentity();
    await waitFor(() => expect(initialize).toHaveBeenCalledTimes(1));
    post(1, "google/challenge", {}, true);
    const config = initialize.mock.calls[0][0];
    expect(config.client_id).toBe("public-client");
    expect(config.nonce).toBe("server-nonce");
    fetchMock.mockResolvedValueOnce(json(session));
    act(() => config.callback({ credential: "mock-id-token" }));
    await screen.findByText("/app/dashboard");
    post(2, "google", { credential: "mock-id-token" }, true);
  });

  it("ignores cancelled credentials and requires a fresh challenge on conflict", async () => {
    const { initialize } = mockIdentity();
    await waitFor(() => expect(initialize).toHaveBeenCalledTimes(1));
    act(() => initialize.mock.calls[0][0].callback({}));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    fetchMock.mockResolvedValueOnce(json({ nonce: "new-nonce" }));
    click("Sign in with Google");
    await waitFor(() => expect(initialize).toHaveBeenCalledTimes(2));
    fetchMock.mockResolvedValueOnce(json({ error: "account_already_exists" }, 409));
    act(() => initialize.mock.calls[1][0].callback({ credential: "mock-id-token" }));
    await screen.findByText(/original method/);
    expect(screen.getByText("/signin")).toBeTruthy();
  });

  it("discards a late Google credential after the five-minute challenge expires", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { initialize } = mockIdentity();
    await act(async () => {});
    expect(initialize).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(300000));
    expect(screen.getByText(/Google sign-in expired/)).toBeTruthy();
    act(() => initialize.mock.calls[0][0].callback({ credential: "late" }));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
