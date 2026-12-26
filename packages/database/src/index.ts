export { createDatabasePool, type DatabasePoolOptions } from "./pool.js";
export { withClientTransaction, withTransaction } from "./transaction.js";
export {
  ArchivedMonitorCheckError,
  RawCheckHistoryUnavailableError,
  advanceMonitorCheckCutoff,
  archiveMonitorCheckBatch,
  deleteExpiredDailyStatsBatch,
  deletePublishedOutboxBatch,
  isMonitorCheckArchived,
  listMonitorDailyStats,
  previewRetention,
  previewPublishedOutbox,
  readRetentionCutoffs,
  tryAcquireRetentionLock,
} from "./repositories/retention.repository.js";
export type { MonitorDailyStats } from "./types/retention.types.js";
export {
  createUser,
  findUserByEmail,
  findUserById,
  findUserCredentialsByEmail,
  findUserAuthVersion,
  lockUserById,
  lockUserCredentialsById,
  markUserEmailVerified,
  updateUserPassword,
} from "./repositories/user.repository.js";
export {
  createAuthIdentity,
  findIdentityByProvider,
  findIdentityByUserId,
} from "./repositories/auth-identity.repository.js";
export {
  createSession,
  findSessionById,
  lockSessionById,
  revokeSession,
  revokeUserSessions,
} from "./repositories/session.repository.js";
export {
  createRefreshToken,
  findRefreshTokenByHash,
  consumeRefreshToken,
} from "./repositories/refresh-token.repository.js";
export {
  createMonitorWithState,
  MonitorLimitExceededError,
  findMonitorById,
  findMonitorForCheck,
  lockMonitorById,
  lockMonitorForCheck,
  listMonitorsByUser,
  updateMonitorConfig,
  setMonitorActive,
  softDeleteMonitor,
} from "./repositories/monitor.repository.js";
export {
  findMonitorState,
  lockMonitorState,
  lockMonitorStateForCheck,
  resetMonitorState,
  updateMonitorStateForCheck,
} from "./repositories/monitor-state.repository.js";
export { createIncident, findActiveIncident, resolveIncident } from "./repositories/incident.repository.js";
export type { Incident, IncidentResolutionReason, CreateIncidentInput, CreateIncidentResult } from "./types/incident.types.js";
export {
  createNotification,
  findNotificationById,
  findNotificationByIncidentEvent,
  hasVerifiedNotificationRecipient,
  claimNotification,
  markNotificationSent,
  recordNotificationFailure,
  suppressNotification,
  finalizeExhaustedNotifications,
  NOTIFICATION_RETRY_WINDOW_MS,
  listNotificationsByUser,
  findNotificationByIdForUser,
} from "./repositories/notification.repository.js";
export { notificationChannels, notificationEventTypes, notificationStatuses } from "./types/notification.types.js";
export type {
  Notification,
  NotificationStatus,
  NotificationEventType,
  NotificationChannel,
  CreateNotificationInput,
  NotificationTemplateData,
  PreparedNotificationEmail,
  ClaimedNotification,
  NotificationAttemptLimits,
  ClaimNotificationOptions,
  RecordNotificationFailureOptions,
  FinalizeExhaustedNotificationsOptions,
  NotificationHistoryItem,
  NotificationHistoryDetail,
  NotificationHistoryOptions,
} from "./types/notification.types.js";
export {
  insertMonitorCheck,
  findMonitorCheckBySlot,
  listMonitorCheckHistory,
  monitorCheckErrorTypes,
} from "./repositories/monitor-check.repository.js";
export type {
  MonitorCheck,
  CreateMonitorCheckInput,
  MonitorCheckErrorType,
  MonitorCheckHistoryItem,
  MonitorCheckHistoryOptions,
  InsertMonitorCheckResult,
} from "./types/monitor-check.types.js";
export { readDashboardOverview } from "./repositories/dashboard.repository.js";
export type {
  DashboardOverview,
  DashboardMonitorSummary,
  DashboardCheckSummary,
  DashboardIncidentSummary,
  DashboardIncident,
  DashboardAttentionMonitor,
  DashboardTimeBucket,
} from "./types/dashboard.types.js";
export { findMonitorAnalytics } from "./repositories/monitor-analytics.repository.js";
export type {
  MonitorAnalytics,
  MonitorAnalyticsBucket,
  MonitorAnalyticsCounts,
  MonitorAnalyticsSummary,
  MonitorStatusCodeCount,
} from "./types/monitor-analytics.types.js";
export { findDueMonitorsForUpdate, persistScheduledBatch, type DueMonitor } from "./repositories/scheduler.repository.js";
export {
  insertOutboxEvent,
  claimOutboxEvents,
  markOutboxPublished,
  recordOutboxFailure,
  failExhaustedEvents,
} from "./repositories/outbox.repository.js";
export type {
  OutboxPayload,
  OutboxEvent,
  ClaimedOutboxEvent,
  InsertOutboxEventInput,
  ClaimOutboxEventsOptions,
  RecordOutboxFailureOptions,
  FailExhaustedEventsOptions,
} from "./types/outbox.types.js";
export type {
  AuthIdentity,
  CreateAuthIdentityInput,
  CreateUserInput,
  User,
  UserCredentials,
} from "./types/auth.types.js";
export type { AuthSession, RefreshToken } from "./types/session.types.js";
export type {
  Monitor,
  MonitorState,
  MonitorWithState,
  MonitorStatus,
  HttpMethod,
  CreateMonitorInput,
  UpdateMonitorInput,
  MonitorListOptions,
} from "./types/monitor.types.js";
