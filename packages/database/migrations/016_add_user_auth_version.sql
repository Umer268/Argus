-- Up Migration
ALTER TABLE users
    ADD COLUMN auth_version INTEGER NOT NULL DEFAULT 1 CHECK (auth_version > 0);

-- Down Migration
ALTER TABLE users DROP COLUMN auth_version;
