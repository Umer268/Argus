import type { Pool } from "pg";
import type { AuthIdentity, CreateAuthIdentityInput } from "../types/auth.types.js";

const identityColumns = "id, user_id, provider, provider_user_id, created_at";

export async function createAuthIdentity(
  db: Pick<Pool, "query">,
  input: CreateAuthIdentityInput,
): Promise<AuthIdentity> {
  const { rows } = await db.query<AuthIdentity>(
    `INSERT INTO auth_identities (user_id, provider, provider_user_id)
     VALUES ($1, $2, $3)
     RETURNING ${identityColumns}`,
    [input.user_id, input.provider, input.provider_user_id],
  );
  return rows[0];
}

export async function findIdentityByProvider(
  db: Pick<Pool, "query">,
  provider: string,
  providerUserId: string,
): Promise<AuthIdentity | null> {
  const { rows } = await db.query<AuthIdentity>(
    `SELECT ${identityColumns} FROM auth_identities
     WHERE provider = $1 AND provider_user_id = $2`,
    [provider, providerUserId],
  );
  return rows[0] ?? null;
}

export async function findIdentityByUserId(
  db: Pick<Pool, "query">,
  userId: string,
  provider: string,
): Promise<AuthIdentity | null> {
  const { rows } = await db.query<AuthIdentity>(
    `SELECT ${identityColumns} FROM auth_identities
     WHERE user_id = $1 AND provider = $2`,
    [userId, provider],
  );
  return rows[0] ?? null;
}
