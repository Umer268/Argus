import {
  consumeRefreshToken,
  createRefreshToken,
  createSession,
  findRefreshTokenByHash,
  findSessionById,
  lockSessionById,
  lockUserCredentialsById,
  revokeSession,
  withTransaction,
  type UserCredentials,
} from "@argus/database";
import { env } from "../../config/env.js";
import { InvalidCredentialsError, InvalidRefreshTokenError } from "./auth.errors.js";
import { generateRefreshToken, hashRefreshToken } from "./auth.refresh-token.js";
import { generateAccessToken } from "./auth.token.js";

type DatabasePool = Parameters<typeof withTransaction>[0];

async function issueRefreshToken(
  client: Parameters<typeof lockSessionById>[0],
  sessionId: string,
): Promise<string> {
  const refreshToken = generateRefreshToken();
  await createRefreshToken(client, sessionId, hashRefreshToken(refreshToken));
  return refreshToken;
}

export async function createAuthSession(pool: DatabasePool, userId: string, verifiedCredentials?: UserCredentials) {
  return withTransaction(pool, async (client) => {
    const current = await lockUserCredentialsById(client, userId);
    if (!current || (verifiedCredentials && (
      current.auth_version !== verifiedCredentials.auth_version ||
      current.email !== verifiedCredentials.email ||
      current.password_hash !== verifiedCredentials.password_hash
    ))) {
      throw new InvalidCredentialsError();
    }

    const expiresAt = new Date(Date.now() + env.REFRESH_SESSION_TTL_SECONDS * 1_000);
    const session = await createSession(client, userId, expiresAt);
    const refreshToken = await issueRefreshToken(client, session.id);
    return { refreshToken, expiresAt: session.expires_at, authVersion: current.auth_version };
  });
}

export async function rotateRefreshToken(pool: DatabasePool, refreshToken: string): Promise<{
  accessToken: string;
  refreshToken: string;
  expiresAt: Date;
}> {
  const rotation = await withTransaction(pool, async (client) => {
    const tokenHash = hashRefreshToken(refreshToken);
    const token = await findRefreshTokenByHash(client, tokenHash);
    if (!token) {
      return null;
    }

    const existingSession = await findSessionById(client, token.session_id);
    if (!existingSession) return null;
    const user = await lockUserCredentialsById(client, existingSession.user_id);
    if (!user) return null;

    const session = await lockSessionById(client, existingSession.id);
    if (!session || session.user_id !== user.id) return null;

    // A previous holder of the session lock may have consumed this token.
    const currentToken = await findRefreshTokenByHash(client, tokenHash);
    if (currentToken?.session_id !== session.id || session.revoked_at !== null) {
      return null;
    }
    if (currentToken.consumed_at !== null) {
      await revokeSession(client, session.id);
      // Let the transaction commit before reporting the authentication error.
      return null;
    }

    if (
      session.expires_at.getTime() <= Date.now() ||
      !(await consumeRefreshToken(client, currentToken.id))
    ) {
      return null;
    }

    const replacementToken = await issueRefreshToken(client, session.id);
    return {
      userId: user.id, authVersion: user.auth_version, refreshToken: replacementToken, expiresAt: session.expires_at,
    };
  });

  if (!rotation) {
    throw new InvalidRefreshTokenError();
  }

  const accessToken = await generateAccessToken(rotation.userId, rotation.authVersion);
  return { accessToken, refreshToken: rotation.refreshToken, expiresAt: rotation.expiresAt };
}

export async function revokeAuthSession(pool: DatabasePool, refreshToken: string): Promise<void> {
  await withTransaction(pool, async (client) => {
    const token = await findRefreshTokenByHash(client, hashRefreshToken(refreshToken));
    if (!token) {
      return;
    }

    const session = await lockSessionById(client, token.session_id);
    if (session) {
      await revokeSession(client, session.id);
    }
  });
}
