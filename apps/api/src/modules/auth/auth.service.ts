import { randomBytes } from "node:crypto";
import {
  createAuthIdentity,
  createUser,
  findIdentityByProvider,
  findUserByEmail,
  findUserById,
  findUserCredentialsByEmail,
  withTransaction,
  type User,
  type UserCredentials,
} from "@argus/database";
import {
  AccountAlreadyExistsError,
  GoogleAccountConflictError,
  InvalidCredentialsError,
  InvalidSignupOtpError,
} from "./auth.errors.js";
import type { GoogleUserProfile } from "./auth.google.js";
import { hashPassword, verifyPassword } from "./auth.password.js";
import type { LoginInput, SignupInput } from "./auth.schemas.js";
import { createAuthSession } from "./auth.session.service.js";
import { generateAccessToken } from "./auth.token.js";
import type { createEmailVerificationService } from "./email-verification/email-verification.service.js";

const googleProvider = "google";

// Prepare the dummy hash at startup so requests only perform verification.
const dummyPasswordHash = await hashPassword(randomBytes(32).toString("base64url"));

interface AuthenticationResult {
  accessToken: string;
  user: User;
  refreshToken: string;
  expiresAt: Date;
}

async function establishSession(
  db: Parameters<typeof createAuthSession>[0],
  user: User,
  verifiedCredentials?: UserCredentials,
): Promise<AuthenticationResult> {
  const { refreshToken, expiresAt, authVersion } = await createAuthSession(db, user.id, verifiedCredentials);
  const accessToken = await generateAccessToken(user.id, authVersion);
  return { accessToken, user, refreshToken, expiresAt };
}

function isUniqueViolation(error: unknown): error is { code: "23505"; constraint?: unknown } {
  return typeof error === "object" && error !== null && "code" in error && error.code === "23505";
}

export async function signup(
  db: Parameters<typeof createUser>[0],
  input: SignupInput,
  verification: Pick<ReturnType<typeof createEmailVerificationService>, "verifySignupOtp" | "finalizeSignupOtp">,
): Promise<User> {
  const challenge = await verification.verifySignupOtp(input.email, input.challengeId, input.otp);
  if (challenge.status !== "verified") {
    throw new InvalidSignupOtpError(challenge.status);
  }
  const passwordHash = await hashPassword(input.password);

  let user: User;
  try {
    user = await createUser(db, {
      name: input.name.trim(),
      email: challenge.email,
      password_hash: passwordHash,
      email_verified_at: new Date(),
    });
  } catch (error) {
    if (isUniqueViolation(error) && error.constraint === "users_email_key") {
      throw new AccountAlreadyExistsError();
    }
    throw error;
  }

  // A committed signup still succeeds if Redis cleanup fails. The challenge keeps its original TTL.
  await verification.finalizeSignupOtp(challenge).catch(() => {});
  return user;
}

export async function login(
  db: Parameters<typeof createAuthSession>[0],
  input: LoginInput,
): Promise<AuthenticationResult> {
  const credentials = await findUserCredentialsByEmail(db, input.email);
  const passwordHash = credentials?.password_hash ?? null;
  const passwordMatches = await verifyPassword(input.password, passwordHash ?? dummyPasswordHash);
  if (credentials === null || passwordHash === null || !passwordMatches) {
    throw new InvalidCredentialsError();
  }

  const user = await findUserById(db, credentials.id);
  if (user === null) {
    throw new InvalidCredentialsError();
  }

  return establishSession(db, user, credentials);
}

/** Authenticate using the profile returned by verifyGoogleIdToken. */
export async function authenticateWithGoogle(
  db: Parameters<typeof withTransaction>[0],
  profile: GoogleUserProfile,
): Promise<AuthenticationResult> {
  const identity = await findIdentityByProvider(db, googleProvider, profile.providerUserId);
  const user = identity
    ? await getCurrentUser(db, identity.user_id)
    : await registerGoogleUser(db, profile);

  return establishSession(db, user);
}

async function registerGoogleUser(
  db: Parameters<typeof withTransaction>[0],
  profile: GoogleUserProfile,
): Promise<User> {
  const { providerUserId, email, name, avatarUrl } = profile;

  try {
    return await withTransaction(db, async (client) => {
      if (await findUserByEmail(client, email)) {
        throw new GoogleAccountConflictError();
      }

      const user = await createUser(client, {
        name: Array.from(name).slice(0, 100).join(""),
        email,
        password_hash: null,
        avatar_url: avatarUrl,
      });
      await createAuthIdentity(client, {
        user_id: user.id,
        provider: googleProvider,
        provider_user_id: providerUserId,
      });
      return user;
    });
  } catch (error) {
    const uniqueViolation = isUniqueViolation(error);
    if (!uniqueViolation && !(error instanceof GoogleAccountConflictError)) {
      throw error;
    }

    // Another request may have committed a user and identity since the first lookup.
    const identity = await findIdentityByProvider(db, googleProvider, providerUserId);
    if (identity) {
      return getCurrentUser(db, identity.user_id);
    }
    if (uniqueViolation && error.constraint === "users_email_key") {
      throw new GoogleAccountConflictError();
    }
    throw error;
  }
}

export async function getCurrentUser(
  db: Parameters<typeof findUserById>[0],
  userId: string,
): Promise<User> {
  const user = await findUserById(db, userId);
  if (user === null) {
    throw new InvalidCredentialsError();
  }
  return user;
}
