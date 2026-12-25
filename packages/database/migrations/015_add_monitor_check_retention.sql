-- Up Migration

CREATE TABLE monitor_daily_stats (
    monitor_id UUID NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
    bucket_date DATE NOT NULL,
    total_checks BIGINT NOT NULL,
    successful_checks BIGINT NOT NULL,
    failed_checks BIGINT NOT NULL,
    latency_sample_count BIGINT NOT NULL,
    total_response_time_ms BIGINT NOT NULL,
    min_response_time_ms INTEGER,
    max_response_time_ms INTEGER,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (monitor_id, bucket_date),
    CONSTRAINT monitor_daily_stats_finite_day CHECK (isfinite(bucket_date)),
    CONSTRAINT monitor_daily_stats_check_counts CHECK (
        total_checks > 0 AND successful_checks >= 0 AND failed_checks >= 0
        AND total_checks = successful_checks + failed_checks
    ),
    CONSTRAINT monitor_daily_stats_latency_counts CHECK (
        latency_sample_count BETWEEN 0 AND successful_checks AND total_response_time_ms >= 0
    ),
    CONSTRAINT monitor_daily_stats_latency_bounds CHECK (
        (latency_sample_count = 0 AND total_response_time_ms = 0
            AND min_response_time_ms IS NULL AND max_response_time_ms IS NULL)
        OR (latency_sample_count > 0 AND min_response_time_ms IS NOT NULL AND max_response_time_ms IS NOT NULL
            AND min_response_time_ms >= 0 AND max_response_time_ms >= min_response_time_ms
            AND total_response_time_ms::numeric BETWEEN
                latency_sample_count::numeric * min_response_time_ms AND latency_sample_count::numeric * max_response_time_ms)
    )
);

CREATE INDEX monitor_daily_stats_retention_idx ON monitor_daily_stats (bucket_date, monitor_id);
CREATE INDEX monitor_checks_retention_idx ON monitor_checks (scheduled_at, id);

CREATE TABLE monitor_check_retention (
    singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
    archive_before DATE CHECK (isfinite(archive_before))
);

-- A new installation starts with all existing raw checks available.
INSERT INTO monitor_check_retention (singleton) VALUES (TRUE);

-- Down Migration

DROP TABLE monitor_check_retention;
DROP INDEX monitor_checks_retention_idx;
DROP TABLE monitor_daily_stats;
