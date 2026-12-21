-- Up Migration

CREATE TABLE monitor_states (
    monitor_id UUID PRIMARY KEY REFERENCES monitors(id) ON DELETE CASCADE,
    status VARCHAR(10) NOT NULL DEFAULT 'UNKNOWN',
    consecutive_failures INTEGER NOT NULL DEFAULT 0,
    consecutive_successes INTEGER NOT NULL DEFAULT 0,
    last_response_time_ms INTEGER,
    last_status_code SMALLINT,
    last_processed_at TIMESTAMPTZ,
    last_checked_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT monitor_states_status_valid CHECK (status IN ('UNKNOWN', 'UP', 'SUSPECT', 'DOWN')),
    CONSTRAINT monitor_states_consecutive_failures_nonnegative CHECK (consecutive_failures >= 0),
    CONSTRAINT monitor_states_consecutive_successes_nonnegative CHECK (consecutive_successes >= 0),
    CONSTRAINT monitor_states_last_response_time_ms_nonnegative CHECK (last_response_time_ms >= 0),
    CONSTRAINT monitor_states_last_status_code_valid CHECK (last_status_code BETWEEN 100 AND 599)
);

-- Down Migration

DROP TABLE monitor_states;
