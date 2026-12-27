import type { QueryClient } from "@tanstack/react-query";
import {
  ApiError, apiRequest, authPost,
  type LoginInput, type RequestOptions, type Session, type User,
} from "../api/client";

export type SignInMethod = "password" | "google";

export type AuthState =
  | { status: "loading" }
  | { status: "unauthenticated"; error?: ApiError; logoutFailed?: boolean }
  | { status: "authenticated"; user: User; signInMethod?: SignInMethod };

// Acquire the lock before fetch reads the shared cookie. Keep it until the
// browser has processed Set-Cookie, including on login and logout.
function withCookieLock<T>(operation: () => Promise<T>): Promise<T> {
  return navigator.locks
    ? navigator.locks.request("argus:auth-cookie", operation)
    : operation();
}

export class AuthSession {
  private state: AuthState = { status: "loading" };
  private token?: string;
  private lifetime = new AbortController();
  private refreshing?: Promise<string>;
  private channel?: BroadcastChannel;
  private listeners = new Set<() => void>();

  constructor(private readonly cache: QueryClient) {}

  snapshot = () => this.state;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  start() {
    if (typeof BroadcastChannel !== "undefined") {
      this.channel = new BroadcastChannel("argus:auth");
      this.channel.onmessage = () => this.clear();
    }
    if (this.state.status === "loading" && !this.refreshing) {
      void this.refresh().catch(() => {
        // The refresh handler publishes the unauthenticated state.
      });
    }
    return () => {
      this.channel?.close();
      this.channel = undefined;
    };
  }

  private publish(state: AuthState) {
    this.state = state;
    this.listeners.forEach(listener => listener());
  }

  private invalidate() {
    this.lifetime.abort();
    this.lifetime = new AbortController();
    this.refreshing = undefined;
    this.token = undefined;
    this.cache.clear();
  }

  private clear(error?: ApiError) {
    this.invalidate();
    this.publish({ status: "unauthenticated", error });
  }

  private accept({ accessToken, user }: Session, signInMethod?: SignInMethod) {
    this.token = accessToken;
    this.publish({ status: "authenticated", user, ...(signInMethod && { signInMethod }) });
  }

  private signIn(method: SignInMethod, operation: () => Promise<Session>) {
    const { signal } = this.lifetime;
    return withCookieLock(async () => {
      signal.throwIfAborted();
      const session = await operation();
      signal.throwIfAborted();
      this.invalidate();
      this.accept(session, method);
      this.channel?.postMessage("changed");
    });
  }

  login = (input: LoginInput, signal?: AbortSignal) =>
    this.signIn("password", () => authPost("/auth/login", input, signal));

  googleLogin = (credential: string, signal?: AbortSignal) =>
    this.signIn("google", () => authPost("/auth/google", { credential }, signal));

  logout = async () => {
    this.clear();
    this.channel?.postMessage("changed");
    const { signal } = this.lifetime;
    try {
      await withCookieLock(() => authPost("/auth/logout", {}));
    } catch {
      if (!signal.aborted) this.publish({ status: "unauthenticated", logoutFailed: true });
    }
  };

  private refresh(): Promise<string> {
    if (this.refreshing) return this.refreshing;
    const { signal } = this.lifetime;
    const previous = this.state.status === "authenticated" ? this.state : undefined;
    const pending = withCookieLock(async () => {
      signal.throwIfAborted();
      const { accessToken } = await authPost("/auth/refresh", {}, signal);
      signal.throwIfAborted();
      // A different tab may have switched accounts since our last request.
      const user = await apiRequest<User>("/auth/me", { token: accessToken, signal });
      signal.throwIfAborted();
      if (previous && user.id !== previous.user.id) this.invalidate();
      // A cookie-restored session supplies a profile but no sign-in method.
      this.accept({ accessToken, user }, previous?.user.id === user.id ? previous?.signInMethod : undefined);
      return accessToken;
    }).catch(error => {
      if (!signal.aborted) {
        this.clear(error instanceof ApiError && error.status !== 401 ? error : undefined);
      }
      throw error;
    }).finally(() => {
      if (this.refreshing === pending) this.refreshing = undefined;
    });
    this.refreshing = pending;
    return pending;
  }

  request = async <T>(path: `/${string}`, options: RequestOptions = {}): Promise<T> => {
    const original = this.token;
    if (!original) throw new ApiError(401);
    const sessionSignal = this.lifetime.signal;
    const signal = options.signal ? AbortSignal.any([sessionSignal, options.signal]) : sessionSignal;
    const send = async (token: string) => {
      signal.throwIfAborted();
      const result = await apiRequest<T>(path, { ...options, token, signal });
      signal.throwIfAborted();
      return result;
    };

    try {
      return await send(original);
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof ApiError) || error.status !== 401) throw error;
    }

    // A slower 401 may arrive after another request finished rotating the token.
    const token = this.token === original ? await this.refresh() : this.token!;
    try {
      return await send(token);
    } catch (error) {
      if (!signal.aborted && this.token === token && error instanceof ApiError && error.status === 401) {
        this.clear();
      }
      throw error;
    }
  };
}
