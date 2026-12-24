export { createDatabasePool, type DatabasePoolOptions } from "./pool.js";
export { withTransaction } from "./transaction.js";
export {
  createUser,
  findUserByEmail,
  findUserById,
  findUserCredentialsByEmail,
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
} from "./repositories/session.repository.js";
export {
  createRefreshToken,
  findRefreshTokenByHash,
  consumeRefreshToken,
} from "./repositories/refresh-token.repository.js";
export {
  createMonitorWithState,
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
  claimNotification,
  markNotificationSent,
  recordNotificationFailure,
  suppressNotification,
  finalizeExhaustedNotifications,
  NOTIFICATION_RETRY_WINDOW_MS,
} from "./repositories/notification.repository.js";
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
} from "./types/notification.types.js";
export { insertMonitorCheck, findMonitorCheckBySlot } from "./repositories/monitor-check.repository.js";
export type {
  MonitorCheck,
  CreateMonitorCheckInput,
  MonitorCheckErrorType,
  InsertMonitorCheckResult,
} from "./types/monitor-check.types.js";
export { findDueMonitorsForUpdate, updateNextCheckAt, type DueMonitor } from "./repositories/scheduler.repository.js";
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
