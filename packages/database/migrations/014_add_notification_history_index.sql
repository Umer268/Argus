-- Up Migration

CREATE INDEX notifications_history_idx ON notifications (created_at DESC, id DESC);

-- Down Migration

DROP INDEX notifications_history_idx;
