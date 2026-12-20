-- Up Migration

CREATE TABLE refresh_tokens (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID NOT NULL REFERENCES auth_sessions(id) ON DELETE CASCADE,
    token_hash TEXT UNIQUE NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    consumed_at TIMESTAMPTZ,
    CONSTRAINT refresh_tokens_token_hash_sha256 CHECK (token_hash COLLATE "C" ~ '^[0-9a-f]{64}$')
);

CREATE INDEX refresh_tokens_session_id_idx ON refresh_tokens (session_id);

CREATE UNIQUE INDEX refresh_tokens_one_unconsumed_per_session_idx
    ON refresh_tokens (session_id)
    WHERE consumed_at IS NULL;
