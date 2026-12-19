import type { Pool } from "pg";
import type { CreateUserInput, User, UserCredentials } from "../types/auth.types.js";

const userColumns = "id, name, email, avatar_url, created_at, updated_at";

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export async function createUser(
  db: Pick<Pool, "query">,
  input: CreateUserInput,
): Promise<User> {
  const { rows } = await db.query<User>(
    `INSERT INTO users (name, email, password_hash, avatar_url)
     VALUES ($1, $2, $3, $4)
     RETURNING ${userColumns}`,
    [
      input.name,
      normalizeEmail(input.email),
      input.password_hash ?? null,
      input.avatar_url ?? null,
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
