import type { Pool, PoolClient } from "pg";

/** Run a callback in a transaction on one client managed by this helper. */
export async function withTransaction<T>(
  pool: Pool,
  callback: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  let discardClient = false;
  const markClientUnsafe = () => {
    discardClient = true;
  };

  client.on("error", markClientUnsafe);
  try {
    await client.query("BEGIN");
    const result = await callback(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      discardClient = true;
    }
    throw error;
  } finally {
    client.removeListener("error", markClientUnsafe);
    client.release(discardClient);
  }
}
