import { json, Router, type Request } from "express";
import { env } from "../../config/env.js";
import { z } from "zod";
import { createRequireAuth } from "../../middleware/auth.middleware.js";
import { validateBody, validateParams, validateQuery } from "../../middleware/validate.middleware.js";
import { createMonitorAnalyticsController, type MonitorAnalyticsLocals } from "../monitor-analytics/monitor-analytics.controller.js";
import { monitorAnalyticsQuerySchema } from "../monitor-analytics/monitor-analytics.schemas.js";
import { createMonitorController } from "./monitor.controller.js";
import {
  createMonitorSchema,
  listMonitorsQuerySchema,
  monitorIdParamsSchema,
  updateMonitorSchema,
} from "./monitor.schemas.js";

const parseJson = json({ limit: "100kb" });
const validateMonitorId = validateParams(monitorIdParamsSchema);
const validateEmptyBody = validateBody(z.strictObject({}).default({}));

export function createMonitorRoutes(db: Parameters<typeof createMonitorController>[0]) {
  const router = Router();
  const requireAuth = createRequireAuth(db);
  const controller = createMonitorController(db, env.MONITORS_PER_USER_LIMIT);

  router.use(requireAuth);
  router.post("/", parseJson, validateBody(createMonitorSchema), controller.createMonitor);
  router.get("/", validateQuery(listMonitorsQuerySchema), controller.getMonitors);
  router.get("/:monitorId", validateMonitorId, controller.getMonitor);
  router.get<Request["params"], unknown, unknown, Request["query"], MonitorAnalyticsLocals>(
    "/:monitorId/analytics", validateMonitorId, validateQuery(monitorAnalyticsQuerySchema),
    createMonitorAnalyticsController(db),
  );
  router.patch("/:monitorId", validateMonitorId, parseJson, validateBody(updateMonitorSchema), controller.updateMonitor);
  router.post("/:monitorId/pause", validateMonitorId, parseJson, validateEmptyBody, controller.pauseMonitor);
  router.post("/:monitorId/resume", validateMonitorId, parseJson, validateEmptyBody, controller.resumeMonitor);
  router.delete("/:monitorId", validateMonitorId, controller.deleteMonitor);

  return router;
}
