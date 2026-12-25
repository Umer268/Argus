import { Router, type Request } from "express";
import { createRequireAuth } from "../../middleware/auth.middleware.js";
import { validateParams, validateQuery } from "../../middleware/validate.middleware.js";
import { monitorIdParamsSchema, type MonitorIdParams } from "../monitor/monitor.schemas.js";
import { createMonitorCheckHistoryController } from "./monitor-check-history.controller.js";
import {
  listChecksQuerySchema, listMonitorChecksQuerySchema, type CheckHistoryQuery,
} from "./monitor-check-history.schemas.js";

export function createMonitorCheckHistoryRoutes(db: Parameters<typeof createMonitorCheckHistoryController>[0]) {
  const router = Router();
  const requireAuth = createRequireAuth(db);
  const controller = createMonitorCheckHistoryController(db);

  router.get("/checks", requireAuth, validateQuery(listChecksQuerySchema), controller);
  router.get<
    Request["params"], unknown, unknown, Request["query"], { params: MonitorIdParams; query: CheckHistoryQuery }
  >(
    "/monitors/:monitorId/checks", requireAuth, validateParams(monitorIdParamsSchema),
    validateQuery(listMonitorChecksQuerySchema), controller,
  );

  return router;
}
