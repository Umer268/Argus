import { notificationChannels, notificationEventTypes, notificationStatuses } from "@argus/database";
import { z } from "zod";
import {
  historyQueryFields, historyUuid, historyWindowFields, utcHistoryTimestamp, validateHistoryWindow,
} from "../history/history.schemas.js";

const filterFields = {
  monitor_id: historyUuid.optional(),
  incident_id: historyUuid.optional(),
  status: z.enum(notificationStatuses).optional(),
  event_type: z.enum(notificationEventTypes).optional(),
  channel: z.enum(notificationChannels).optional(),
};

export const listNotificationsQuerySchema = z.strictObject({ ...filterFields, ...historyQueryFields });

export const notificationHistoryFiltersSchema = z.strictObject({
  ...filterFields, ...historyWindowFields,
}).superRefine(validateHistoryWindow);

export const notificationHistoryCursorSchema = z.strictObject({
  filters: notificationHistoryFiltersSchema,
  before: z.strictObject({ created_at: utcHistoryTimestamp, id: historyUuid }),
}).refine(({ filters, before }) => before.created_at >= filters.from && before.created_at < filters.to);

export const notificationIdParamsSchema = z.strictObject({ notificationId: historyUuid });

export type ListNotificationsQuery = z.infer<typeof listNotificationsQuerySchema>;
export type NotificationIdParams = z.infer<typeof notificationIdParamsSchema>;
