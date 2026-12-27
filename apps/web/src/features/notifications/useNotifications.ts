import { useQuery } from "@tanstack/react-query";
import { getNotificationDetails, getNotificationPage, isNotificationUuid, type NotificationFilters } from "../../api/notifications";
import { useAuth } from "../../auth/AuthProvider";
import { historyStaleMs } from "../../queryPolicy";

export const maxNotificationWindowMs = 30 * 24 * 60 * 60 * 1000;
const notificationRefreshMs = 60_000;

export function useNotifications(userId: string, filters: NotificationFilters, cursor: string | null) {
  const { request } = useAuth();
  return useQuery({
    queryKey: ["notifications", userId, "list", filters, cursor],
    queryFn: ({ signal }) => {
      const end = cursor === null && filters.from && !filters.to
        ? new Date(Math.min(Date.now(), Date.parse(filters.from) + maxNotificationWindowMs)).toISOString()
        : filters.to;
      return getNotificationPage(request, { ...filters, to: end }, cursor, signal);
    },
    staleTime: notificationRefreshMs,
    refetchInterval: notificationRefreshMs,
    refetchIntervalInBackground: false,
  });
}

export function useNotification(userId: string, id: string) {
  const { request } = useAuth();
  return useQuery({
    queryKey: ["notifications", userId, "detail", id],
    queryFn: ({ signal }) => getNotificationDetails(request, id, signal),
    enabled: isNotificationUuid(id),
    staleTime: query => query.state.data?.status === "PENDING" ? notificationRefreshMs : historyStaleMs,
    refetchInterval: query => query.state.data?.status === "PENDING" ? notificationRefreshMs : false,
    refetchIntervalInBackground: false,
  });
}
