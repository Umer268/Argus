import type { Request, RequestHandler } from "express";
import { sendUnauthorized } from "../../middleware/auth.middleware.js";
import type { MonitorIdParams } from "../monitor/monitor.schemas.js";
import type { CheckHistoryQuery } from "./monitor-check-history.schemas.js";
import { getCheckHistory } from "./monitor-check-history.service.js";

type HistoryLocals = { query: CheckHistoryQuery; params?: MonitorIdParams };

export function createMonitorCheckHistoryController(
  db: Parameters<typeof getCheckHistory>[0],
): RequestHandler<Request["params"], unknown, unknown, Request["query"], HistoryLocals> {
  return async (request, response) => {
    if (!request.auth) {
      sendUnauthorized(response);
      return;
    }

    const { query, params } = response.locals;
    response.status(200).json(await getCheckHistory(db, request.auth.userId, query, params?.monitorId));
  };
}
