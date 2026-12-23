import { EventEmitter, once } from "node:events";
import * as http from "node:http";
import * as https from "node:https";
import * as net from "node:net";
import type { DetailedPeerCertificate } from "node:tls";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { executeHttpCheck } from "../src/http/http.executor.js";
import type { HttpCheckConfig } from "../src/http/http.types.js";

const dns = vi.hoisted(() => ({ resolve4: vi.fn(), resolve6: vi.fn(), cancel: vi.fn() }));
vi.mock("node:dns/promises", () => ({
  Resolver: class {
    resolve4 = dns.resolve4;
    resolve6 = dns.resolve6;
    cancel = dns.cancel;
  },
}));
vi.mock("node:http", async (original) => ({ ...await original<typeof http>(), request: vi.fn() }));
vi.mock("node:https", async (original) => ({ ...await original<typeof https>(), request: vi.fn() }));

type RequestCall = (options: https.RequestOptions, listener?: (response: http.IncomingMessage) => void) => http.ClientRequest;
const requestHttp = vi.mocked(http.request as RequestCall);
const requestHttps = vi.mocked(https.request as RequestCall);
const actualHttp = await vi.importActual<typeof http>("node:http");
const servers: net.Server[] = [];
const config: HttpCheckConfig = { url: "http://example.com/health?source=argus", method: "GET", timeoutMs: 2_000, expectedStatus: 200 };

function failure(code: string) {
  return Object.assign(new Error("Untrusted raw details"), { code });
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

async function listen(server: net.Server): Promise<number> {
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return (server.address() as net.AddressInfo).port;
}

function routeToFixture(port: number) {
  // Replace the destination only at the test transport boundary. Production always uses the vetted numeric address.
  requestHttp.mockImplementation((options, listener) => actualHttp.request({
    ...options, hostname: "127.0.0.1", port, family: 4,
  }, listener));
}

async function serve(handler: http.RequestListener) {
  routeToFixture(await listen(actualHttp.createServer(handler)));
}

function rejectRequest(error: Error) {
  const request = Object.assign(new EventEmitter(), {
    end: () => queueMicrotask(() => request.emit("error", error)),
    destroy: vi.fn(),
  });
  return request as unknown as http.ClientRequest;
}

beforeEach(() => {
  vi.resetAllMocks();
  dns.resolve4.mockResolvedValue(["8.8.8.8"]);
  dns.resolve6.mockRejectedValue(failure("ENODATA"));
  requestHttp.mockImplementation(() => { throw new Error("Unexpected test HTTP request"); });
  requestHttps.mockImplementation(() => { throw new Error("Unexpected test HTTPS request"); });
});

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => {
    server.close(() => resolve());
    if (server instanceof http.Server) server.closeAllConnections();
  })));
});

test("streams a GET and sends only the fixed headers to the pinned address", async () => {
  const observed: { host?: string; encoding?: string; path?: string } = {};
  await serve((request, response) => {
    observed.host = request.headers.host;
    observed.encoding = request.headers["accept-encoding"];
    observed.path = request.url;
    response.setHeader("X-Private-Response", "discard");
    response.write("hello ");
    response.end("world");
  });
  const result = await executeHttpCheck(config);
  expect(result).toEqual({
    kind: "success", isSuccess: true, statusCode: 200, responseSizeBytes: 11, errorType: null, errorMessage: null,
    startedAt: expect.any(Date), completedAt: expect.any(Date), responseTimeMs: expect.any(Number),
  });
  if (result.kind === "success") {
    expect(result.completedAt.getTime() - result.startedAt.getTime()).toBe(result.responseTimeMs);
  }
  expect(observed).toEqual({ host: "example.com", encoding: "identity", path: "/health?source=argus" });
  expect(requestHttp).toHaveBeenCalledWith(expect.objectContaining({
    hostname: "8.8.8.8", family: 4, port: 80, maxHeaderSize: 16 * 1024, insecureHTTPParser: false,
  }), expect.any(Function));
});

test("reports zero body bytes on HEAD regardless of the advertised content length", async () => {
  await serve((request, response) => {
    expect(request.method).toBe("HEAD");
    response.writeHead(200, { "Content-Length": 2 * 1024 * 1024 });
    response.end();
  });
  expect(await executeHttpCheck({ ...config, method: "HEAD" })).toMatchObject({
    kind: "success", isSuccess: true, responseSizeBytes: 0,
  });
});

test("counts the compressed wire payload without decompressing it", async () => {
  const compressed = gzipSync(Buffer.alloc(2 * 1024 * 1024, 0x61));
  await serve((_request, response) => {
    response.writeHead(200, { "Content-Encoding": "gzip" });
    response.end(compressed);
  });
  expect(await executeHttpCheck(config)).toMatchObject({ kind: "success", responseSizeBytes: compressed.length });
});

test("classifies an unexpected HTTP status and reports the complete body size", async () => {
  await serve((_request, response) => {
    response.writeHead(503);
    response.end("down");
  });
  expect(await executeHttpCheck(config)).toMatchObject({
    kind: "failed", isSuccess: false, statusCode: 503, responseSizeBytes: 4,
    errorType: "UNEXPECTED_STATUS", errorMessage: "Unexpected HTTP status",
  });
});

test("never follows a redirect even when the configured expected status matches", async () => {
  await serve((_request, response) => {
    response.writeHead(302, { Location: "http://localhost/hidden" });
    response.end();
  });
  expect(await executeHttpCheck({ ...config, expectedStatus: 302 })).toMatchObject({ kind: "success", statusCode: 302 });
  expect(dns.resolve4).toHaveBeenCalledTimes(1);
  expect(requestHttp).toHaveBeenCalledTimes(1);
});

test.each(["ENOTFOUND", "ESERVFAIL", "EREFUSED"])("fails closed if either DNS family returns %s", async (code) => {
  dns.resolve6.mockRejectedValue(failure(code));
  expect(await executeHttpCheck(config)).toMatchObject({
    kind: "failed", errorType: "DNS_ERROR", errorMessage: "DNS lookup failed", statusCode: null, responseSizeBytes: null,
  });
  expect(requestHttp).not.toHaveBeenCalled();
});

test("reports DNS failure when both record families are absent", async () => {
  dns.resolve4.mockRejectedValue(failure("ENODATA"));
  expect(await executeHttpCheck(config)).toMatchObject({ kind: "failed", errorType: "DNS_ERROR" });
  expect(requestHttp).not.toHaveBeenCalled();
});

test("uses the shorter absolute deadline during DNS and cancels the resolver", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  dns.resolve6.mockReturnValue(new Promise(() => {}));
  const check = executeHttpCheck({ ...config, timeoutMs: 100 });
  await vi.advanceTimersByTimeAsync(100);
  expect(await check).toMatchObject({ kind: "failed", errorType: "TIMEOUT", statusCode: null });
  expect(dns.cancel).toHaveBeenCalledOnce();
  expect(requestHttp).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

test("caps DNS time even when the whole check has a longer timeout", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  dns.resolve6.mockReturnValue(new Promise(() => {}));
  const check = executeHttpCheck({ ...config, timeoutMs: 10_000 });
  await vi.advanceTimersByTimeAsync(5_000);
  expect(await check).toMatchObject({ kind: "failed", errorType: "TIMEOUT", responseTimeMs: 5_000 });
  expect(dns.cancel).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

test.each([
  { ipv4: ["8.8.8.8", "10.0.0.1"], ipv6: ["2606:4700:4700::1111"] },
  { ipv4: ["8.8.8.8"], ipv6: ["2606:4700:4700::1111", "fc00::1"] },
  { ipv4: ["8.8.8.8"], ipv6: ["::ffff:8.8.8.8"] },
  { ipv4: ["8.8.8.8"], ipv6: ["8.8.4.4"] },
])("rejects all DNS answers when a record is forbidden or in the wrong family", async ({ ipv4, ipv6 }) => {
  dns.resolve4.mockResolvedValue(ipv4);
  dns.resolve6.mockResolvedValue(ipv6);
  expect(await executeHttpCheck(config)).toEqual({ kind: "rejected", reason: "FORBIDDEN_DESTINATION" });
  expect(requestHttp).not.toHaveBeenCalled();
});

test("pins the first validated IP without a second DNS query or connection retry", async () => {
  dns.resolve4.mockResolvedValueOnce(["8.8.8.8", "8.8.4.4"]).mockResolvedValueOnce(["127.0.0.1"]);
  dns.resolve6.mockResolvedValue(["2606:4700:4700::1111"]);
  requestHttp.mockImplementation(() => rejectRequest(failure("ECONNREFUSED")));
  expect(await executeHttpCheck(config)).toMatchObject({ kind: "failed", errorType: "CONNECTION_ERROR" });
  expect(requestHttp).toHaveBeenCalledTimes(1);
  expect(dns.resolve4).toHaveBeenCalledExactlyOnceWith("example.com.");
  expect(dns.resolve6).toHaveBeenCalledExactlyOnceWith("example.com.");
  const [options] = requestHttp.mock.calls[0];
  expect(options.hostname).toBe("8.8.8.8");
  const unexpectedLookup = vi.fn();
  options.lookup!("example.com", { family: 4 }, unexpectedLookup);
  expect(unexpectedLookup).toHaveBeenCalledWith(expect.any(Error), "", 0);
});

test("uses a validated public IPv6 literal without resolving it", async () => {
  await serve((_request, response) => response.end());
  expect(await executeHttpCheck({ ...config, url: "http://[2606:4700:4700::1111]/" })).toMatchObject({ kind: "success" });
  expect(requestHttp).toHaveBeenCalledWith(expect.objectContaining({ hostname: "2606:4700:4700::1111", family: 6 }), expect.any(Function));
  expect(dns.resolve4).not.toHaveBeenCalled();
  expect(dns.resolve6).not.toHaveBeenCalled();
});

test("creates a fresh agent per check and ignores user-supplied proxy and header options", async () => {
  await serve((_request, response) => response.end());
  const extraConfig = { ...config, proxy: "http://proxy.example.com", headers: { Authorization: "private" } };
  expect(await executeHttpCheck(extraConfig)).toMatchObject({ kind: "success" });
  expect(await executeHttpCheck(config)).toMatchObject({ kind: "success" });
  const [[first], [second]] = requestHttp.mock.calls;
  expect(first.agent).not.toBe(second.agent);
  expect(first.headers).toEqual({ Host: "example.com", "Accept-Encoding": "identity" });
});

test("classifies a failed connection using a local socket fixture", async () => {
  routeToFixture(await listen(net.createServer((socket) => socket.destroy())));
  expect(await executeHttpCheck(config)).toMatchObject({ kind: "failed", errorType: "CONNECTION_ERROR", statusCode: null });
});

test("requires a trusted HTTPS certificate and verifies the URL hostname instead of the pinned IP", async () => {
  requestHttps.mockImplementation((options) => {
    expect(options).toMatchObject({ hostname: "8.8.8.8", port: 443, servername: "example.com", rejectUnauthorized: true });
    expect(options.headers).toEqual({ Host: "example.com", "Accept-Encoding": "identity" });
    const certificate = { subjectaltname: "DNS:other.example.com" } as DetailedPeerCertificate;
    const identityError = options.checkServerIdentity!("8.8.8.8", certificate);
    expect(identityError).toMatchObject({ code: "ERR_TLS_CERT_ALTNAME_INVALID" });
    return rejectRequest(identityError!);
  });
  const result = await executeHttpCheck({ ...config, url: "https://example.com/?secret=private" });
  expect(result).toMatchObject({ kind: "failed", errorType: "TLS_ERROR", errorMessage: "TLS connection failed", statusCode: null });
  expect(JSON.stringify(result)).not.toContain("private");
  expect(JSON.stringify(result)).not.toContain("8.8.8.8");
});

test("classifies certificate chain errors without leaking details", async () => {
  requestHttps.mockImplementation(() => rejectRequest(failure("DEPTH_ZERO_SELF_SIGNED_CERT")));
  expect(await executeHttpCheck({ ...config, url: "https://example.com" })).toMatchObject({
    kind: "failed", errorType: "TLS_ERROR", errorMessage: "TLS connection failed",
  });
});

test("times out while waiting for response headers and closes the socket", async () => {
  const closed = deferred();
  await serve((_request, response) => { response.on("close", closed.resolve); });
  const result = await executeHttpCheck({ ...config, timeoutMs: 250 });
  expect(result).toMatchObject({ kind: "failed", errorType: "TIMEOUT", statusCode: null, responseSizeBytes: null });
  await closed.promise;
  expect(requestHttp.mock.results[0].value.destroyed).toBe(true);
});

test("enforces an absolute timeout even while response bytes keep arriving", async () => {
  const closed = deferred();
  await serve((_request, response) => {
    response.write("start");
    const interval = setInterval(() => response.write("more"), 15);
    response.on("close", () => { clearInterval(interval); closed.resolve(); });
  });
  expect(await executeHttpCheck({ ...config, timeoutMs: 250 })).toMatchObject({
    kind: "failed", errorType: "TIMEOUT", statusCode: 200, responseSizeBytes: null,
  });
  await closed.promise;
});

test("classifies a truncated response without reporting a complete body size", async () => {
  await serve((_request, response) => {
    response.writeHead(200, { "Content-Length": 100 });
    response.end("partial");
  });
  expect(await executeHttpCheck(config)).toMatchObject({ kind: "failed", errorType: "NETWORK_ERROR", statusCode: 200, responseSizeBytes: null });
});

test("rejects oversized response headers at the Node HTTP parser", async () => {
  await serve((_request, response) => {
    response.writeHead(200, { "X-Large": "a".repeat(16 * 1024) });
    response.end();
  });
  expect(await executeHttpCheck(config)).toMatchObject({
    kind: "failed", errorType: "RESPONSE_TOO_LARGE", statusCode: null, responseSizeBytes: null,
  });
  expect(requestHttp.mock.results[0].value.destroyed).toBe(true);
});

test.each([false, true])("enforces the streaming response-body limit with overflow %s", async (overflow) => {
  const size = 1024 * 1024;
  await serve((_request, response) => {
    response.write(Buffer.alloc(size / 2));
    response.end(Buffer.alloc(size / 2 + Number(overflow)));
  });
  const result = await executeHttpCheck(config);
  expect(result).toMatchObject(overflow
    ? { kind: "failed", errorType: "RESPONSE_TOO_LARGE", statusCode: 200, responseSizeBytes: null }
    : { kind: "success", statusCode: 200, responseSizeBytes: size });
});

test("cancels before an outbound operation when the caller has already aborted", async () => {
  const controller = new AbortController();
  controller.abort();
  expect(await executeHttpCheck({ ...config, signal: controller.signal })).toEqual({ kind: "cancelled" });
  expect(dns.resolve4).not.toHaveBeenCalled();
  expect(requestHttp).not.toHaveBeenCalled();
});

test("cancels a pending DNS query without recording a failed check", async () => {
  const controller = new AbortController();
  dns.resolve4.mockReturnValue(new Promise(() => {}));
  const check = executeHttpCheck({ ...config, signal: controller.signal });
  controller.abort(new Error("Untrusted cancellation reason"));
  expect(await check).toEqual({ kind: "cancelled" });
  expect(dns.cancel).toHaveBeenCalledOnce();
  expect(requestHttp).not.toHaveBeenCalled();
});

test("cancels an active response and releases the transport without recording downtime", async () => {
  const started = deferred();
  const closed = deferred();
  await serve((_request, response) => {
    response.on("close", closed.resolve);
    response.write("partial");
    started.resolve();
  });
  const controller = new AbortController();
  const check = executeHttpCheck({ ...config, signal: controller.signal });
  await started.promise;
  controller.abort();
  expect(await check).toEqual({ kind: "cancelled" });
  await closed.promise;
  expect(requestHttp.mock.results[0].value.destroyed).toBe(true);
});

test("returns policy rejections without querying DNS or opening a socket", async () => {
  expect(await executeHttpCheck({ ...config, url: "http://127.0.0.1/" })).toEqual({ kind: "rejected", reason: "FORBIDDEN_DESTINATION" });
  expect(await executeHttpCheck({ ...config, url: "https://example.com:7443" })).toEqual({ kind: "rejected", reason: "INVALID_URL" });
  expect(await executeHttpCheck({ ...config, timeoutMs: 2_147_483_648 })).toEqual({ kind: "rejected", reason: "INVALID_CONFIG" });
  expect(dns.resolve4).not.toHaveBeenCalled();
  expect(requestHttp).not.toHaveBeenCalled();
  expect(requestHttps).not.toHaveBeenCalled();
});
