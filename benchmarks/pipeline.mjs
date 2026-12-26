import { AsyncLocalStorage } from "node:async_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { createLogger } from "../packages/logger/dist/index.js";
import {
  checkProducerRedisReady, connectProducerRedis, createMonitoringQueue, createMonitoringWorker,
  createNotificationQueue, createProducerRedisConnection, createQueueConnection, createWorkerRedisConnection,
} from "../packages/queue/dist/index.js";
import { runSchedulerCycle } from "../apps/scheduler/dist/scheduler.service.js";
import { runPublisherIteration } from "../apps/outbox-publisher/dist/publisher.service.js";
import { routeOutboxEvent } from "../apps/outbox-publisher/dist/publisher.router.js";
import { createMonitorProcessor } from "../apps/monitor-worker/dist/monitor.processor.js";
import { quantiles } from "./observe.mjs";

const publisherDefaults = { leaseDurationMs: 30_000, maxAttempts: 10, retryBaseMs: 5_000, retryMaxMs: 300_000 };
const intervalMs = 60_000;

export async function runPipeline(infra, db, config) {
  const logger = createLogger("benchmark-pipeline");
  logger.silent = true;
  const context = new AsyncLocalStorage();
  const publisherOptions = { ...publisherDefaults, batchSize: config["outbox-batch"] };
  const traces = [];
  const infraErrors = {};
  const count = (category) => { infraErrors[category] = (infraErrors[category] ?? 0) + 1; };
  const schedulerPool = infra.pool("scheduler");
  const publisherPool = infra.pool("publisher");
  const workerPools = [];
  const workers = [];
  const runningWorkers = [];
  const scheduling = new AbortController();
  const publishing = new AbortController();
  const execution = new AbortController();
  const producer = createProducerRedisConnection(infra.redisUrl);
  producer.on("error", () => count("producer_redis"));
  let scheduledTicks = [];
  let publishedTicks = [];
  let queues;
  let runLoops = [];
  let closed = false;

  async function close() {
    if (closed) return;
    closed = true;
    scheduling.abort();
    publishing.abort();
    execution.abort();
    await Promise.allSettled(runLoops);
    await Promise.allSettled(workers.map(async ({ worker, connection }) => {
      try { await worker.close(true); } finally { connection.disconnect(); }
    }));
    await Promise.allSettled(runningWorkers);
    await Promise.allSettled(Object.values(queues ?? {}).map((queue) => queue.close()));
    if (producer.isOpen) producer.destroy();
    await Promise.all([schedulerPool, publisherPool, ...workerPools].map((pool) => pool.end()));
  }

  try {
    await connectProducerRedis(producer);
    const queueConnection = createQueueConnection(producer);
    const prefix = config.id + ":pipeline";
    queues = {
      monitoring: createMonitoringQueue(queueConnection, prefix),
      notification: createNotificationQueue(queueConnection, prefix),
    };
    for (const queue of Object.values(queues)) queue.on("error", () => count("queue"));
    const { rows: slots } = await db.query(
      "SELECT monitor_id, ordinal FROM benchmark_slots ORDER BY ordinal",
    );
    const monitors = new Map(slots.map(({ monitor_id, ordinal }) => [monitor_id, ordinal]));

    async function synthetic({ signal }) {
      const trace = context.getStore();
      trace.executed = true;
      const startedAt = new Date();
      const slotIndex = Math.floor((trace.scheduled - anchor) / intervalMs);
      const mix = (Math.imul(monitors.get(trace.monitorId) ?? 0, 2654435761) ^ Math.imul(slotIndex, 2246822519)) >>> 0;
      const requestedMs = Math.max(1, Math.round(config["synthetic-ms"] * (0.5 + (mix % 1000) / 1000)));
      const failed = mix % 100 < config["failure-percent"];
      try { await delay(requestedMs, undefined, { signal }); } catch (error) {
        if (signal?.aborted) return { kind: "cancelled" };
        throw error;
      }
      const completedAt = new Date();
      trace.syntheticFailure = failed;
      const timing = { startedAt, completedAt, responseTimeMs: completedAt.getTime() - startedAt.getTime() };
      return failed ? {
        ...timing, kind: "failed", statusCode: 503, responseSizeBytes: 128, isSuccess: false,
        errorType: "UNEXPECTED_STATUS", errorMessage: "Synthetic endpoint failure",
      } : { ...timing, kind: "success", statusCode: 200, responseSizeBytes: 128, isSuccess: true, errorType: null, errorMessage: null };
    }

    let anchor;
    for (let index = 0; index < config.workers; index++) {
      const workerId = "benchmark-worker-" + index;
      const pool = infra.pool(workerId);
      workerPools.push(pool);
      const connection = createWorkerRedisConnection(infra.redisUrl, () => count("worker_redis"));
      const process = createMonitorProcessor({ db: pool, logger, workerId, shutdownSignal: execution.signal, execute: synthetic });
      const worker = createMonitoringWorker(connection, async (job, token, signal) => {
        const trace = { id: job.id, monitorId: job.data.monitorId, scheduled: Date.parse(job.data.scheduledAt),
          enqueued: job.timestamp, started: Date.now(), executed: false };
        try {
          const result = await context.run(trace, () => process(job, token, signal));
          trace.outcome = result.status;
          return result;
        } catch (error) {
          trace.outcome = execution.signal.aborted ? "interrupted" : "error";
          if (!execution.signal.aborted) count("processing");
          throw error;
        } finally {
          trace.finished = Date.now();
          traces.push(trace);
        }
      }, {
        name: workerId, prefix, concurrency: config.concurrency, lockDuration: 30_000, stalledInterval: 30_000,
      });
      worker.on("error", () => count("worker"));
      worker.on("stalled", () => count("stall"));
      workers.push({ worker, connection });
    }
    await Promise.all([...workers.map(({ worker }) => worker.waitUntilReady()), ...Object.values(queues).map((queue) => queue.waitUntilReady())]);

    const { rows: [clock] } = await db.query("SELECT date_trunc('milliseconds', clock_timestamp()) + interval '3 seconds' AS anchor");
    anchor = clock.anchor.getTime();
    await db.query(`UPDATE benchmark_slots SET first_at = $1::timestamptz
      + CASE WHEN $2 THEN ((ordinal - 1)::bigint * 60000 / $3) * interval '1 millisecond' ELSE interval '0' END`,
    [clock.anchor, config.pattern === "steady", config.monitors]);
    await db.query(`UPDATE monitors m SET next_check_at = b.first_at FROM benchmark_slots b WHERE m.id = b.monitor_id`);
    for (const { worker } of workers) {
      runningWorkers.push(worker.run().catch(() => { if (!execution.signal.aborted) count("worker_exit"); }));
    }

    const windowStart = anchor + config.warmup * 1000;
    const windowEnd = windowStart + config.seconds * 1000;
    const transport = {
      checkReady: () => checkProducerRedisReady(producer),
      publish: (event) => routeOutboxEvent(event, queues),
    };

    async function loop(signal, step, interval) {
      while (!signal.aborted) {
        let wait = interval;
        try { wait = await step(); } catch { count("loop_error"); }
        if (wait > 0 && !signal.aborted) {
          try { await delay(wait, undefined, { signal }); } catch (error) { if (!signal.aborted) throw error; }
        }
      }
    }
    const tick = async (signal) => {
      const start = performance.now();
      const count = await runSchedulerCycle(schedulerPool, config["scheduler-batch"], signal);
      scheduledTicks.push({ timestamp: Date.now(), count, durationMs: performance.now() - start });
      return config["scheduler-poll-ms"];
    };
    runLoops = [
      loop(scheduling.signal, async () => {
        if (Date.now() >= windowEnd) { scheduling.abort(); return 0; }
        return tick(scheduling.signal);
      }, config["scheduler-poll-ms"]),
      loop(publishing.signal, async () => {
        const start = performance.now();
        const result = await runPublisherIteration(publisherPool, transport, publisherOptions, logger, publishing.signal);
        if (result.infrastructureFailure) count("publication");
        publishedTicks.push({ timestamp: Date.now(), durationMs: performance.now() - start, ...result });
        return !result.infrastructureFailure && result.claimed ? 0 : config["outbox-poll-ms"];
      }, config["outbox-poll-ms"]),
    ];

    const queueSnapshot = async () => {
      const [jobs, { rows: [outbox] }] = await Promise.all([
        queues.monitoring.getJobCounts("wait", "active", "delayed", "failed", "completed"),
        db.query(`SELECT
          (SELECT count(*)::int FROM outbox_events
            WHERE event_type = 'CHECK_SCHEDULED' AND published_at IS NULL AND failed_at IS NULL) AS pending,
          (SELECT count(*)::int FROM monitors
            WHERE is_active AND deleted_at IS NULL AND next_check_at <= statement_timestamp()) AS due`),
      ]);
      return { waiting: jobs.wait ?? 0, active: jobs.active ?? 0, delayed: jobs.delayed ?? 0, failed: jobs.failed ?? 0,
        queueCompleted: jobs.completed ?? 0, pendingOutbox: outbox.pending, dueMonitors: outbox.due };
    };

    async function finish(earlyStop) {
      const end = Math.min(windowEnd, earlyStop ?? windowEnd);
      if (Date.now() < end) await delay(end - Date.now());
      scheduling.abort();
      await runLoops[0];
      // Flush the final due slot approximation without altering the schedule of unfinished checks.
      if (!earlyStop) await tick();
      const drainStart = Date.now();
      let snapshot = await queueSnapshot();
      while (snapshot.waiting + snapshot.active + snapshot.delayed + snapshot.pendingOutbox > 0 &&
          Date.now() - drainStart < config.drain * 1000) {
        await delay(300);
        snapshot = await queueSnapshot();
      }
      const backlogDrained = snapshot.waiting + snapshot.active + snapshot.delayed + snapshot.pendingOutbox === 0;
      const drainMs = Date.now() - drainStart;
      publishing.abort();
      await runLoops[1];
      const { rows: [counts] } = await db.query(`
        WITH due AS (
          SELECT b.monitor_id, slot FROM benchmark_slots b
          CROSS JOIN LATERAL generate_series(b.first_at, $2::timestamptz, interval '60 seconds') slot
          WHERE slot >= $1 AND slot < $2
        ), scheduled AS (
          SELECT d.monitor_id, d.slot, e.created_at, e.published_at, e.failed_at
          FROM due d JOIN outbox_events e ON e.event_type = 'CHECK_SCHEDULED'
            AND e.deduplication_key = d.monitor_id::text || ':' ||
              to_char(d.slot AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        ), checked AS (
          SELECT c.* FROM monitor_checks c JOIN due d ON c.monitor_id = d.monitor_id AND c.scheduled_at = d.slot
        )
        SELECT (SELECT count(*)::int FROM due) AS due,
          (SELECT count(*)::int FROM scheduled) AS scheduled,
          (SELECT count(published_at)::int FROM scheduled) AS published,
          (SELECT count(failed_at)::int FROM scheduled) AS outbox_failed,
          (SELECT count(*)::int FROM checked) AS persisted,
          (SELECT count(*)::int FROM checked WHERE NOT is_success) AS endpoint_failures,
          (SELECT (count(*) - count(DISTINCT (monitor_id,scheduled_at)))::int FROM checked) AS duplicate_persistence,
          (SELECT percentile_cont(ARRAY[0.5,0.95,0.99]) WITHIN GROUP
            (ORDER BY extract(epoch FROM created_at-slot)*1000) FROM scheduled) AS scheduler_delay,
          (SELECT percentile_cont(ARRAY[0.5,0.95,0.99]) WITHIN GROUP
            (ORDER BY extract(epoch FROM started_at-scheduled_at)*1000) FROM checked) AS start_delay
      `, [new Date(windowStart), new Date(end)]);
      const measured = traces.filter((trace) => trace.scheduled >= windowStart && trace.scheduled < end);
      const executed = measured.filter((trace) => trace.executed);
      const seconds = Math.max(0.001, (end - windowStart) / 1000);
      const perSecond = Array.from({ length: Math.ceil(seconds) }, (_, index) => ({
        second: index, scheduled: 0, published: 0, completed: 0,
      }));
      const { rows: activity } = await db.query(`
        SELECT extract(epoch FROM created_at)*1000 AS scheduled_ms,
          extract(epoch FROM published_at)*1000 AS published_ms
        FROM outbox_events WHERE event_type = 'CHECK_SCHEDULED'
        AND (created_at >= $1 AND created_at < $2 OR published_at >= $1 AND published_at < $2)
      `, [new Date(windowStart), new Date(end)]);
      function tally(timestamp, field) {
        const t = Number(timestamp);
        if (t >= windowStart && t < end) perSecond[Math.floor((t - windowStart) / 1000)][field]++;
      }
      for (const event of activity) {
        tally(event.scheduled_ms, "scheduled");
        tally(event.published_ms, "published");
      }
      for (const trace of traces) {
        if (["stored", "historical"].includes(trace.outcome)) tally(trace.finished, "completed");
      }
      const wallClockRates = Object.fromEntries(["scheduled", "published", "completed"].map((field) =>
        [field, perSecond.reduce((total, point) => total + point[field], 0) / seconds]));
      return {
        anchor, windowStart, windowEnd: end, seconds, counts, snapshot, backlogDrained, drainMs, wallClockRates, perSecond,
        missedOrCoalesced: counts.due - counts.scheduled,
        duplicateExecutions: executed.length - new Set(executed.map((trace) => trace.monitorId + ":" + trace.scheduled)).size,
        duplicateOutcomes: measured.filter((trace) => trace.outcome === "duplicate").length,
        queueWaitingMs: quantiles(measured.map((trace) => Math.max(0, trace.started - trace.enqueued))),
        endToEndCommitMs: quantiles(measured.filter((trace) => ["stored", "historical"].includes(trace.outcome))
          .map((trace) => trace.finished - trace.scheduled)),
        rates: Object.fromEntries(["due", "scheduled", "published", "persisted"].map((key) => [key, counts[key] / seconds])),
        persistedIncludingWarmupAndDrain: traces.filter((trace) => ["stored", "historical"].includes(trace.outcome)).length,
        infraErrors, traces, scheduledTicks, publishedTicks,
      };
    }

    return { anchor, windowStart, windowEnd, queueSnapshot, finish, close,
      pools: { scheduler: schedulerPool, publisher: publisherPool, ...Object.fromEntries(workerPools.map((pool, i) => ["worker" + i, pool])) } };
  } catch (error) {
    await close();
    throw error;
  }
}
