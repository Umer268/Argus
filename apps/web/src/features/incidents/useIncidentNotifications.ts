import { useQuery } from "@tanstack/react-query";
import type { DashboardIncident } from "../../api/dashboard";
import { listIncidentNotifications } from "../../api/notifications";
import { useAuth } from "../../auth/AuthProvider";
import { historyStaleMs, liveRefreshMs } from "../../queryPolicy";

const dayMs = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();

function notificationWindows(incident?: DashboardIncident) {
  if (!incident) {
    const now = Date.now();
    return [{ from: iso(now - 30 * dayMs), to: iso(now) }];
  }
  // Notification creation uses the transaction clock. Include time on either side of each incident event.
  const detected = Date.parse(incident.detected_at);
  const resolved = incident.resolved_at ? Date.parse(incident.resolved_at) : detected;
  if (resolved - detected <= 2 * dayMs) return [{ from: iso(detected - dayMs), to: iso(resolved + dayMs) }];
  return [
    { from: iso(detected - dayMs), to: iso(detected + dayMs) },
    { from: iso(resolved - dayMs), to: iso(resolved + dayMs) },
  ];
}

export function useIncidentNotifications(userId: string, id: string, incident: DashboardIncident | undefined, enabled: boolean) {
  const { request } = useAuth();
  return useQuery({
    queryKey: ["incident-notifications", userId, id, incident?.detected_at ?? null, incident?.resolved_at ?? null],
    queryFn: async ({ signal }) => {
      const pages = await Promise.all(notificationWindows(incident).map(({ from, to }) =>
        listIncidentNotifications(request, id, from, to, signal)));
      return pages.flat().sort((a, b) => b.created_at.localeCompare(a.created_at));
    },
    enabled,
    staleTime: incident?.status === "OPEN" ? liveRefreshMs : historyStaleMs,
    refetchInterval: incident?.status === "OPEN" ? liveRefreshMs : false,
    refetchIntervalInBackground: false,
  });
}
