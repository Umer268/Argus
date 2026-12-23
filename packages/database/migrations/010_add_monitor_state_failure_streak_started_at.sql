-- Up Migration

ALTER TABLE monitor_states ADD COLUMN failure_streak_started_at TIMESTAMPTZ;

-- Down Migration

ALTER TABLE monitor_states DROP COLUMN failure_streak_started_at;
