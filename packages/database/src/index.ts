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
export type {
  AuthIdentity,
  CreateAuthIdentityInput,
  CreateUserInput,
  User,
  UserCredentials,
} from "./types/auth.types.js";
