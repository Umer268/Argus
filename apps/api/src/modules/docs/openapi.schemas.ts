import { z } from "zod";
import {
  emptyAuthBodySchema, googleLoginSchema, loginSchema, requestSignupOtpSchema, resetPasswordSchema, signupSchema,
} from "../auth/auth.schemas.js";
import { dashboardOverviewQuerySchema } from "../dashboard/dashboard.schemas.js";
import { historyQueryFields, historyUuid } from "../history/history.schemas.js";
import { monitorAnalyticsQuerySchema } from "../monitor-analytics/monitor-analytics.schemas.js";
import { listChecksQuerySchema } from "../monitor-check-history/monitor-check-history.schemas.js";
import { createMonitorSchema, listMonitorsQuerySchema, monitorIdParamsSchema, updateMonitorSchema } from "../monitor/monitor.schemas.js";
import { listNotificationsQuerySchema, notificationIdParamsSchema } from "../notification/notification.schemas.js";

function exportSchema(schema: z.ZodType, io: "input" | "output" = "input") {
  const { $schema: _dialect, ...definition } = z.toJSONSchema(schema, { io, target: "draft-2020-12" });
  return definition;
}

export function openApiZodSchemas() {
  return {
    EmailRequest: exportSchema(requestSignupOtpSchema),
    SignupRequest: exportSchema(signupSchema),
    LoginRequest: exportSchema(loginSchema),
    ResetPasswordRequest: exportSchema(resetPasswordSchema),
    GoogleCredentialRequest: exportSchema(googleLoginSchema),
    EmptyRequest: exportSchema(emptyAuthBodySchema),
    CreateMonitorRequest: exportSchema(createMonitorSchema),
    UpdateMonitorRequest: { ...exportSchema(updateMonitorSchema), minProperties: 1 },
    MonitorId: exportSchema(monitorIdParamsSchema.shape.monitorId),
    NotificationId: exportSchema(notificationIdParamsSchema.shape.notificationId),
    HistoryFilterId: exportSchema(historyUuid),
    MonitorListLimit: exportSchema(listMonitorsQuerySchema.shape.limit, "output"),
    MonitorListOffset: exportSchema(listMonitorsQuerySchema.shape.offset, "output"),
    HistoryLimit: exportSchema(historyQueryFields.limit, "output"),
    HistoryTimestamp: exportSchema(historyQueryFields.from),
    HistoryCursor: exportSchema(historyQueryFields.cursor),
    CheckSuccessFilter: exportSchema(listChecksQuerySchema.shape.is_success),
    HttpStatusFilter: exportSchema(listChecksQuerySchema.shape.status_code, "output"),
    CheckErrorType: exportSchema(listChecksQuerySchema.shape.error_type),
    NotificationStatus: exportSchema(listNotificationsQuerySchema.shape.status),
    NotificationEvent: exportSchema(listNotificationsQuerySchema.shape.event_type),
    NotificationChannel: exportSchema(listNotificationsQuerySchema.shape.channel),
    AnalyticsRange: exportSchema(monitorAnalyticsQuerySchema.shape.range),
    AnalyticsBucket: exportSchema(monitorAnalyticsQuerySchema.shape.bucket),
    DashboardRange: exportSchema(dashboardOverviewQuerySchema.shape.range),
  };
}
