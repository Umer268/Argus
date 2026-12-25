import { monitorCheckErrorTypes } from "@argus/database";
import { z } from "zod";

const millisecondsPerDay = 24 * 60 * 60 * 1_000;
const limit = z.int().min(1).max(100);
const statusCode = z.int().min(100).max(599);
const decimalQueryValue = z.string().regex(/^[0-9]{1,3}$/).transform(Number);
const monitorId = z.uuid().transform((value) => value.toLowerCase());
const errorType = z.enum(monitorCheckErrorTypes);
const utcTimestamp = z.iso.datetime({ precision: 6 }).refine((value) => !value.startsWith("0000-"));

function formatUtcTimestamp(date: Date, extraMicroseconds = "000"): string {
  return date.toISOString().slice(0, -1) + extraMicroseconds + "Z";
}

const queryTimestamp = z.iso.datetime({ offset: true })
  .refine((value) => !/\.[0-9]{7}/.test(value))
  .transform((value, context) => {
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) {
      context.addIssue({ code: "custom", message: "Invalid timestamp." });
      return z.NEVER;
    }
    const extra = (/\.(\d+)/.exec(value)?.[1] ?? "").padEnd(6, "0").slice(3);
    return formatUtcTimestamp(date, extra);
  })
  .pipe(utcTimestamp);

function microseconds(value: string): bigint {
  return BigInt(Date.parse(value)) * 1_000n + BigInt(value.slice(-4, -1));
}

const filterFields = {
  monitor_id: monitorId.optional(),
  is_success: z.boolean().optional(),
  status_code: statusCode.optional(),
  error_type: errorType.optional(),
};

export const checkHistoryFiltersSchema = z.strictObject({
  ...filterFields,
  limit,
  from: utcTimestamp,
  to: utcTimestamp,
}).superRefine(({ from, to }, context) => {
  if (from >= to) {
    context.addIssue({ code: "custom", path: ["from"], message: "The start must precede the end." });
  } else if (microseconds(to) - microseconds(from) > 30n * BigInt(millisecondsPerDay) * 1_000n) {
    context.addIssue({ code: "custom", path: ["from"], message: "The maximum range is 30 days." });
  }
});

const queryFields = {
  ...filterFields,
  from: queryTimestamp.optional(),
  to: queryTimestamp.optional(),
  is_success: z.enum(["true", "false"]).transform((value) => value === "true").optional(),
  status_code: decimalQueryValue.pipe(statusCode).optional(),
  limit: decimalQueryValue.pipe(limit).optional(),
  cursor: z.string().max(2_048).regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/).optional(),
};

export const listChecksQuerySchema = z.strictObject(queryFields);
export const listMonitorChecksQuerySchema = listChecksQuerySchema.omit({ monitor_id: true });

const postgresBigint = z.string().regex(/^(?:0|-?[1-9][0-9]{0,18})$/).pipe(z.string().refine((value) => {
  const number = BigInt(value);
  return number >= -9_223_372_036_854_775_808n && number <= 9_223_372_036_854_775_807n;
}));

export const checkHistoryCursorSchema = z.strictObject({
  filters: checkHistoryFiltersSchema,
  before: z.strictObject({ scheduled_at: utcTimestamp, id: postgresBigint }),
}).refine(({ filters, before }) => before.scheduled_at >= filters.from && before.scheduled_at < filters.to);

export function defaultHistoryEnd(): string {
  return formatUtcTimestamp(new Date());
}

export function dayBeforeHistoryEnd(to: string): string {
  return formatUtcTimestamp(new Date(Date.parse(to) - millisecondsPerDay), to.slice(-4, -1));
}

export type CheckHistoryFilters = z.infer<typeof checkHistoryFiltersSchema>;
export type CheckHistoryCursor = z.infer<typeof checkHistoryCursorSchema>;
export type CheckHistoryQuery = z.infer<typeof listChecksQuerySchema>;
