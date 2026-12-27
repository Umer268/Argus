import { queryOptions, useQuery } from "@tanstack/react-query";
import { getMonitorAnalytics, monitorAnalyticsKey, type AnalyticsRange } from "../../api/analytics";
import type { AuthenticatedRequest } from "../../api/client";
import { dashboardKey, getDashboardOverview, type DashboardRange } from "../../api/dashboard";
import { useAuth } from "../../auth/AuthProvider";
import { analyticsStaleMs, historyStaleMs, liveRefreshMs } from "../../queryPolicy";

export const hourMs = 60 * 60 * 1000;
export const rangeHours: Record<AnalyticsRange, number> = { "1h": 1, "24h": 24, "7d": 168, "30d": 720 };

export const isLiveRange = (range: AnalyticsRange) => range === "1h" || range === "24h";

export function rangeQueryOptions(range: AnalyticsRange, poll = true) {
  const live = isLiveRange(range);
  return {
    staleTime: live ? analyticsStaleMs : historyStaleMs,
    refetchInterval: live && poll ? liveRefreshMs : false as const,
    refetchIntervalInBackground: false,
  };
}

export function dashboardOverviewOptions(request: AuthenticatedRequest, userId: string, range: DashboardRange) {
  return queryOptions({
    queryKey: [...dashboardKey(userId), range],
    queryFn: ({ signal }) => getDashboardOverview(request, range, signal),
    ...rangeQueryOptions(range),
    refetchInterval: query => isLiveRange(range) && query.state.data && query.state.data.monitor_summary.active_monitors > 0
      ? liveRefreshMs : false,
  });
}

export function useMonitorAnalytics(userId: string, monitorId: string, range: AnalyticsRange,
  { enabled = true, poll = true }: { enabled?: boolean; poll?: boolean } = {},
) {
  const { request } = useAuth();
  return useQuery({
    queryKey: [...monitorAnalyticsKey(userId, monitorId), range],
    queryFn: ({ signal }) => getMonitorAnalytics(request, monitorId, range, signal),
    ...rangeQueryOptions(range, poll),
    enabled,
  });
}

export function useGlobalAnalytics(userId: string, range: DashboardRange) {
  const { request } = useAuth();
  return useQuery(dashboardOverviewOptions(request, userId, range));
}
