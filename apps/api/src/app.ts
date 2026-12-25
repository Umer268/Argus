import express from "express";
import { createErrorMiddleware } from "./middleware/error.middleware.js";
import { createAuthRoutes } from "./modules/auth/auth.routes.js";
import { createDashboardRoutes } from "./modules/dashboard/dashboard.routes.js";
import { healthRoutes } from "./modules/health/health.routes.js";
import { createMonitorCheckHistoryRoutes } from "./modules/monitor-check-history/monitor-check-history.routes.js";
import { createMonitorRoutes } from "./modules/monitor/monitor.routes.js";
import { createNotificationRoutes } from "./modules/notification/notification.routes.js";

export function createApp(
  db: Parameters<typeof createAuthRoutes>[0],
  logger: Parameters<typeof createErrorMiddleware>[0],
  redis: Parameters<typeof createAuthRoutes>[1],
) {
  const app = express();

  app.use(healthRoutes);
  app.use("/api/v1/auth", createAuthRoutes(db, redis));
  app.use("/api/v1/dashboard", createDashboardRoutes(db));
  app.use("/api/v1", createMonitorCheckHistoryRoutes(db));
  app.use("/api/v1/monitors", createMonitorRoutes(db));
  app.use("/api/v1/notifications", createNotificationRoutes(db));
  app.use(createErrorMiddleware(logger));

  return app;
}
