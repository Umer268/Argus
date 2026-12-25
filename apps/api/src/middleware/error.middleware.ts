import type { createLogger } from "@argus/logger";
import type { ErrorRequestHandler } from "express";
import { AccountAlreadyExistsError, InvalidCredentialsError } from "../modules/auth/auth.errors.js";
import { InvalidCheckHistoryQueryError } from "../modules/monitor-check-history/monitor-check-history.errors.js";
import { MonitorNotFoundError } from "../modules/monitor/monitor.errors.js";

export function createErrorMiddleware(
  logger: Pick<ReturnType<typeof createLogger>, "error">,
): ErrorRequestHandler {
  return (error: unknown, _request, response, _next) => {
    if (response.headersSent) {
      logger.error("Request failed after response headers were sent.");
      response.destroy();
      return;
    }

    if (error instanceof InvalidCredentialsError) {
      response.status(401).json({ error: "invalid_credentials", message: "Invalid email or password." });
      return;
    }

    if (error instanceof AccountAlreadyExistsError) {
      response.status(409).json({ error: "account_already_exists" });
      return;
    }

    if (error instanceof InvalidCheckHistoryQueryError) {
      response.status(400).json({ error: "invalid_request_query", details: [{ field: error.field, code: "custom" }] });
      return;
    }

    if (error instanceof MonitorNotFoundError) {
      response.status(404).json({ error: "monitor_not_found" });
      return;
    }

    if (error instanceof URIError && "status" in error && error.status === 400) {
      response.status(400).json({ error: "invalid_request_params" });
      return;
    }

    if (typeof error === "object" && error !== null && "type" in error) {
      switch (error.type) {
        case "entity.parse.failed":
        case "request.size.invalid":
        case "request.aborted":
          response.status(400).json({ error: "invalid_request_body" });
          return;
        case "entity.too.large":
          response.status(413).json({ error: "request_body_too_large" });
          return;
        case "charset.unsupported":
        case "encoding.unsupported":
          response.status(415).json({ error: "unsupported_request_encoding" });
          return;
      }
    }

    logger.error("Unexpected request error.");
    response.status(500).json({ error: "internal_server_error" });
  };
}
