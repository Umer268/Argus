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
  lockMonitorById,
  listMonitorsByUser,
  updateMonitorConfig,
  setMonitorActive,
  softDeleteMonitor,
} from "./repositories/monitor.repository.js";
export { findMonitorState, lockMonitorState, resetMonitorState } from "./repositories/monitor-state.repository.js";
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
