import { monitorCheckErrorTypes } from "@argus/database";
import { z } from "zod";
import {
  decimalQueryValue, historyQueryFields, historyUuid, historyWindowFields, utcHistoryTimestamp, validateHistoryWindow,
} from "../history/history.schemas.js";

const statusCode = z.int().min(100).max(599);
const filterFields = {
  monitor_id: historyUuid.optional(),
  is_success: z.boolean().optional(),
  status_code: statusCode.optional(),
  error_type: z.enum(monitorCheckErrorTypes).optional(),
};

export const checkHistoryFiltersSchema = z.strictObject({
  ...filterFields, ...historyWindowFields,
}).superRefine(validateHistoryWindow);

export const listChecksQuerySchema = z.strictObject({
  ...filterFields,
  ...historyQueryFields,
  is_success: z.enum(["true", "false"]).transform((value) => value === "true").optional(),
  status_code: decimalQueryValue.pipe(statusCode).optional(),
});
export const listMonitorChecksQuerySchema = listChecksQuerySchema.omit({ monitor_id: true });

const postgresBigint = z.string().regex(/^(?:0|-?[1-9][0-9]{0,18})$/).pipe(z.string().refine((value) => {
  const number = BigInt(value);
  return number >= -9_223_372_036_854_775_808n && number <= 9_223_372_036_854_775_807n;
}));

export const checkHistoryCursorSchema = z.strictObject({
  filters: checkHistoryFiltersSchema,
  before: z.strictObject({ scheduled_at: utcHistoryTimestamp, id: postgresBigint }),
}).refine(({ filters, before }) => before.scheduled_at >= filters.from && before.scheduled_at < filters.to);

export type CheckHistoryQuery = z.infer<typeof listChecksQuerySchema>;
