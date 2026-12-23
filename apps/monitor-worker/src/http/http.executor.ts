import * as http from "node:http";
import * as https from "node:https";
import { checkServerIdentity } from "node:tls";
import type { MonitorCheckErrorType } from "@argus/database";
import { resolvePublicAddress } from "./dns-resolver.js";
import type { HttpCheckConfig, HttpCheckResult } from "./http.types.js";
import type { PublicAddress } from "./ip-policy.js";
import { validateHttpUrl, type HttpTarget } from "./url-policy.js";

const maxHeaderBytes = 16 * 1024;
const maxBodyBytes = 1024 * 1024;
const maxTimeoutMs = 15_000;

const errorMessages: Record<MonitorCheckErrorType, string> = {
  TIMEOUT: "Request timed out",
  DNS_ERROR: "DNS lookup failed",
  CONNECTION_ERROR: "Connection failed",
  TLS_ERROR: "TLS connection failed",
  UNEXPECTED_STATUS: "Unexpected HTTP status",
  RESPONSE_TOO_LARGE: "Response exceeded the size limit",
  NETWORK_ERROR: "Network request failed",
};
const connectionErrors = new Set(["ECONNREFUSED", "ECONNRESET", "EHOSTUNREACH", "ENETUNREACH", "EHOSTDOWN", "ENETDOWN", "EPIPE"]);
const certificateErrors = new Set([
  "DEPTH_ZERO_SELF_SIGNED_CERT", "SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "INVALID_CA",
]);

type Observation =
  | { kind: "response"; statusCode: number; responseSizeBytes: number }
  | { kind: "failed"; statusCode: number | null; errorType: MonitorCheckErrorType }
  | { kind: "aborted"; statusCode: number | null };

function classifyTransportError(error: unknown, statusCode: number | null): MonitorCheckErrorType {
  const code = error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : "";
  if (code === "ETIMEDOUT") return "TIMEOUT";
  if (code === "HPE_HEADER_OVERFLOW") return "RESPONSE_TOO_LARGE";
  if (code.startsWith("ERR_TLS_") || code.startsWith("ERR_SSL_") || code.startsWith("CERT_") || certificateErrors.has(code)) {
    return "TLS_ERROR";
  }
  if (statusCode === null && connectionErrors.has(code)) return "CONNECTION_ERROR";
  return "NETWORK_ERROR";
}

function requestPinnedAddress(
  target: HttpTarget,
  address: PublicAddress,
  method: HttpCheckConfig["method"],
  signal: AbortSignal,
): Promise<Observation> {
  const secure = target.protocol === "https:";
  // Each request owns its agent and its TLS sessions. The agent has an empty proxy configuration.
  const agent = secure
    ? new https.Agent({ keepAlive: false, maxCachedSessions: 0, proxyEnv: {} })
    : new http.Agent({ keepAlive: false, proxyEnv: {} });
  const requestOptions: https.RequestOptions = {
    agent,
    hostname: address.address,
    port: target.port,
    family: address.family,
    path: target.path,
    method,
    headers: { Host: target.hostHeader, "Accept-Encoding": "identity" },
    maxHeaderSize: maxHeaderBytes,
    insecureHTTPParser: false,
    lookup: (_hostname, _options, callback) => callback(new Error("Unexpected transport DNS lookup"), "", 0),
    ...(secure && {
      servername: target.literalAddress ? "" : target.hostname,
      rejectUnauthorized: true,
      checkServerIdentity: (_hostname, certificate) => checkServerIdentity(target.hostname, certificate),
    }),
  };

  return new Promise((resolve) => {
    let request: http.ClientRequest | undefined;
    let response: http.IncomingMessage | undefined;
    let statusCode: number | null = null;
    let settled = false;

    function finish(result: Observation) {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      if (result.kind !== "response") {
        response?.destroy();
        request?.destroy();
      }
      agent.destroy();
      resolve(result);
    }

    const fail = (errorType: MonitorCheckErrorType) => finish({ kind: "failed", statusCode, errorType });
    const onAbort = () => finish({ kind: "aborted", statusCode });
    if (signal.aborted) return onAbort();
    signal.addEventListener("abort", onAbort, { once: true });

    try {
      const transport = secure ? https : http;
      request = transport.request(requestOptions, (incoming) => {
        response = incoming;
        response.once("error", () => fail("NETWORK_ERROR"));
        if (settled) return response.destroy();
        const code = response.statusCode;
        if (code === undefined || code < 100 || code > 599) return fail("NETWORK_ERROR");
        statusCode = code;

        let bytes = 0;
        response.once("close", () => fail("NETWORK_ERROR"));
        response.once("end", () => {
          if (!incoming.complete) return fail("NETWORK_ERROR");
          finish({ kind: "response", statusCode: code, responseSizeBytes: bytes });
        });
        if (method === "HEAD") response.resume();
        else response.on("data", (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > maxBodyBytes) fail("RESPONSE_TOO_LARGE");
        });
      });
      request.once("error", (error) => fail(classifyTransportError(error, statusCode)));
      request.once("upgrade", (incoming, socket) => {
        statusCode = incoming.statusCode ?? null;
        socket.destroy();
        fail("NETWORK_ERROR");
      });
      request.end();
    } catch (error) {
      fail(classifyTransportError(error, statusCode));
    }
  });
}

export async function executeHttpCheck(config: HttpCheckConfig): Promise<HttpCheckResult> {
  const { url, method, timeoutMs, expectedStatus, signal } = config;
  if (signal?.aborted) return { kind: "cancelled" };
  const startedAt = new Date();
  const start = performance.now();
  if ((method !== "GET" && method !== "HEAD") || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > maxTimeoutMs ||
      !Number.isInteger(expectedStatus) || expectedStatus < 100 || expectedStatus > 599) {
    return { kind: "rejected", reason: "INVALID_CONFIG" };
  }

  const decision = validateHttpUrl(url);
  if ("reason" in decision) return { kind: "rejected", reason: decision.reason };
  const target = decision.target;
  const deadline = start + timeoutMs;
  const controller = new AbortController();
  let cancelled = false;
  const onCancel = () => {
    if (controller.signal.aborted) return;
    cancelled = true;
    controller.abort();
  };
  const timer = setTimeout(() => controller.abort(), Math.max(0, Math.ceil(deadline - performance.now())));
  signal?.addEventListener("abort", onCancel, { once: true });

  function timing() {
    const responseTimeMs = Math.round(performance.now() - start);
    return { startedAt, completedAt: new Date(startedAt.getTime() + responseTimeMs), responseTimeMs };
  }

  function failure(errorType: MonitorCheckErrorType, statusCode: number | null = null, responseSizeBytes: number | null = null): HttpCheckResult {
    return { kind: "failed", ...timing(), statusCode, responseSizeBytes, isSuccess: false, errorType, errorMessage: errorMessages[errorType] };
  }

  function interrupted(statusCode: number | null = null): HttpCheckResult | null {
    if (cancelled) return { kind: "cancelled" };
    if (controller.signal.aborted || performance.now() >= deadline) return failure("TIMEOUT", statusCode);
    return null;
  }

  try {
    let address = target.literalAddress;
    if (!address) {
      const resolution = await resolvePublicAddress(target.hostname, controller.signal);
      if (resolution.kind === "rejected" && !cancelled) return { kind: "rejected", reason: "FORBIDDEN_DESTINATION" };
      const stopped = interrupted();
      if (stopped) return stopped;
      if (resolution.kind === "failed") return failure(resolution.errorType);
      if (resolution.kind !== "resolved") return failure("TIMEOUT");
      address = resolution.address;
    }
    const stopped = interrupted();
    if (stopped) return stopped;

    const result = await requestPinnedAddress(target, address, method, controller.signal);
    const aborted = interrupted(result.statusCode);
    if (aborted) return aborted;
    if (result.kind === "failed") return failure(result.errorType, result.statusCode);
    if (result.kind === "aborted") return failure("TIMEOUT", result.statusCode);
    const { statusCode, responseSizeBytes } = result;
    if (statusCode !== expectedStatus) return failure("UNEXPECTED_STATUS", statusCode, responseSizeBytes);
    return { kind: "success", ...timing(), statusCode, responseSizeBytes, isSuccess: true, errorType: null, errorMessage: null };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onCancel);
  }
}
