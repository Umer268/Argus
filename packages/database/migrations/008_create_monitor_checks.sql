-- Up Migration

CREATE TABLE monitor_checks (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    monitor_id UUID NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
    outbox_event_id UUID NOT NULL,
    config_version INTEGER NOT NULL,
    worker_id VARCHAR(100) NOT NULL,
    scheduled_at TIMESTAMPTZ NOT NULL,
    started_at TIMESTAMPTZ NOT NULL,
    completed_at TIMESTAMPTZ NOT NULL,
    response_time_ms INTEGER,
    status_code SMALLINT,
    response_size_bytes BIGINT,
    is_success BOOLEAN NOT NULL,
    error_type VARCHAR(50),
    error_message VARCHAR(500),
    CONSTRAINT monitor_checks_slot_unique UNIQUE (monitor_id, scheduled_at),
    CONSTRAINT monitor_checks_config_version_positive CHECK (config_version > 0),
    CONSTRAINT monitor_checks_completed_after_start CHECK (completed_at >= started_at),
    CONSTRAINT monitor_checks_response_time_nonnegative CHECK (response_time_ms >= 0),
    CONSTRAINT monitor_checks_response_size_nonnegative CHECK (response_size_bytes >= 0),
    CONSTRAINT monitor_checks_status_code_valid CHECK (status_code BETWEEN 100 AND 599),
    CONSTRAINT monitor_checks_error_type_valid CHECK (
        error_type IN ('TIMEOUT', 'DNS_ERROR', 'CONNECTION_ERROR', 'TLS_ERROR', 'UNEXPECTED_STATUS',
                       'RESPONSE_TOO_LARGE', 'NETWORK_ERROR')
    ),
    CONSTRAINT monitor_checks_outcome_valid CHECK (
        (is_success AND status_code IS NOT NULL AND error_type IS NULL)
        OR (NOT is_success AND error_type IS NOT NULL)
    )
);

-- Down Migration

DROP TABLE monitor_checks;
