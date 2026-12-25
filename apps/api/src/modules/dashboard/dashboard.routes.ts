import { Router } from "express";
import { requireAuth } from "../../middleware/auth.middleware.js";
import { validateQuery } from "../../middleware/validate.middleware.js";
import { createDashboardController } from "./dashboard.controller.js";
import { dashboardOverviewQuerySchema } from "./dashboard.schemas.js";

export function createDashboardRoutes(db: Parameters<typeof createDashboardController>[0]) {
  const router = Router();
  router.get("/overview", requireAuth, validateQuery(dashboardOverviewQuerySchema), createDashboardController(db));
  return router;
}
