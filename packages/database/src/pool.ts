import { Pool, type Client, type PoolConfig } from "pg";

export type DatabasePoolOptions = Omit<PoolConfig, "connectionString"> & {
  /** Handles an unexpected error from an idle client. */
  onError?: (error: Error, client: Client) => void;
};

/** Create a pool at application startup, reuse it for queries, and call end() on shutdown. */
export function createDatabasePool(
  connectionString: string,
  {
    max = 5,
    idleTimeoutMillis = 30_000,
    connectionTimeoutMillis = 5_000,
    onError = (error) => {
      console.error("Unexpected error on idle PostgreSQL client", error);
    },
    ...options
  }: DatabasePoolOptions = {},
): Pool {
  const pool = new Pool({
    ...options,
    connectionString,
    max,
    idleTimeoutMillis,
    connectionTimeoutMillis,
  });

  pool.on("error", onError);
  return pool;
}
