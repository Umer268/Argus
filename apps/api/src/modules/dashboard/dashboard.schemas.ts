import { z } from "zod";

export const dashboardOverviewQuerySchema = z.strictObject({
  range: z.enum(["24h", "7d", "30d"]).default("24h"),
});

export type DashboardOverviewQuery = z.infer<typeof dashboardOverviewQuerySchema>;
