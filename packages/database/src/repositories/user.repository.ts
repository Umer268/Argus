import type { Pool, PoolClient } from "pg";
import type { CreateUserInput, User, UserCredentials } from "../types/auth.types.js";

const userColumns = "id, name, email, email_verified_at, avatar_url, created_at, updated_at";

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export async function createUser(
  db: Pick<Pool, "query">,
  input: CreateUserInput,
): Promise<User> {
  const { rows } = await db.query<User>(
    `INSERT INTO users (name, email, password_hash, avatar_url, email_verified_at)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING ${userColumns}`,
    [
      input.name,
      normalizeEmail(input.email),
      input.password_hash ?? null,
      input.avatar_url ?? null,
      input.email_verified_at ?? null,
    ],
  );
  return rows[0];
}

export async function findUserById(
  db: Pick<Pool, "query">,
  userId: string,
): Promise<User | null> {
  const { rows } = await db.query<User>(
    `SELECT ${userColumns} FROM users WHERE id = $1`,
    [userId],
  );
  return rows[0] ?? null;
}

/** Serialize email verification, challenge issuance, and changes to this user's email. */
export async function lockUserById(client: PoolClient, userId: string): Promise<User | null> {
  const { rows: [user] } = await client.query<User>(
    `SELECT ${userColumns} FROM users WHERE id = $1 FOR UPDATE`,
    [userId],
  );
  return user ?? null;
}

export async function markUserEmailVerified(
  db: Pick<Pool, "query">,
  userId: string,
  currentEmail: string,
): Promise<Date | null> {
  const { rows: [user] } = await db.query<{ email_verified_at: Date }>(
    `UPDATE users SET updated_at = CASE WHEN email_verified_at IS NULL THEN statement_timestamp() ELSE updated_at END,
       email_verified_at = COALESCE(email_verified_at, statement_timestamp())
     WHERE id = $1 AND email = $2 RETURNING email_verified_at`,
    [userId, currentEmail],
  );
  return user?.email_verified_at ?? null;
}

export async function findUserByEmail(
  db: Pick<Pool, "query">,
  email: string,
): Promise<User | null> {
  const { rows } = await db.query<User>(
    `SELECT ${userColumns} FROM users WHERE email = $1`,
    [normalizeEmail(email)],
  );
  return rows[0] ?? null;
}

export async function findUserCredentialsByEmail(
  db: Pick<Pool, "query">,
  email: string,
): Promise<UserCredentials | null> {
  const { rows } = await db.query<UserCredentials>(
    "SELECT id, email, password_hash FROM users WHERE email = $1",
    [normalizeEmail(email)],
  );
  return rows[0] ?? null;
}
