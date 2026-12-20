import { parseCookie } from "cookie";
import type { CookieOptions, Request, Response } from "express";
import { env } from "../../config/env.js";

const refreshCookieName = "argus_refresh_token";
const refreshCookieOptions: CookieOptions = {
  httpOnly: true,
  secure: env.NODE_ENV === "production",
  sameSite: "lax",
  path: "/api/v1/auth",
};

export function setRefreshTokenCookie(response: Response, token: string, expiresAt: Date): void {
  response.cookie(refreshCookieName, token, {
    ...refreshCookieOptions,
    maxAge: Math.max(0, expiresAt.getTime() - Date.now()),
  });
}

export function readRefreshTokenCookie(request: Request): string | undefined {
  const token = parseCookie(request.get("Cookie") ?? "")[refreshCookieName];
  return token && /^[A-Za-z0-9_-]{43}$/.test(token) ? token : undefined;
}

export function clearRefreshTokenCookie(response: Response): void {
  response.clearCookie(refreshCookieName, refreshCookieOptions);
}
