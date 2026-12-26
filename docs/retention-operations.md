# Monitoring data retention

The scheduler runs aggregation and retention at startup and at 00:00 UTC each day. Maintenance uses its own PostgreSQL connection and holds a database advisory lock. Monitor scheduling continues during maintenance. Keep the scheduler running for daily maintenance, and use the one-shot command for a preview or to catch up a backlog. If the scheduler previously used a separate database role, give that role the existing retention task's database privileges before deploying.

```sh
pnpm retention:run --dry-run
pnpm retention:run
```

The defaults are `RETENTION_RAW_CHECK_DAYS=7` and `RETENTION_DAILY_STATS_DAYS=90`. Set the variables to override the defaults. The aggregate window must be longer than the raw window. An existing explicit setting such as `RETENTION_RAW_CHECK_DAYS=30` takes precedence over the new default.

The raw cutoff is midnight UTC on the date seven days before the run by default. A check scheduled exactly at the cutoff is retained as raw. Each archival batch updates the daily statistics and deletes the corresponding raw checks in one transaction. A restarted run can process the remaining raw rows. Increasing the raw retention period preserves newer data for longer once the new cutoff catches up. Previously archived raw checks cannot be recovered from aggregate rows.

Daily rows with dates older than the 90-day UTC cutoff become eligible for deletion after their raw rows are fully archived. Maintenance honors `RETENTION_BATCH_SIZE` and `RETENTION_MAX_BATCHES`. If the scheduler logs that it reached the batch limit, size the daily budget for arrival volume and use additional one-shot runs to drain the transition backlog. Moving from 30 to seven days can make up to 23 additional UTC days eligible on the first run.

## Analytics time ranges

Monitor analytics and dashboard overview read the raw checks and daily rollups together in one database statement. They sum recorded counts and latency sums, then calculate uptime and mean latency using the combined totals. During partial archival, remaining raw rows for the same UTC date contribute alongside that day's archived statistics.

All response windows use inclusive `from` and exclusive `to`. Raw-only analytics keeps the requested rolling window and bucket size. When a request crosses into archived history, the response uses UTC calendar-day buckets and rounds a partial archived start forward to the next UTC midnight. A window ending within archived history also rounds a partial end back to midnight. This keeps the effective interval inside the requested interval and avoids allocating daily records to partial days or hours. Current-day raw records still use the original exclusive upper bound. The dashboard uses the same effective window for its date-filtered incident counts.

Read `from`, `to`, and `bucket` in the response for the effective window and `raw_available_from` for the UTC archive cutoff. A 30-day request can contain 29 full days and a partial current day. Summary percentiles and the monitor status-code distribution are null when the effective window includes archived time. A monitor bucket entirely within raw coverage can still return exact P95 from its successful latency samples. Archived buckets return null P95, including when an interrupted archival batch leaves some raw rows in that bucket.

The raw check history endpoints still return HTTP 422 with `raw_history_unavailable` and `available_from` when a request spans archived history. Daily statistics provide observed results for analytics and do not reconstruct individual checks or expired history.

## Published outbox retention

Migration `017_index_published_outbox_retention.sql` adds the published-row traversal index. Plan its index build for a maintenance window on large installations and run the normal database migrations before starting the updated retention job.

`RETENTION_PUBLISHED_OUTBOX_DAYS` defaults to 30. Cleanup uses the configured `RETENTION_BATCH_SIZE` and its own bounded allowance of `RETENTION_MAX_BATCHES` within the same maintenance run. At 5,000 monitors checking every minute, check publications alone add about 7.2 million rows a day. Size the budget or schedule additional runs to keep up with that volume. Validate maintenance I/O and allow time for autovacuum to reclaim space for reuse.

Published check events qualify only after the raw-slot archival fence closes their scheduled timestamp. A delayed or replayed check for that closed slot is already rejected by the monitor worker and its transactional insert guard. Published incident events require a matching durable email record in `SENT` or `SUPPRESSED`, with its completion also older than the publication cutoff. Pending events and database-recorded publication failures remain available. Incident events with unresolved delivery outcomes, missing notification evidence, or an unsupported event type stay available for reconciliation.

Monitoring BullMQ jobs retain the existing age and count policies. Completed notification jobs age out after 30 days during normal BullMQ finalization. Failed notification jobs remain for operational reconciliation. PostgreSQL continues to guard notification state and its immutable retry payload if a removed job ID is later enqueued again. [BullMQ finalized job retention](https://docs.bullmq.io/guide/queues/auto-removal-of-jobs)
