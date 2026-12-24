-- Up Migration

CREATE TABLE notifications (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    incident_id UUID NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
    event_type VARCHAR(20) NOT NULL,
    channel VARCHAR(20) NOT NULL DEFAULT 'EMAIL',
    recipient VARCHAR(255) NOT NULL,
    template_data JSONB NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
    attempts INTEGER NOT NULL DEFAULT 0,
    claim_token UUID,
    claim_expires_at TIMESTAMPTZ,
    first_attempt_at TIMESTAMPTZ,
    provider_message_id TEXT,
    last_error VARCHAR(500),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    sent_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    CONSTRAINT notifications_identity UNIQUE (incident_id, event_type, channel),
    CONSTRAINT notifications_event_type_valid CHECK (event_type IN ('OPENED', 'RESOLVED')),
    CONSTRAINT notifications_channel_valid CHECK (channel = 'EMAIL'),
    CONSTRAINT notifications_status_valid CHECK (status IN ('PENDING', 'SENT', 'FAILED', 'SUPPRESSED', 'UNKNOWN')),
    CONSTRAINT notifications_attempts_nonnegative CHECK (attempts >= 0),
    CONSTRAINT notifications_template_object CHECK (jsonb_typeof(template_data) = 'object'),
    CONSTRAINT notifications_claim_pair CHECK ((claim_token IS NULL) = (claim_expires_at IS NULL)),
    CONSTRAINT notifications_terminal_claim CHECK (status = 'PENDING' OR claim_token IS NULL),
    CONSTRAINT notifications_sent_metadata CHECK (status <> 'SENT' OR (sent_at IS NOT NULL AND provider_message_id IS NOT NULL)),
    CONSTRAINT notifications_completion_valid CHECK ((status = 'PENDING') = (completed_at IS NULL))
);

-- Down Migration

DROP TABLE notifications;
