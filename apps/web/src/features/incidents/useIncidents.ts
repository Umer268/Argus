import { useQuery } from "@tanstack/react-query";
import { useAuth } from "../../auth/AuthProvider";
import { liveRefreshMs } from "../../queryPolicy";
import { dashboardOverviewOptions } from "../analytics/useAnalytics";

export function useIncidents(userId: string, status: "all" | "open" | "closed") {
  const { request } = useAuth();
  const options = dashboardOverviewOptions(request, userId, "24h");
  return useQuery({
    ...options,
    refetchInterval: status === "closed" ? false : options.refetchInterval,
  });
}

export function useIncident(userId: string, id: string) {
  const { request } = useAuth();
  return useQuery({
    ...dashboardOverviewOptions(request, userId, "24h"),
    select: overview => ({
      incident: overview.recent_incidents.find(incident => incident.id === id),
      cutoff: overview.raw_available_from,
    }),
    refetchInterval: query =>
      query.state.data?.recent_incidents.some(incident => incident.id === id && incident.status === "OPEN") ? liveRefreshMs : false,
  });
}
