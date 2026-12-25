import type { Request, RequestHandler } from "express";
import { sendUnauthorized } from "../../middleware/auth.middleware.js";
import type { ListNotificationsQuery, NotificationIdParams } from "./notification.schemas.js";
import { getNotification, getNotifications } from "./notification.service.js";

export function createNotificationController(db: Parameters<typeof getNotifications>[0]) {
  const list: RequestHandler<Request["params"], unknown, unknown, Request["query"], { query: ListNotificationsQuery }> =
    async (request, response) => {
      if (!request.auth) {
        sendUnauthorized(response);
        return;
      }
      response.status(200).json(await getNotifications(db, request.auth.userId, response.locals.query));
    };

  const detail: RequestHandler<Request["params"], unknown, unknown, Request["query"], { params: NotificationIdParams }> =
    async (request, response) => {
      if (!request.auth) {
        sendUnauthorized(response);
        return;
      }
      response.status(200).json(await getNotification(db, request.auth.userId, response.locals.params.notificationId));
    };

  return { list, detail };
}
