-- Up Migration

CREATE TABLE incidents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    monitor_id UUID NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
    config_version INTEGER NOT NULL,
    started_at TIMESTAMPTZ NOT NULL,
    detected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    resolved_at TIMESTAMPTZ,
    failure_reason VARCHAR(100) NOT NULL,
    resolution_reason VARCHAR(30),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT incidents_config_version_positive CHECK (config_version > 0),
    CONSTRAINT incidents_start_not_after_detection CHECK (started_at <= detected_at),
    CONSTRAINT incidents_resolution_not_before_detection CHECK (resolved_at >= detected_at),
    CONSTRAINT incidents_resolution_reason_valid CHECK (
        (resolved_at IS NULL AND resolution_reason IS NULL)
        OR (resolved_at IS NOT NULL AND resolution_reason IS NOT NULL AND resolution_reason IN (
            'RECOVERED', 'CONFIGURATION_CHANGED', 'MONITOR_RESUMED', 'MONITOR_DELETED'
        ))
    )
);

CREATE UNIQUE INDEX incidents_active_monitor_idx ON incidents (monitor_id) WHERE resolved_at IS NULL;
CREATE INDEX incidents_monitor_history_idx ON incidents (monitor_id, detected_at DESC, id DESC);

-- Down Migration

DROP TABLE incidents;
