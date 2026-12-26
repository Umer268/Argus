import {
  advanceMonitorCheckCutoff, archiveMonitorCheckBatch, deleteExpiredDailyStatsBatch, deletePublishedOutboxBatch,
  previewPublishedOutbox, previewRetention,
  readRetentionCutoffs, tryAcquireRetentionLock, withClientTransaction, type createDatabasePool,
} from "@argus/database";
import type { loadRetentionConfig } from "./config/retention.env.js";

type BatchProgress =
  | { phase: "archive"; processed: number; aggregated: number; rawDeleted: number; dailyRowsUpserted: number }
  | { phase: "purge"; dailyRowsDeleted: number }
  | { phase: "outbox"; publishedOutboxDeleted: number };

interface RetentionOptions extends Omit<ReturnType<typeof loadRetentionConfig>, "outboxDays"> {
  outboxDays?: number;
  dryRun?: boolean;
  now?: Date;
  signal?: AbortSignal;
  onBatch?: (progress: BatchProgress) => void;
}

export async function runRetention(
  pool: ReturnType<typeof createDatabasePool>,
  { rawDays, aggregateDays, batchSize, maxBatches, outboxDays = 30, dryRun, now = new Date(), signal, onBatch }: RetentionOptions,
) {
  const client = await pool.connect();
  // An idle-client error must not become an unhandled EventEmitter error while this session owns the lock.
  let connectionLost = false;
  const markConnectionLost = () => { connectionLost = true; };
  client.on("error", markConnectionLost);
  try {
    if (!await tryAcquireRetentionLock(client)) return { status: "busy" } as const;
    const cutoffs = await readRetentionCutoffs(client, now, rawDays, aggregateDays);
    const publishedBefore = new Date(now.getTime() - outboxDays * 86_400_000);
    const totals = {
      batches: 0, processed: 0, aggregated: 0, rawDeleted: 0, dailyRowsUpserted: 0, dailyRowsDeleted: 0,
      outboxBatches: 0, publishedOutboxDeleted: 0,
    };
    if (signal?.aborted) return { status: "interrupted", ...cutoffs, ...totals } as const;
    if (dryRun) {
      const preview = await previewRetention(client, cutoffs.rawCutoff, cutoffs.aggregateCutoff, batchSize + 1);
      const outbox = await previewPublishedOutbox(client, publishedBefore, batchSize + 1, cutoffs.rawCutoff);
      return {
        status: "dry_run", ...cutoffs, ...totals,
        rawCandidates: Math.min(preview.raw, batchSize), rawCandidatesTruncated: preview.raw > batchSize,
        dailyCandidates: Math.min(preview.daily, batchSize), dailyCandidatesTruncated: preview.daily > batchSize,
        publishedOutboxCandidates: Math.min(outbox, batchSize), publishedOutboxCandidatesTruncated: outbox > batchSize,
      } as const;
    }

    // Close the whole requested window before deleting anything. An interrupted run can resume it safely.
    await withClientTransaction(client, (transaction) => advanceMonitorCheckCutoff(transaction, cutoffs.rawCutoff));

    while (!signal?.aborted && !connectionLost && totals.batches < maxBatches) {
      const batch = await withClientTransaction(client, (transaction) =>
        archiveMonitorCheckBatch(transaction, cutoffs.rawCutoff, batchSize));
      if (batch.selected === 0) break;
      totals.batches++;
      totals.processed += batch.selected;
      totals.aggregated += batch.deleted;
      totals.rawDeleted += batch.deleted;
      totals.dailyRowsUpserted += batch.aggregatedDays;
      onBatch?.({
        phase: "archive", processed: batch.selected, aggregated: batch.deleted,
        rawDeleted: batch.deleted, dailyRowsUpserted: batch.aggregatedDays,
      });
      if (batch.selected < batchSize) break;
    }

    while (!signal?.aborted && !connectionLost && totals.batches < maxBatches) {
      const deleted = await withClientTransaction(client, (transaction) =>
        deleteExpiredDailyStatsBatch(transaction, cutoffs.aggregateCutoff, batchSize));
      if (deleted === 0) break;
      totals.batches++;
      totals.dailyRowsDeleted += deleted;
      onBatch?.({ phase: "purge", dailyRowsDeleted: deleted });
      if (deleted < batchSize) break;
    }

    // Give publication cleanup an independent bounded budget, even when raw archival has a backlog.
    while (!signal?.aborted && !connectionLost && totals.outboxBatches < maxBatches) {
      const deleted = await withClientTransaction(client, (transaction) =>
        deletePublishedOutboxBatch(transaction, publishedBefore, batchSize));
      if (deleted === 0) break;
      totals.outboxBatches++;
      totals.publishedOutboxDeleted += deleted;
      onBatch?.({ phase: "outbox", publishedOutboxDeleted: deleted });
      if (deleted < batchSize) break;
    }

    if (connectionLost) throw new Error("Retention database connection was lost.");
    const reachedLimit = totals.batches >= maxBatches || totals.outboxBatches >= maxBatches;
    const status = signal?.aborted ? "interrupted" : reachedLimit ? "batch_limit" : "complete";
    return { status, ...cutoffs, ...totals };
  } finally {
    client.removeListener("error", markConnectionLost);
    // Closing the session releases its advisory lock, including after a failed or interrupted batch.
    client.release(true);
  }
}
