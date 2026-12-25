import type { Request, RequestHandler } from "express";
import { sendUnauthorized } from "../../middleware/auth.middleware.js";
import type { MonitorIdParams } from "../monitor/monitor.schemas.js";
import type { MonitorAnalyticsQuery } from "./monitor-analytics.schemas.js";
import { getMonitorAnalytics } from "./monitor-analytics.service.js";

export type MonitorAnalyticsLocals = { params: MonitorIdParams; query: MonitorAnalyticsQuery };

export function createMonitorAnalyticsController(
  db: Parameters<typeof getMonitorAnalytics>[0],
): RequestHandler<Request["params"], unknown, unknown, Request["query"], MonitorAnalyticsLocals> {
  return async (request, response) => {
    if (!request.auth) {
      sendUnauthorized(response);
      return;
    }

    const { params, query } = response.locals;
    response.status(200).json(await getMonitorAnalytics(db, request.auth.userId, params.monitorId, query));
  };
}
