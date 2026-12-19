import express from "express";
import { createErrorMiddleware } from "./middleware/error.middleware.js";
import { createAuthRoutes } from "./modules/auth/auth.routes.js";
import { healthRoutes } from "./modules/health/health.routes.js";

export function createApp(
  db: Parameters<typeof createAuthRoutes>[0],
  logger: Parameters<typeof createErrorMiddleware>[0],
) {
  const app = express();

  app.use(express.json({ limit: "100kb" }));
  app.use(healthRoutes);
  app.use("/api/v1/auth", createAuthRoutes(db));
  app.use(createErrorMiddleware(logger));

  return app;
}
