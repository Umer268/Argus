import { expect, test } from "vitest";
import { loadRetentionConfig } from "../../../scheduler/src/config/retention.env.js";

test("loads retention defaults and bounded overrides", () => {
  expect(loadRetentionConfig({})).toEqual({ rawDays: 7, aggregateDays: 90, outboxDays: 30, batchSize: 1_000, maxBatches: 100 });
  expect(loadRetentionConfig({
    RETENTION_RAW_CHECK_DAYS: "14", RETENTION_DAILY_STATS_DAYS: "60", RETENTION_BATCH_SIZE: "500",
    RETENTION_MAX_BATCHES: "4", RETENTION_PUBLISHED_OUTBOX_DAYS: "60",
  })).toEqual({ rawDays: 14, aggregateDays: 60, outboxDays: 60, batchSize: 500, maxBatches: 4 });
});

test.each([
  [{ RETENTION_RAW_CHECK_DAYS: "90" }, "RETENTION_DAILY_STATS_DAYS"],
  [{ RETENTION_DAILY_STATS_DAYS: "7" }, "RETENTION_DAILY_STATS_DAYS"],
  [{ RETENTION_RAW_CHECK_DAYS: "0" }, "RETENTION_RAW_CHECK_DAYS"],
  [{ RETENTION_PUBLISHED_OUTBOX_DAYS: "0" }, "RETENTION_PUBLISHED_OUTBOX_DAYS"],
  [{ RETENTION_BATCH_SIZE: "0" }, "RETENTION_BATCH_SIZE"],
  [{ RETENTION_BATCH_SIZE: "10001" }, "RETENTION_BATCH_SIZE"],
  [{ RETENTION_MAX_BATCHES: "-1" }, "RETENTION_MAX_BATCHES"],
] as const)("rejects invalid retention settings %j", (values, field) => {
  expect(() => loadRetentionConfig(values)).toThrow(field);
});
