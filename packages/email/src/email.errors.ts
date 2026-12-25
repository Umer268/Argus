import type { ErrorResponse } from "resend";
import type { EmailFailure } from "./email.types.js";

function parseRetryAfter(value: string | undefined, now: number): number | undefined {
  if (!value) return;
  if (/^\d+$/.test(value)) {
    const delay = Number(value) * 1000;
    return Number.isSafeInteger(delay) ? delay : undefined;
  }
  if (!/^\w{3}, \d{2} \w{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(value)) return;
  const delay = Date.parse(value) - now;
  if (Number.isSafeInteger(delay)) return Math.max(0, delay);
}

export function classifyResendError(
  { name, statusCode }: ErrorResponse,
  headers: Record<string, string> | null,
  timedOut: boolean,
  now = Date.now(),
): EmailFailure {
  // The SDK normalizes response header names to lowercase.
  const retryAfterMs = parseRetryAfter(headers?.["retry-after"], now);
  const failure = classifyError(name, statusCode, timedOut);
  return retryAfterMs === undefined ? failure : { ...failure, retryAfterMs };
}

function classifyError(name: string, statusCode: number | null, timedOut: boolean): EmailFailure {
  switch (name) {
    case "daily_quota_exceeded":
    case "monthly_quota_exceeded":
      return { kind: "quota_exhausted", code: name };
    case "rate_limit_exceeded":
    case "concurrent_idempotent_requests":
      return { kind: "retryable_failure", code: name };
    case "invalid_idempotent_request":
      return { kind: "uncertain", code: name };
    case "invalid_idempotency_key":
      return { kind: "permanent_failure", code: name };
    case "service_unavailable":
    case "internal_server_error":
    case "dns_lookup_failed":
      return { kind: "retryable_failure", code: "temporary_provider_failure" };
    case "missing_api_key":
    case "invalid_api_key":
    case "restricted_api_key":
    case "suspended_api_key":
    case "invalid_permission":
      return { kind: "permanent_failure", code: "authentication_error" };
  }

  if (statusCode == null) {
    return { kind: "uncertain", code: timedOut ? "request_timeout" : "network_error" };
  }
  if (statusCode === 401 || (statusCode === 403 && name !== "validation_error")) {
    return { kind: "permanent_failure", code: "authentication_error" };
  }
  if (statusCode === 408) return { kind: "uncertain", code: "request_timeout" };
  if (statusCode === 429) return { kind: "retryable_failure", code: "rate_limit_exceeded" };
  if (statusCode >= 500) return { kind: "retryable_failure", code: "temporary_provider_failure" };
  if (statusCode === 400 || statusCode === 422 || name === "validation_error") {
    return { kind: "permanent_failure", code: "validation_error" };
  }
  return { kind: "permanent_failure", code: "provider_rejected" };
}
