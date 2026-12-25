import { listMonitorCheckHistory } from "@argus/database";
import { createHistoryPagination } from "../history/history-pagination.js";
import { MonitorNotFoundError } from "../monitor/monitor.errors.js";
import {
  checkHistoryCursorSchema, checkHistoryFiltersSchema, type CheckHistoryQuery,
} from "./monitor-check-history.schemas.js";

const pagination = createHistoryPagination("monitor-check-history", checkHistoryFiltersSchema, checkHistoryCursorSchema);

export async function getCheckHistory(
  db: Parameters<typeof listMonitorCheckHistory>[0],
  userId: string,
  query: CheckHistoryQuery,
  monitorId?: string,
) {
  const { filters, before } = pagination.resolve(userId, monitorId === undefined ? query : {
    ...query, monitor_id: monitorId.toLowerCase(),
  });
  const rows = await listMonitorCheckHistory(db, userId, { ...filters, before, limit: filters.limit + 1 });
  if (rows === null) throw new MonitorNotFoundError();
  return pagination.page(userId, rows, filters, ({ scheduled_at, id }) => ({ scheduled_at, id }));
}
