# PostgreSQL migrations

Store each migration as a `.sql` file prefixed with a Unix timestamp in milliseconds, such as `1797638400000_create_example.sql`. Put forward SQL under `-- Up Migration` and any reversal SQL under `-- Down Migration`. Let the runner manage the transaction boundaries.

Run `pnpm db:migrate` from the workspace root to apply pending forward migrations. PostgreSQL records applied migrations in `public.schema_migrations`.
