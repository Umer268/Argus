import type { Request, RequestHandler } from "express";
import { sendUnauthorized } from "../../middleware/auth.middleware.js";
import type { DashboardOverviewQuery } from "./dashboard.schemas.js";
import { getDashboardOverview } from "./dashboard.service.js";

type DashboardLocals = { query: DashboardOverviewQuery };

export function createDashboardController(
  db: Parameters<typeof getDashboardOverview>[0],
): RequestHandler<Request["params"], unknown, unknown, Request["query"], DashboardLocals> {
  return async (request, response) => {
    if (!request.auth) {
      sendUnauthorized(response);
      return;
    }

    response.status(200).json(await getDashboardOverview(db, request.auth.userId, response.locals.query));
  };
}
