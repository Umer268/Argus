import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { runner } from "node-pg-migrate";

async function migrate(): Promise<void> {
  if (
    process.env.DATABASE_URL === undefined &&
    (process.env.NODE_ENV === undefined || process.env.NODE_ENV === "development")
  ) {
    const { error } = dotenv.config({
      path: fileURLToPath(new URL("../../../.env", import.meta.url)),
      override: false,
      quiet: true,
    });

    if (error && (!("code" in error) || error.code !== "ENOENT")) {
      console.error("Could not read the root .env file to load DATABASE_URL.");
      process.exitCode = 1;
      return;
    }
  }

  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    console.error("DATABASE_URL is required. Set it in the environment or in the root .env for local development.");
    process.exitCode = 1;
    return;
  }

  try {
    const applied = await runner({
      databaseUrl,
      dir: fileURLToPath(new URL("../migrations/", import.meta.url)),
      // Discover visible .sql files only.
      ignorePattern: "(?![^.].*\\.sql$).*",
      migrationsTable: "schema_migrations",
      direction: "up",
      singleTransaction: true,
      checkOrder: true,
      noLock: false,
      // Library diagnostics can include connection errors or raw SQL.
      log: () => {},
    });

    const count = applied.length;
    console.log(count === 0 ? "No pending database migrations." : `Applied ${count} database migration(s).`);
  } catch {
    console.error("Database migration failed. Check the database connection, migration lock, and pending SQL files.");
    process.exitCode = 1;
  }
}

await migrate();
