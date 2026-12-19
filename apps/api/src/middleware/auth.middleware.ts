import type { RequestHandler, Response } from "express";
import { verifyAccessToken } from "../modules/auth/auth.token.js";

export function sendUnauthorized(response: Response): void {
  response
    .set("WWW-Authenticate", "Bearer")
    .status(401)
    .json({ error: "unauthorized" });
}

export const requireAuth: RequestHandler = async (request, response, next) => {
  response.set("Cache-Control", "no-store");

  const authorization = request.headersDistinct.authorization;
  const token = authorization?.length === 1
    ? /^Bearer +([A-Za-z0-9._-]+)$/i.exec(authorization[0])?.[1]
    : undefined;

  if (!token) {
    sendUnauthorized(response);
    return;
  }

  try {
    const { sub } = await verifyAccessToken(token);
    request.auth = { userId: sub };
  } catch {
    sendUnauthorized(response);
    return;
  }

  next();
};
