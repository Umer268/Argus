# PostgreSQL migrations

Name each migration with the next sequential three-digit prefix, followed by a description, such as `005_create_monitors.sql`. Put forward SQL under `-- Up Migration` and reversal SQL under `-- Down Migration`. Let the runner manage the transaction boundaries.

Run `pnpm db:migrate` from the workspace root to apply pending forward migrations. PostgreSQL records applied migrations in `public.schema_migrations`.
