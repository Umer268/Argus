-- Up Migration

CREATE TABLE auth_identities (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider VARCHAR(30) NOT NULL,
    provider_user_id TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT auth_identities_provider_subject_key UNIQUE (provider, provider_user_id),
    CONSTRAINT auth_identities_user_provider_key UNIQUE (user_id, provider),
    CONSTRAINT auth_identities_provider_not_blank CHECK (provider ~ '[^[:space:]]'),
    CONSTRAINT auth_identities_provider_user_id_not_blank CHECK (provider_user_id ~ '[^[:space:]]')
);

COMMENT ON COLUMN auth_identities.provider_user_id IS
    'Provider-assigned user identifier. For Google, store the OpenID Connect sub claim.';
