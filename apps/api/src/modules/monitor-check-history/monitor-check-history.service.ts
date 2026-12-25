import { createHmac, timingSafeEqual } from "node:crypto";
import { listMonitorCheckHistory } from "@argus/database";
import { env } from "../../config/env.js";
import { MonitorNotFoundError } from "../monitor/monitor.errors.js";
import { InvalidCheckHistoryQueryError } from "./monitor-check-history.errors.js";
import {
  checkHistoryCursorSchema,
  checkHistoryFiltersSchema,
  dayBeforeHistoryEnd,
  defaultHistoryEnd,
  type CheckHistoryCursor,
  type CheckHistoryFilters,
  type CheckHistoryQuery,
} from "./monitor-check-history.schemas.js";

type Database = Parameters<typeof listMonitorCheckHistory>[0];

const cursorKey = Buffer.from(env.JWT_SECRET, "base64url");

function signCursor(payload: string, userId: string): Buffer {
  return createHmac("sha256", cursorKey).update("argus:monitor-check-history:v1\0")
    .update(userId.toLowerCase()).update("\0").update(payload).digest();
}

function encodeCursor(cursor: CheckHistoryCursor, userId: string): string {
  const payload = Buffer.from(JSON.stringify(cursor)).toString("base64url");
  return payload + "." + signCursor(payload, userId).toString("base64url");
}

function decodeCursor(token: string, userId: string): CheckHistoryCursor {
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra !== undefined) throw new InvalidCheckHistoryQueryError("cursor");

  const actual = Buffer.from(signature, "base64url");
  const expected = signCursor(payload, userId);
  if (actual.length !== expected.length || actual.toString("base64url") !== signature ||
      !timingSafeEqual(actual, expected)) {
    throw new InvalidCheckHistoryQueryError("cursor");
  }

  let data: unknown;
  try {
    data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    throw new InvalidCheckHistoryQueryError("cursor");
  }
  const parsed = checkHistoryCursorSchema.safeParse(data);
  if (!parsed.success) throw new InvalidCheckHistoryQueryError("cursor");
  return parsed.data;
}

export async function getCheckHistory(db: Database, userId: string, query: CheckHistoryQuery, monitorId?: string) {
  const { cursor, ...requested } = query;
  if (monitorId !== undefined) requested.monitor_id = monitorId.toLowerCase();

  let filters: CheckHistoryFilters;
  let before: CheckHistoryCursor["before"] | undefined;
  if (cursor !== undefined) {
    const previous = decodeCursor(cursor, userId);
    if (Object.entries(requested).some(([key, value]) => value !== undefined &&
        value !== previous.filters[key as keyof CheckHistoryFilters])) {
      throw new InvalidCheckHistoryQueryError("cursor");
    }
    ({ filters, before } = previous);
  } else {
    const to = requested.to ?? defaultHistoryEnd();
    const parsed = checkHistoryFiltersSchema.safeParse({
      ...requested, to, from: requested.from ?? dayBeforeHistoryEnd(to), limit: requested.limit ?? 20,
    });
    if (!parsed.success) throw new InvalidCheckHistoryQueryError("from");
    filters = parsed.data;
  }

  const rows = await listMonitorCheckHistory(db, userId, { ...filters, before, limit: filters.limit + 1 });
  if (rows === null) throw new MonitorNotFoundError();

  const items = rows.slice(0, filters.limit);
  const last = items.at(-1);
  const next_cursor = rows.length > filters.limit && last
    ? encodeCursor({ filters, before: { scheduled_at: last.scheduled_at, id: last.id } }, userId)
    : null;
  return { items, next_cursor };
}
