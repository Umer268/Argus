export const apiBasePath = "/api/v1";

export interface User {
  id: string;
  name: string;
  email: string;
  email_verified_at: string | null;
  avatar_url: string | null;
  created_at: string;
  updated_at: string;
}

export interface OtpChallenge {
  challengeId: string;
  expiresInSeconds: number;
  resendCooldownSeconds: number;
  resendAfterSeconds?: number;
}

export interface LoginInput {
  email: string;
  password: string;
}

export interface Session {
  user: User;
  accessToken: string;
}

type Verification = { email: string; challengeId: string; otp: string };
type Empty = Record<string, never>;

interface AuthPosts {
  "/auth/login": [LoginInput, Session];
  "/auth/google/challenge": [Empty, { nonce: string }];
  "/auth/google": [{ credential: string }, Session];
  "/auth/refresh": [Empty, { accessToken: string }];
  "/auth/logout": [Empty, void];
  "/auth/signup/request-otp": [{ email: string }, OtpChallenge];
  "/auth/signup": [Verification & { name: string; password: string }, User];
  "/auth/forgot-password": [{ email: string }, OtpChallenge];
  "/auth/reset-password": [Verification & { newPassword: string }, void];
}

const cookieRoutes = new Set<keyof AuthPosts>([
  "/auth/login", "/auth/google/challenge", "/auth/google", "/auth/refresh", "/auth/logout",
]);

interface ErrorBody {
  error?: string;
  details?: { field: string | null; code: string }[];
  available_from?: string;
  limit?: number;
}

export class ApiError extends Error {
  readonly code: string;
  readonly details: ErrorBody["details"];
  readonly availableFrom: string | undefined;
  readonly limit: number | undefined;
  readonly retryAfter: number;
  readonly requestId: string | null;

  constructor(readonly status: number, body?: ErrorBody, headers?: Headers) {
    super("API request failed");
    this.name = "ApiError";
    this.code = body?.error ?? (status === 0 ? "network_error" : "unexpected_response");
    this.details = body?.details;
    this.availableFrom = body?.available_from;
    this.limit = body?.limit;
    this.retryAfter = Number(headers?.get("Retry-After")) || 0;
    this.requestId = headers?.get("X-Request-ID") ?? null;
  }
}

export interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  body?: unknown;
  signal?: AbortSignal;
}

export type AuthenticatedRequest = <T>(path: `/${string}`, options?: RequestOptions) => Promise<T>;

async function requestJson<T>(
  path: `/${string}`,
  { method = "GET", body, signal, token, cookies }: RequestOptions & { token?: string; cookies?: boolean } = {},
): Promise<{ data: T; headers: Headers }> {
  const headers = new Headers();
  signal?.throwIfAborted();
  if (body !== undefined) headers.set("Content-Type", "application/json");
  if (token) headers.set("Authorization", `Bearer ${token}`);

  let response: Response;
  try {
    response = await fetch(apiBasePath + path, {
      method, headers, signal, credentials: cookies ? "include" : "omit",
      body: JSON.stringify(body),
    });
  } catch {
    if (signal?.aborted) throw signal.reason;
    throw new ApiError(0);
  }

  signal?.throwIfAborted();
  if (response.status === 204) return { data: undefined as T, headers: response.headers };
  let value;
  if (response.headers.get("Content-Type")?.includes("application/json")) {
    try {
      value = await response.json();
    } catch {
      signal?.throwIfAborted();
    }
  }
  signal?.throwIfAborted();
  if (!response.ok || value == null) throw new ApiError(response.status, value, response.headers);
  return { data: value, headers: response.headers };
}

export async function apiRequest<T>(
  path: `/${string}`, options?: RequestOptions & { token?: string; cookies?: boolean },
): Promise<T> {
  return (await requestJson<T>(path, options)).data;
}

export async function requestOtp(
  path: "/auth/signup/request-otp" | "/auth/forgot-password", email: string, signal: AbortSignal,
): Promise<OtpChallenge> {
  const { data, headers } = await requestJson<OtpChallenge>(path, { method: "POST", body: { email }, signal });
  const retryAfter = Number(headers.get("Retry-After"));
  return Number.isSafeInteger(retryAfter) && retryAfter > 0 ? { ...data, resendAfterSeconds: retryAfter } : data;
}

export function authPost<Path extends keyof AuthPosts>(
  path: Path, body: AuthPosts[Path][0], signal?: AbortSignal,
): Promise<AuthPosts[Path][1]> {
  return apiRequest(path, { method: "POST", body, cookies: cookieRoutes.has(path), signal });
}
