import { createHmac, timingSafeEqual } from "node:crypto";
import type { z } from "zod";
import { env } from "../../config/env.js";
import { InvalidHistoryQueryError } from "./history.errors.js";
import { resolveHistoryWindow, type HistoryWindow } from "./history.schemas.js";

const cursorKey = Buffer.from(env.JWT_SECRET, "base64url");

export function createHistoryPagination<Filters extends HistoryWindow, Position>(
  scope: "monitor-check-history" | "notification-history",
  filtersSchema: z.ZodType<Filters>,
  cursorSchema: z.ZodType<{ filters: Filters; before: Position }>,
) {
  function signCursor(payload: string, userId: string): Buffer {
    return createHmac("sha256", cursorKey).update(`argus:${scope}:v1\0`)
      .update(userId.toLowerCase()).update("\0").update(payload).digest();
  }

  function encodeCursor(filters: Filters, before: Position, userId: string): string {
    const payload = Buffer.from(JSON.stringify({ filters, before })).toString("base64url");
    return payload + "." + signCursor(payload, userId).toString("base64url");
  }

  function decodeCursor(token: string, userId: string) {
    const [payload, signature, extra] = token.split(".");
    if (!payload || !signature || extra !== undefined) throw new InvalidHistoryQueryError("cursor");

    const actual = Buffer.from(signature, "base64url");
    const expected = signCursor(payload, userId);
    if (actual.length !== expected.length || actual.toString("base64url") !== signature ||
        !timingSafeEqual(actual, expected)) {
      throw new InvalidHistoryQueryError("cursor");
    }

    let data: unknown;
    try {
      data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    } catch {
      throw new InvalidHistoryQueryError("cursor");
    }
    const parsed = cursorSchema.safeParse(data);
    if (!parsed.success) throw new InvalidHistoryQueryError("cursor");
    return parsed.data;
  }

  return {
    resolve(userId: string, { cursor, ...requested }: Partial<Filters> & { cursor?: string }) {
      if (cursor !== undefined) {
        const previous = decodeCursor(cursor, userId);
        if (Object.entries(requested).some(([key, value]) => value !== undefined &&
            value !== previous.filters[key as keyof Filters])) {
          throw new InvalidHistoryQueryError("cursor");
        }
        return previous;
      }

      const result = filtersSchema.safeParse({ ...requested, ...resolveHistoryWindow(requested) });
      if (!result.success) throw new InvalidHistoryQueryError("from");
      return { filters: result.data, before: undefined };
    },
    page<Item>(userId: string, rows: Item[], filters: Filters, position: (item: Item) => Position) {
      const items = rows.slice(0, filters.limit);
      const last = items.at(-1);
      const next_cursor = rows.length > filters.limit && last !== undefined
        ? encodeCursor(filters, position(last), userId)
        : null;
      return { items, next_cursor };
    },
  };
}
