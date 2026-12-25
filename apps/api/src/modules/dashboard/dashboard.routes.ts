import { Router } from "express";
import { createRequireAuth } from "../../middleware/auth.middleware.js";
import { validateQuery } from "../../middleware/validate.middleware.js";
import { createDashboardController } from "./dashboard.controller.js";
import { dashboardOverviewQuerySchema } from "./dashboard.schemas.js";

export function createDashboardRoutes(db: Parameters<typeof createDashboardController>[0]) {
  const router = Router();
  const requireAuth = createRequireAuth(db);
  router.get("/overview", requireAuth, validateQuery(dashboardOverviewQuerySchema), createDashboardController(db));
  return router;
}
