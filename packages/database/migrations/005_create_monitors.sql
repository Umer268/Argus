-- Up Migration

CREATE TABLE monitors (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name VARCHAR(100) NOT NULL,
    url TEXT NOT NULL,
    method VARCHAR(10) NOT NULL DEFAULT 'GET',
    interval_seconds INTEGER NOT NULL DEFAULT 60,
    timeout_ms INTEGER NOT NULL DEFAULT 5000,
    expected_status SMALLINT NOT NULL DEFAULT 200,
    failure_threshold SMALLINT NOT NULL DEFAULT 3,
    recovery_threshold SMALLINT NOT NULL DEFAULT 2,
    is_active BOOLEAN NOT NULL DEFAULT true,
    next_check_at TIMESTAMPTZ NOT NULL,
    config_version INTEGER NOT NULL DEFAULT 1,
    deleted_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT monitors_method_valid CHECK (method IN ('GET', 'HEAD')),
    CONSTRAINT monitors_interval_seconds_valid CHECK (interval_seconds BETWEEN 30 AND 86400),
    CONSTRAINT monitors_timeout_ms_valid CHECK (timeout_ms BETWEEN 100 AND 15000),
    CONSTRAINT monitors_expected_status_valid CHECK (expected_status BETWEEN 100 AND 599),
    CONSTRAINT monitors_failure_threshold_valid CHECK (failure_threshold BETWEEN 1 AND 20),
    CONSTRAINT monitors_recovery_threshold_valid CHECK (recovery_threshold BETWEEN 1 AND 20),
    CONSTRAINT monitors_config_version_positive CHECK (config_version > 0),
    CONSTRAINT monitors_deleted_inactive CHECK (deleted_at IS NULL OR NOT is_active)
);

CREATE INDEX monitors_user_id_created_at_idx ON monitors (user_id, created_at);

CREATE INDEX monitors_next_check_at_id_idx ON monitors (next_check_at, id)
    WHERE is_active AND deleted_at IS NULL;

-- Down Migration

DROP TABLE monitors;
