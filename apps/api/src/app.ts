import cors from "cors";
import express from "express";
import helmet from "helmet";
import { env } from "./config/env.js";
import { createErrorMiddleware } from "./middleware/error.middleware.js";
import { createRequestLogger } from "./middleware/request-log.middleware.js";
import { createAuthRoutes } from "./modules/auth/auth.routes.js";
import { createDocsRoutes } from "./modules/docs/docs.routes.js";
import { createDashboardRoutes } from "./modules/dashboard/dashboard.routes.js";
import { createHealthRoutes } from "./modules/health/health.routes.js";
import { createMonitorCheckHistoryRoutes } from "./modules/monitor-check-history/monitor-check-history.routes.js";
import { createMonitorRoutes } from "./modules/monitor/monitor.routes.js";
import { createNotificationRoutes } from "./modules/notification/notification.routes.js";

export function createApp(
  db: Parameters<typeof createAuthRoutes>[0],
  logger: Parameters<typeof createErrorMiddleware>[0] & Parameters<typeof createRequestLogger>[0],
  redis: Parameters<typeof createAuthRoutes>[1] & { readonly isReady: boolean; ping(): Promise<unknown> },
  shuttingDown: () => boolean = () => false,
  scheduleDelivery?: (deliver: () => Promise<void>) => void,
) {
  const app = express();
  const production = env.NODE_ENV === "production";
  app.set("trust proxy", env.TRUST_PROXY_CIDRS.length ? env.TRUST_PROXY_CIDRS : false);
  app.use(helmet({
    strictTransportSecurity: production,
    contentSecurityPolicy: { directives: { upgradeInsecureRequests: production ? [] : null } },
  }));
  app.use(createRequestLogger(logger));
  app.use(createHealthRoutes([
    () => db.query("SELECT 1"),
    async () => {
      if (!redis.isReady) throw new Error("Redis is unavailable");
      await redis.ping();
    },
  ], shuttingDown));
  app.use((_request, response, next) => {
    if (shuttingDown()) {
      response.set("Cache-Control", "no-store").status(503).json({ error: "service_unavailable" });
      return;
    }
    next();
  });
  app.use("/api/v1/auth", createAuthRoutes(db, redis, scheduleDelivery, logger));
  app.use(cors({
    origin: (origin, callback) => callback(null, Boolean(env.FRONTEND_ORIGIN && origin === env.FRONTEND_ORIGIN)),
    methods: ["GET", "POST", "PATCH", "DELETE"],
    allowedHeaders: ["Content-Type", "Authorization"],
    exposedHeaders: ["X-Request-ID", "Retry-After"],
  }));
  if (env.API_DOCS_ENABLED) app.use("/api/v1", createDocsRoutes());
  app.use("/api/v1/dashboard", createDashboardRoutes(db));
  app.use("/api/v1", createMonitorCheckHistoryRoutes(db));
  app.use("/api/v1/monitors", createMonitorRoutes(db));
  app.use("/api/v1/notifications", createNotificationRoutes(db));
  app.use("/api/v1", (_request, response) => response.status(404).json({ error: "not_found" }));
  app.use(createErrorMiddleware(logger));

  return app;
}
