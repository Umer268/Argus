import { MonitorLimitExceededError, RawCheckHistoryUnavailableError } from "@argus/database";
import type { createLogger } from "@argus/logger";
import type { ErrorRequestHandler } from "express";
import { AccountAlreadyExistsError, InvalidCredentialsError } from "../modules/auth/auth.errors.js";
import { InvalidHistoryQueryError } from "../modules/history/history.errors.js";
import { MonitorNotFoundError } from "../modules/monitor/monitor.errors.js";
import { NotificationNotFoundError } from "../modules/notification/notification.errors.js";

export function createErrorMiddleware(
  logger: Pick<ReturnType<typeof createLogger>, "error">,
): ErrorRequestHandler {
  return (error: unknown, _request, response, _next) => {
    if (response.headersSent) {
      logger.error("Request failed after response headers were sent.", {
        requestId: response.get("X-Request-ID"), errorCategory: "response_started",
      });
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

    if (error instanceof InvalidHistoryQueryError) {
      response.status(400).json({ error: "invalid_request_query", details: [{ field: error.field, code: "custom" }] });
      return;
    }

    if (error instanceof RawCheckHistoryUnavailableError) {
      response.status(422).json({ error: "raw_history_unavailable", available_from: error.availableFrom });
      return;
    }

    if (error instanceof MonitorLimitExceededError) {
      response.status(409).json({ error: "monitor_limit_reached", limit: error.limit });
      return;
    }

    if (error instanceof MonitorNotFoundError) {
      response.status(404).json({ error: "monitor_not_found" });
      return;
    }

    if (error instanceof NotificationNotFoundError) {
      response.status(404).json({ error: "notification_not_found" });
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

    logger.error("Unexpected request error.", {
      requestId: response.get("X-Request-ID"), errorCategory: "internal_error",
    });
    response.status(500).json({ error: "internal_server_error" });
  };
}
