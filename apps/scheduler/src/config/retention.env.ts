import { z } from "zod";

const positiveInteger = (maximum: number) =>
  z.string().regex(/^\d+$/).transform(Number).pipe(z.int().min(1).max(maximum));

const retentionEnvSchema = z.object({
  RETENTION_RAW_CHECK_DAYS: positiveInteger(36_500).default(7),
  RETENTION_DAILY_STATS_DAYS: positiveInteger(36_500).default(90),
  RETENTION_PUBLISHED_OUTBOX_DAYS: positiveInteger(36_500).default(30),
  RETENTION_BATCH_SIZE: positiveInteger(10_000).default(1_000),
  RETENTION_MAX_BATCHES: positiveInteger(10_000).default(100),
}).refine(({ RETENTION_RAW_CHECK_DAYS, RETENTION_DAILY_STATS_DAYS }) => RETENTION_DAILY_STATS_DAYS > RETENTION_RAW_CHECK_DAYS, {
  path: ["RETENTION_DAILY_STATS_DAYS"], message: "Must exceed RETENTION_RAW_CHECK_DAYS.",
});

export function loadRetentionConfig(settings: NodeJS.ProcessEnv = process.env) {
  const result = retentionEnvSchema.safeParse(settings);
  if (!result.success) {
    const issues = result.error.issues.map(({ path, message }) => path.join(".") + " " + message);
    throw new Error("Invalid retention configuration.\n" + issues.join("\n"));
  }
  const env = result.data;
  return {
    rawDays: env.RETENTION_RAW_CHECK_DAYS,
    aggregateDays: env.RETENTION_DAILY_STATS_DAYS,
    batchSize: env.RETENTION_BATCH_SIZE,
    outboxDays: env.RETENTION_PUBLISHED_OUTBOX_DAYS,
    maxBatches: env.RETENTION_MAX_BATCHES,
  };
}
