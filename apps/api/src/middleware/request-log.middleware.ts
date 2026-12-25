import { randomUUID } from "node:crypto";
import type { createLogger } from "@argus/logger";
import type { RequestHandler } from "express";

export function createRequestLogger(logger: Pick<ReturnType<typeof createLogger>, "info">): RequestHandler {
  return (request, response, next) => {
    const requestId = randomUUID();
    const started = performance.now();
    response.set("X-Request-ID", requestId);
    response.once("finish", () => {
      logger.info("HTTP request completed", {
        requestId, method: request.method, statusCode: response.statusCode,
        durationMs: Math.round(performance.now() - started),
      });
    });
    next();
  };
}
