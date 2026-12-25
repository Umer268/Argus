import { findNotificationByIdForUser, listNotificationsByUser } from "@argus/database";
import { createHistoryPagination } from "../history/history-pagination.js";
import { NotificationNotFoundError } from "./notification.errors.js";
import {
  notificationHistoryCursorSchema, notificationHistoryFiltersSchema, type ListNotificationsQuery,
} from "./notification.schemas.js";

const pagination = createHistoryPagination(
  "notification-history", notificationHistoryFiltersSchema, notificationHistoryCursorSchema,
);

export async function getNotifications(
  db: Parameters<typeof listNotificationsByUser>[0],
  userId: string,
  query: ListNotificationsQuery,
) {
  const { filters, before } = pagination.resolve(userId, query);
  const rows = await listNotificationsByUser(db, userId, { ...filters, before, limit: filters.limit + 1 });
  return pagination.page(userId, rows, filters, ({ created_at, id }) => ({ created_at, id }));
}

export async function getNotification(
  db: Parameters<typeof findNotificationByIdForUser>[0],
  userId: string,
  notificationId: string,
) {
  const notification = await findNotificationByIdForUser(db, userId, notificationId);
  if (notification === null) throw new NotificationNotFoundError();
  return notification;
}
