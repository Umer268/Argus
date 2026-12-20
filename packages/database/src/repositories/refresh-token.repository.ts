import type { Pool } from "pg";
import type { RefreshToken } from "../types/session.types.js";

const refreshTokenColumns = "id, session_id, token_hash, created_at, consumed_at";

export async function createRefreshToken(
  db: Pick<Pool, "query">,
  sessionId: string,
  tokenHash: string,
): Promise<RefreshToken> {
  const { rows } = await db.query<RefreshToken>(
    `INSERT INTO refresh_tokens (session_id, token_hash)
     VALUES ($1, $2)
     RETURNING ${refreshTokenColumns}`,
    [sessionId, tokenHash],
  );
  return rows[0];
}

export async function findRefreshTokenByHash(
  db: Pick<Pool, "query">,
  tokenHash: string,
): Promise<RefreshToken | null> {
  const { rows } = await db.query<RefreshToken>(
    `SELECT ${refreshTokenColumns} FROM refresh_tokens WHERE token_hash = $1`,
    [tokenHash],
  );
  return rows[0] ?? null;
}

export async function consumeRefreshToken(db: Pick<Pool, "query">, tokenId: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `UPDATE refresh_tokens SET consumed_at = NOW()
     WHERE id = $1 AND consumed_at IS NULL`,
    [tokenId],
  );
  return rowCount === 1;
}
