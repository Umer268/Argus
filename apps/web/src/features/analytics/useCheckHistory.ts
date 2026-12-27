import { useQuery } from "@tanstack/react-query";
import type { AnalyticsRange } from "../../api/analytics";
import { checkHistoryKey, getCheckHistory, type CheckFilters } from "../../api/checkHistory";
import { ApiError, type AuthenticatedRequest } from "../../api/client";
import { useAuth } from "../../auth/AuthProvider";
import { historyStaleMs, liveRefreshMs } from "../../queryPolicy";
import { hourMs, isLiveRange, rangeHours } from "./useAnalytics";

export interface HistoryScope {
  userId: string;
  monitorId?: string;
  range: AnalyticsRange;
  cutoff?: string | null;
  window?: { from: string; to?: string | null };
  poll?: boolean;
  filters: CheckFilters;
}

function microseconds(timestamp: string) {
  const fraction = /\.\d{3}(\d{1,3})(?:Z|[+-]\d{2}:\d{2})$/.exec(timestamp)?.[1];
  return Date.parse(timestamp) * 1_000 + Number(fraction?.padEnd(3, "0") ?? 0);
}

function planWindow({ range, filters, window }: HistoryScope, cutoff?: string | null, now = Date.now()) {
  const to = window?.to ?? filters.to ?? new Date(now).toISOString();
  const end = Date.parse(to);
  const earliest = end - 30 * 24 * hourMs;
  const limited = Boolean(window && microseconds(window.from) < microseconds(to) - 30 * 24 * hourMs * 1_000);
  // Preserve the end timestamp's microseconds when bounding the window to the API's 30-day limit.
  const cappedFrom = limited
    ? new Date(earliest).toISOString().slice(0, -1) + (/\.\d{3}(\d{1,3})Z$/.exec(to)?.[1] ?? "") + "Z"
    : undefined;
  const from = cappedFrom ?? window?.from ?? filters.from ?? new Date(end - rangeHours[range] * hourMs).toISOString();
  const partial = Boolean(cutoff && microseconds(cutoff) > microseconds(from));
  return {
    from: partial && cutoff ? cutoff : from,
    to,
    partial,
    limited,
  };
}

async function firstPage(request: AuthenticatedRequest, scope: HistoryScope, signal: AbortSignal) {
  const now = Date.now();
  async function read(rawFrom?: string | null) {
    const { from, to, partial, limited } = planWindow(scope, rawFrom, now);
    if (microseconds(from) >= microseconds(to)) {
      return { items: [], next_cursor: null, partial, limited, archived: partial, rawFrom };
    }
    const page = await getCheckHistory(request, scope.monitorId, { ...scope.filters, from, to }, null, signal);
    return { ...page, partial, limited, archived: false, rawFrom };
  }
  try {
    return await read(scope.cutoff);
  } catch (error) {
    if (error instanceof ApiError && error.code === "raw_history_unavailable"
      && error.availableFrom && Number.isFinite(Date.parse(error.availableFrom))) {
      return read(error.availableFrom);
    }
    throw error;
  }
}

export function useCheckHistory(scope: HistoryScope, cursor: string | null) {
  const { request } = useAuth();
  const { userId, monitorId, range, cutoff, filters, window, poll = true } = scope;
  const live = cursor === null && !filters.to && !window?.to && isLiveRange(range);
  const page = cursor === null ? { range: window || filters.from ? null : range, cutoff: cutoff ?? null, filters, window } : { cursor };
  return useQuery({
    queryKey: [...checkHistoryKey(userId), monitorId ?? null, page],
    queryFn: async ({ signal }) => cursor === null
      ? firstPage(request, scope, signal)
      : { ...await getCheckHistory(request, monitorId, filters, cursor, signal), partial: false, limited: false, archived: false, rawFrom: undefined },
    staleTime: live ? liveRefreshMs : historyStaleMs,
    refetchInterval: live && poll ? liveRefreshMs : false,
    refetchIntervalInBackground: false,
  });
}
