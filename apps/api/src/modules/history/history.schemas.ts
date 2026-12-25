import { z } from "zod";

const millisecondsPerDay = 24 * 60 * 60 * 1_000;
const pageSize = z.int().min(1).max(100);
export const decimalQueryValue = z.string().regex(/^[0-9]{1,3}$/).transform(Number);
export const historyUuid = z.uuid().transform((value) => value.toLowerCase());
export const utcHistoryTimestamp = z.iso.datetime({ precision: 6 }).refine(
  (value) => !value.startsWith("0000-"), { abort: true },
);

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
  .pipe(utcHistoryTimestamp);

export const historyWindowFields = { from: utcHistoryTimestamp, to: utcHistoryTimestamp, limit: pageSize };

export const historyQueryFields = {
  from: queryTimestamp.optional(),
  to: queryTimestamp.optional(),
  limit: decimalQueryValue.pipe(pageSize).optional(),
  cursor: z.string().max(2_048).regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/).optional(),
};

export type HistoryWindow = z.infer<z.ZodObject<typeof historyWindowFields>>;

function microseconds(value: string): bigint {
  return BigInt(Date.parse(value)) * 1_000n + BigInt(value.slice(-4, -1));
}

export function validateHistoryWindow({ from, to }: HistoryWindow, context: z.RefinementCtx): void {
  if (from >= to) {
    context.addIssue({ code: "custom", path: ["from"], message: "The start must precede the end." });
  } else if (microseconds(to) - microseconds(from) > 30n * BigInt(millisecondsPerDay) * 1_000n) {
    context.addIssue({ code: "custom", path: ["from"], message: "The maximum range is 30 days." });
  }
}

export function resolveHistoryWindow(requested: Partial<HistoryWindow>): HistoryWindow {
  const to = requested.to ?? formatUtcTimestamp(new Date());
  const from = requested.from ?? formatUtcTimestamp(new Date(Date.parse(to) - millisecondsPerDay), to.slice(-4, -1));
  return { to, from, limit: requested.limit ?? 20 };
}
