-- Up Migration

CREATE TABLE outbox_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_type TEXT NOT NULL,
    deduplication_key TEXT NOT NULL,
    payload JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    attempts INTEGER NOT NULL DEFAULT 0,
    claim_token UUID,
    claim_expires_at TIMESTAMPTZ,
    published_at TIMESTAMPTZ,
    failed_at TIMESTAMPTZ,
    last_error VARCHAR(1000),
    CONSTRAINT outbox_events_identity UNIQUE (event_type, deduplication_key),
    CONSTRAINT outbox_events_attempts_nonnegative CHECK (attempts >= 0),
    CONSTRAINT outbox_events_claim_pair CHECK ((claim_token IS NULL) = (claim_expires_at IS NULL)),
    CONSTRAINT outbox_events_terminal_state CHECK (
        (published_at IS NULL OR failed_at IS NULL)
        AND ((published_at IS NULL AND failed_at IS NULL) OR claim_token IS NULL)
    )
);

CREATE INDEX outbox_events_pending_idx ON outbox_events (next_attempt_at, id)
WHERE published_at IS NULL AND failed_at IS NULL;

-- Down Migration

DROP TABLE outbox_events;
