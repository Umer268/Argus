import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AuthSession } from "./session";

const fetchMock = vi.fn<typeof fetch>();
const input = { email: "user@example.test", password: "password" };
const user = { id: "first", email: input.email };
const other = { id: "second", email: "another@example.test" };
const unauthorized = () => Response.json({ error: "unauthorized" }, { status: 401 });
const refreshed = () => Response.json({ accessToken: "new" });
let cache: QueryClient;
let session: AuthSession;

function deferredResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  return { promise, resolve };
}

beforeEach(async () => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset().mockResolvedValueOnce(Response.json({ accessToken: "old", user }));
  cache = new QueryClient();
  session = new AuthSession(cache);
  await session.login(input);
  cache.setQueryData(["private"], "first user data");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("shares a rotation across simultaneous and delayed 401 responses", async () => {
  const late = deferredResponse();
  const rotation = deferredResponse();
  fetchMock.mockResolvedValueOnce(unauthorized())
    .mockResolvedValueOnce(unauthorized())
    .mockReturnValueOnce(late.promise)
    .mockReturnValueOnce(rotation.promise)
    .mockResolvedValueOnce(Response.json(user))
    .mockImplementation(async () => Response.json([]));

  const requests = [session.request("/monitors"), session.request("/monitors"), session.request("/monitors")];
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(5));
  rotation.resolve(refreshed());
  await Promise.all(requests.slice(0, 2));
  late.resolve(unauthorized());
  await expect(Promise.all(requests)).resolves.toEqual([[], [], []]);

  const calls = fetchMock.mock.calls;
  expect(calls.filter(([url]) => url === "/api/v1/auth/refresh")).toHaveLength(1);
  expect(calls[4][1]?.credentials).toBe("include");
  for (const [, init] of calls.slice(5)) {
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer new");
    expect(init?.credentials).toBe("omit");
  }
  expect(cache.getQueryData(["private"])).toBe("first user data");
  expect(session.snapshot()).toEqual({ status: "authenticated", user, signInMethod: "password" });
});

it("expires the session after a failed refresh", async () => {
  fetchMock.mockResolvedValueOnce(unauthorized()).mockResolvedValueOnce(unauthorized());
  await expect(session.request("/monitors")).rejects.toMatchObject({ status: 401 });
  expect(session.snapshot().status).toBe("unauthenticated");
  expect(cache.getQueryData(["private"])).toBeUndefined();
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

it("stops after a single retry even if the renewed token is rejected", async () => {
  fetchMock.mockResolvedValueOnce(unauthorized())
    .mockResolvedValueOnce(refreshed())
    .mockResolvedValueOnce(Response.json(user))
    .mockResolvedValueOnce(unauthorized());
  await expect(session.request("/monitors")).rejects.toMatchObject({ status: 401 });
  expect(session.snapshot().status).toBe("unauthenticated");
  expect(fetchMock).toHaveBeenCalledTimes(5);
});

it("discards a refresh response delivered after logout", async () => {
  const rotation = deferredResponse();
  fetchMock.mockResolvedValueOnce(unauthorized())
    .mockReturnValueOnce(rotation.promise)
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  const request = session.request("/monitors");
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
  await session.logout();
  rotation.resolve(refreshed());
  await expect(request).rejects.toMatchObject({ name: "AbortError" });
  expect(session.snapshot().status).toBe("unauthenticated");
  expect(fetchMock).toHaveBeenCalledTimes(4);
});

it("isolates cache entries and pending requests on an account change", async () => {
  const late = deferredResponse();
  fetchMock.mockReturnValueOnce(late.promise)
    .mockResolvedValueOnce(Response.json({ user: other, accessToken: "second" }));
  const request = session.request("/monitors");
  await session.login({ ...input, email: other.email });
  late.resolve(Response.json(["old data"]));
  await expect(request).rejects.toMatchObject({ name: "AbortError" });
  expect(session.snapshot()).toEqual({ status: "authenticated", user: other, signInMethod: "password" });
  expect(cache.getQueryData(["private"])).toBeUndefined();
});

it("clears the local session even when the logout request fails", async () => {
  fetchMock.mockRejectedValueOnce(new Error("offline"));
  await session.logout();
  expect(session.snapshot()).toEqual({ status: "unauthenticated", logoutFailed: true });
  expect(cache.getQueryData(["private"])).toBeUndefined();
});

it("clears private data when another tab reports an account change", () => {
  const channel = { onmessage: () => {}, close: vi.fn() };
  vi.stubGlobal("BroadcastChannel", class {
    constructor() { return channel; }
  });
  const close = session.start();
  channel.onmessage();
  expect(session.snapshot().status).toBe("unauthenticated");
  expect(cache.getQueryData(["private"])).toBeUndefined();
  close();
  expect(channel.close).toHaveBeenCalledOnce();
});

it("does not replay an old account's request with a different account's cookie", async () => {
  fetchMock.mockResolvedValueOnce(unauthorized())
    .mockResolvedValueOnce(refreshed())
    .mockResolvedValueOnce(Response.json(other));
  await expect(session.request("/monitors")).rejects.toMatchObject({ name: "AbortError" });
  expect(session.snapshot()).toEqual({ status: "authenticated", user: other });
  expect(cache.getQueryData(["private"])).toBeUndefined();
  expect(fetchMock).toHaveBeenCalledTimes(4);
});

it("cancels an individual request without expiring the session", async () => {
  const controller = new AbortController();
  fetchMock.mockImplementationOnce(async (_, options) => {
    controller.abort();
    options?.signal?.throwIfAborted();
    return unauthorized();
  });
  await expect(session.request("/monitors", { signal: controller.signal }))
    .rejects.toMatchObject({ name: "AbortError" });
  expect(session.snapshot().status).toBe("authenticated");
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it("serializes refreshes across tabs using a shared Web Lock", async () => {
  let queue = Promise.resolve();
  const lock = vi.fn((name: string, operation: () => Promise<void>) => {
    const result = queue.then(operation);
    queue = result;
    return result;
  });
  vi.stubGlobal("navigator", { locks: { request: lock } });
  vi.stubGlobal("BroadcastChannel", undefined);
  const second = new AuthSession(new QueryClient());
  const rotation = deferredResponse();
  fetchMock.mockReturnValueOnce(rotation.promise)
    .mockResolvedValueOnce(Response.json(user))
    .mockResolvedValueOnce(refreshed())
    .mockResolvedValueOnce(Response.json(user));

  const closeFirst = new AuthSession(cache).start();
  const closeSecond = second.start();
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  expect(lock).toHaveBeenCalledTimes(2);
  expect(lock.mock.calls[0][0]).toBe(lock.mock.calls[1][0]);
  rotation.resolve(refreshed());
  await queue;
  expect(second.snapshot().status).toBe("authenticated");
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
    "/api/v1/auth/login", "/api/v1/auth/refresh", "/api/v1/auth/me",
    "/api/v1/auth/refresh", "/api/v1/auth/me",
  ]);
  closeFirst();
  closeSecond();
});
