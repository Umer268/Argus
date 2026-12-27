import { skipToken, useMutation, useQuery, useQueryClient, type QueryFilters } from "@tanstack/react-query";
import { useRef } from "react";
import { monitorAnalyticsKey } from "../../api/analytics";
import { checkHistoryKey } from "../../api/checkHistory";
import { ApiError, type AuthenticatedRequest } from "../../api/client";
import { dashboardKey } from "../../api/dashboard";
import {
  changeMonitorActivation, createMonitor, deleteMonitor, getMonitor, listMonitors, updateMonitor,
  type Monitor, type MonitorConfig,
} from "../../api/monitors";
import { useAuth } from "../../auth/AuthProvider";
import { analyticsStaleMs, historyStaleMs, liveRefreshMs } from "../../queryPolicy";

export const monitorsPath = "/app/monitors";
export const createMonitorPath = `${monitorsPath}?create=1`;
export const monitorPageSize = 20;

export const monitorKeys = {
  account: (userId: string) => ["monitors", userId] as const,
  page: (userId: string, limit: number, offset: number) => ["monitors", userId, { limit, offset }] as const,
  inventory: (userId: string) => ["monitors", userId, "inventory"] as const,
  detail: (userId: string, id: string) => ["monitors", userId, "detail", id] as const,
};

async function loadInventory(request: AuthenticatedRequest, signal: AbortSignal) {
  const monitors = new Map<string, Monitor>();
  const limit = 100;
  for (let offset = 0; ; ) {
    const { items } = await listMonitors(request, limit, offset, signal);
    for (const monitor of items) monitors.set(monitor.id, monitor);
    if (items.length < limit) return [...monitors.values()];
    offset += items.length;
  }
}

export function useMonitorPage(userId: string, page: number, enabled = true, interval: number | false = liveRefreshMs) {
  const { request } = useAuth();
  // Request one extra row so an exactly full last page has no empty Next page.
  const limit = monitorPageSize + 1;
  const offset = page * monitorPageSize;
  return useQuery({
    queryKey: monitorKeys.page(userId, limit, offset),
    queryFn: ({ signal }) => listMonitors(request, limit, offset, signal),
    enabled,
    refetchInterval: interval,
    refetchIntervalInBackground: false,
  });
}

export function useMonitors(userId: string, page: number, filtering: boolean) {
  const paged = useMonitorPage(userId, page, !filtering);
  const inventory = useMonitorInventory(userId, filtering, true);
  return { paged, inventory };
}

export function useMonitorInventory(userId: string, enabled: boolean, live = false) {
  const { request } = useAuth();
  return useQuery({
    queryKey: monitorKeys.inventory(userId),
    queryFn: ({ signal }) => loadInventory(request, signal),
    enabled,
    staleTime: live ? liveRefreshMs : historyStaleMs,
    refetchInterval: live ? liveRefreshMs : false,
    refetchIntervalInBackground: false,
  });
}

export function useMonitorConfig(userId: string, id?: string, live = false) {
  const { request } = useAuth();
  return useQuery({
    queryKey: monitorKeys.detail(userId, id ?? ""),
    queryFn: id === undefined ? skipToken : ({ signal }) => getMonitor(request, id, signal),
    staleTime: live ? liveRefreshMs : analyticsStaleMs,
    refetchInterval: query => live && query.state.data?.is_active ? liveRefreshMs : false,
    refetchIntervalInBackground: false,
  });
}

export type MonitorCommand =
  | { kind: "create"; values: MonitorConfig }
  | { kind: "edit"; id: string; changes: Partial<MonitorConfig> }
  | { kind: "pause" | "resume" | "delete"; id: string };

export function useMonitorMutation(userId: string) {
  const { request } = useAuth();
  const cache = useQueryClient();
  const submitting = useRef(false);

  async function syncMonitors(monitorId?: string) {
    const lists = {
      queryKey: monitorKeys.account(userId),
      predicate: ({ queryKey }: { queryKey: readonly unknown[] }) => queryKey[2] !== "detail",
    };
    const dashboard = { queryKey: dashboardKey(userId) };
    const scopes: QueryFilters[] = [lists, dashboard];
    if (monitorId) {
      scopes.push({ queryKey: monitorAnalyticsKey(userId, monitorId) }, {
        queryKey: checkHistoryKey(userId),
        predicate: ({ queryKey }) => queryKey[2] === null || queryKey[2] === monitorId,
      });
    }
    await Promise.all(scopes.map(scope => cache.cancelQueries(scope)));
    await Promise.all(scopes.map(scope => cache.invalidateQueries(scope)));
  }

  const mutation = useMutation({
    retry: false,
    mutationFn: (command: MonitorCommand): Promise<Monitor | void> => {
      switch (command.kind) {
        case "create": return createMonitor(request, command.values);
        case "edit": return updateMonitor(request, command.id, command.changes);
        case "pause":
        case "resume": return changeMonitorActivation(request, command.id, command.kind);
        case "delete": return deleteMonitor(request, command.id);
      }
    },
    onSuccess: async (monitor, command) => {
      if (command.kind !== "create") {
        const detail = { queryKey: monitorKeys.detail(userId, command.id), exact: true };
        await cache.cancelQueries(detail);
        if (command.kind === "delete") cache.removeQueries(detail);
        else if (monitor) cache.setQueryData(detail.queryKey, monitor);
      }
      void syncMonitors(command.kind === "create" ? undefined : command.id);
    },
    onError: error => {
      if (error instanceof ApiError && error.status === 404) void syncMonitors();
    },
    onSettled: () => { submitting.current = false; },
  });

  function submit(command: MonitorCommand, onSuccess: (monitor: Monitor | void) => void) {
    if (submitting.current) return;
    submitting.current = true;
    mutation.mutate(command, { onSuccess });
  }

  return { busy: mutation.isPending, error: mutation.error, reset: mutation.reset, submit };
}

export function monitorError(error: Error, fallback: string) {
  if (!(error instanceof ApiError)) return fallback;
  if (error.code === "monitor_limit_reached") {
    return error.limit
      ? `Your account has reached its monitor limit of ${error.limit}.`
      : "Your account has reached its monitor limit.";
  }
  if (error.status === 0) return "Connection lost. Check your connection and your current monitor list before trying again.";
  if (error.status === 400) return "Check the monitor settings and try again.";
  if (error.status === 401) return "Your session expired. Sign in again.";
  if (error.status === 403) return "You don’t have access to this monitor.";
  if (error.status === 404) return "This monitor is no longer available.";
  if (error.status >= 500) return "The monitor service is temporarily unavailable. Try again.";
  return fallback;
}
