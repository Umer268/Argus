import type { Pool, PoolClient } from "pg";
import type { AuthSession } from "../types/session.types.js";

const sessionColumns = "id, user_id, created_at, expires_at, revoked_at";

export async function createSession(
  db: Pick<Pool, "query">,
  userId: string,
  expiresAt: Date,
): Promise<AuthSession> {
  const { rows } = await db.query<AuthSession>(
    `INSERT INTO auth_sessions (user_id, expires_at)
     VALUES ($1, $2)
     RETURNING ${sessionColumns}`,
    [userId, expiresAt],
  );
  return rows[0];
}

export async function findSessionById(
  db: Pick<Pool, "query">,
  sessionId: string,
): Promise<AuthSession | null> {
  const { rows } = await db.query<AuthSession>(
    `SELECT ${sessionColumns} FROM auth_sessions WHERE id = $1`,
    [sessionId],
  );
  return rows[0] ?? null;
}

/** Call inside a transaction to hold the row lock until the transaction ends. */
export async function lockSessionById(
  client: PoolClient,
  sessionId: string,
): Promise<AuthSession | null> {
  const { rows } = await client.query<AuthSession>(
    `SELECT ${sessionColumns} FROM auth_sessions WHERE id = $1 FOR UPDATE`,
    [sessionId],
  );
  return rows[0] ?? null;
}

export async function revokeSession(db: Pick<Pool, "query">, sessionId: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `UPDATE auth_sessions SET revoked_at = NOW()
     WHERE id = $1 AND revoked_at IS NULL`,
    [sessionId],
  );
  return rowCount === 1;
}

/** The caller holds the user's row lock. */
export async function revokeUserSessions(client: PoolClient, userId: string): Promise<void> {
  await client.query(
    "UPDATE auth_sessions SET revoked_at = statement_timestamp() WHERE user_id = $1 AND revoked_at IS NULL",
    [userId],
  );
}
