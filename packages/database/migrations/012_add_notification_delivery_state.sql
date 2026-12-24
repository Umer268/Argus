-- Up Migration

ALTER TABLE notifications
    ADD COLUMN prepared_email JSONB,
    ADD COLUMN delivery_uncertain BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN next_attempt_at TIMESTAMPTZ,
    ADD CONSTRAINT notifications_prepared_email_valid CHECK (
        prepared_email IS NULL OR CASE WHEN jsonb_typeof(prepared_email) = 'object' THEN
            prepared_email ?& ARRAY['sender', 'recipient', 'subject', 'html', 'text', 'idempotencyKey']
            AND prepared_email - ARRAY['sender', 'recipient', 'subject', 'html', 'text', 'idempotencyKey'] = '{}'::jsonb
            AND jsonb_typeof(prepared_email->'sender') = 'string'
            AND jsonb_typeof(prepared_email->'recipient') = 'string'
            AND jsonb_typeof(prepared_email->'subject') = 'string'
            AND jsonb_typeof(prepared_email->'html') = 'string'
            AND jsonb_typeof(prepared_email->'text') = 'string'
            AND jsonb_typeof(prepared_email->'idempotencyKey') = 'string'
            AND prepared_email->>'recipient' = recipient
            AND prepared_email->>'idempotencyKey' = 'argus-notification/' || id::text
        ELSE false END
    ),
    ADD CONSTRAINT notifications_retry_requires_pending CHECK (next_attempt_at IS NULL OR status = 'PENDING');

CREATE INDEX notifications_pending_attempted_idx ON notifications (first_attempt_at, id)
WHERE status = 'PENDING' AND (first_attempt_at IS NOT NULL OR attempts > 0);

-- Down Migration

DROP INDEX notifications_pending_attempted_idx;
ALTER TABLE notifications
    DROP COLUMN next_attempt_at,
    DROP COLUMN delivery_uncertain,
    DROP COLUMN prepared_email;
