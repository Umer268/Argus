import { findUserAuthVersion } from "@argus/database";
import type { RequestHandler, Response } from "express";
import { verifyAccessToken } from "../modules/auth/auth.token.js";

export function sendUnauthorized(response: Response): void {
  response
    .set("WWW-Authenticate", "Bearer")
    .status(401)
    .json({ error: "unauthorized" });
}

export function createRequireAuth(db: Parameters<typeof findUserAuthVersion>[0]): RequestHandler {
  return async (request, response, next) => {
    response.set("Cache-Control", "no-store");

    const authorization = request.headersDistinct.authorization;
    const token = authorization?.length === 1
      ? /^Bearer +([A-Za-z0-9._-]+)$/i.exec(authorization[0])?.[1]
      : undefined;

    if (!token) {
      sendUnauthorized(response);
      return;
    }

    const payload = await verifyAccessToken(token).catch(() => null);
    if (!payload || await findUserAuthVersion(db, payload.sub) !== payload.auth_version) {
      sendUnauthorized(response);
      return;
    }

    request.auth = { userId: payload.sub };
    next();
  };
}
