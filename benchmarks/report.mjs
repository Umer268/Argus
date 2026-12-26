import { writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { quantiles } from "./observe.mjs";

const number = (value) => value === undefined || value === null || !Number.isFinite(value) ? "n/a" : value.toFixed(2);
const compact = (values) => values ? [values.p50, values.p95, values.p99].map(number).join(" / ") : "n/a";
const pgPercentiles = (values) => values ? values.map(number).join(" / ") : "n/a";

export async function apiResult(run, config) {
  if (!run) return null;
  try {
    const raw = JSON.parse(await readFile(run.summaryPath, "utf8"));
    const metrics = raw.metrics ?? raw;
    const value = (metric, stat) => (metrics[metric]?.values ?? metrics[metric])?.[stat];
    const attempted = value("benchmark_attempts", "count") ?? 0;
    const successful = value("benchmark_success", "count") ?? 0;
    const latency = (name) => ({ p50: value(name, "p(50)"), p95: value(name, "p(95)"), p99: value(name, "p(99)") });
    const byEndpoint = Object.fromEntries(Object.keys(metrics).filter((key) => key.startsWith("benchmark_ms_")).map((key) => {
      const name = key.slice("benchmark_ms_".length);
      return [name, { requests: value("benchmark_requests_" + name, "count"), ...latency(key) }];
    }));
    return {
      code: run.code, attempted, successful, rateLimited: value("benchmark_rate_limited", "count") ?? 0,
      dropped: value("dropped_iterations{scenario:steady}", "count") ?? 0,
      unaccounted: Math.max(0, config.rate * config.seconds - attempted -
        (value("dropped_iterations{scenario:steady}", "count") ?? 0)),
      unexpectedRate: value("benchmark_unexpected_error", "rate") ?? (attempted ? null : 1),
      attemptedPerSec: attempted / config.seconds, successfulPerSec: successful / config.seconds,
      latency: latency("benchmark_steady_latency_ms"), byEndpoint,
    };
  } catch (error) {
    if (error.code === "ENOENT") return { code: run.code, noSummary: true };
    throw error;
  }
}

export async function saveReport(output, data) {
  const { config, api, pipeline, samples, pgQueries, planSummary, footprint, machine, error, stopped, historicalChecks } = data;
  const during = samples.filter((row) => !row.probeError &&
    (!pipeline || (row.timestamp >= pipeline.windowStart && row.timestamp < pipeline.windowEnd)));
  const metrics = Object.fromEntries(["hostCpuPercent", "processCpuPercent", "processRssBytes", "availableRamBytes",
    "connections", "active", "idle", "lockwaiters", "schedulerlockwaiters", "dbProbeMs", "redisBytes"].map((name) => [name, quantiles(during.map((row) => row[name]).filter(Number.isFinite))]));
  const backlogs = during.filter((row) => row.queue).map(({ queue }) =>
    queue.waiting + queue.delayed + queue.pendingOutbox + (queue.dueMonitors ?? 0));
  const medianSlice = (items) => quantiles(items)?.p50;
  const width = Math.max(1, Math.floor(backlogs.length / 3));
  const backlogTrend = backlogs.length < 3 ? null :
    medianSlice(backlogs.slice(-width)) - medianSlice(backlogs.slice(0, width));
  // Include claimed/in-flight work in the drain test. Compare median waiting backlogs for a steady window only.
  const maxSampleGapMs = Math.max(0, ...samples.slice(1).map((row, i) => row.timestamp - samples[i].timestamp));
  const timingDiscontinuity = maxSampleGapMs > 30_000;
  const apiTarget = api && !api.noSummary ? !timingDiscontinuity && api.code === 0 && api.attempted > 0 &&
    api.latency.p95 < config["api-p95-ms"] && api.unexpectedRate !== null &&
    (config["max-error-percent"] === 0 ? api.unexpectedRate === 0 : api.unexpectedRate < config["max-error-percent"] / 100) &&
    api.dropped <= config["max-dropped"] && api.unaccounted <= 1 : null;
  const pipelineTarget = pipeline ? !timingDiscontinuity && !stopped && pipeline.backlogDrained && pipeline.counts.duplicate_persistence === 0 &&
    pipeline.counts.persisted === pipeline.counts.scheduled && pipeline.missedOrCoalesced === 0 && pipeline.snapshot.failed === 0 &&
    Object.values(pipeline.infraErrors).every((count) => count === 0) && (
      config.pattern === "burst" || (pipeline.counts.start_delay && pipeline.counts.start_delay[1] < config["max-start-p95-ms"] &&
        backlogTrend !== null && backlogTrend <= Math.max(2, pipeline.rates.due * 2))
    ) : null;

  const summary = {
    ...data, metrics, backlogTrend, maxSampleGapMs, timingDiscontinuity, apiTarget, pipelineTarget,
    pipeline: pipeline && Object.fromEntries(Object.entries(pipeline).filter(([key]) => !["traces", "scheduledTicks", "publishedTicks", "perSecond"].includes(key))),
  };
  await writeFile(join(output, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
  const lines = [
    "# Argus benchmark " + config.id, "",
    `${config.mode}, ${config.seconds}s steady and ${config.warmup}s warm-up. Seeded ${historicalChecks} historical checks.`,
    api ? `The API used the ${config.mix} workload.` : "",
    pipeline ? `${config.pattern} scheduling covered ${config.monitors} active targets across ${config.workers} worker instance(s) at concurrency ${config.concurrency} each.` : "",
    "",
    `Host hardware was ${machine.cpu}, ${machine.logicalCpus} logical CPUs, ${number(machine.ramBytes / 2 ** 30)} GiB RAM, ${machine.platform}, Node ${machine.node}.`,
    error ? "Run error — " + error : "", stopped ? "Early stop — " + stopped : "",
    timingDiscontinuity ? "Timing discontinuity detected. The largest gap between samples was " + number(maxSampleGapMs / 1000) + " seconds." : "",
  ];
  if (api && !api.noSummary) {
    lines.push("## API", "",
      `Target ${config.rate} requests/s. Attempted ${number(api.attemptedPerSec)}/s. Successful ${number(api.successfulPerSec)}/s. P50/P95/P99 ${compact(api.latency)} ms.`,
      `Rate limited ${api.rateLimited}. Unexpected error rate ${number(api.unexpectedRate * 100)}%. Dropped ${api.dropped}. Unaccounted iterations ${api.unaccounted}. API target ${apiTarget ? "passed" : "missed"}.`,
      "", "| Endpoint | Requests | P50 / P95 / P99 ms |", "|---|---:|---:|",
      ...Object.entries(api.byEndpoint).map(([name, values]) => `| ${name} | ${values.requests} | ${compact(values)} |`), "");
  } else if (api?.noSummary) lines.push("k6 did not produce a summary.", "");
  if (pipeline) {
    lines.push("## Synthetic monitoring", "",
      `Due/s ${number(pipeline.rates.due)}. Cohort scheduled/s ${number(pipeline.rates.scheduled)}, published/s ${number(pipeline.rates.published)}, persisted/s ${number(pipeline.rates.persisted)} including drain.`,
      `During the steady window: scheduled/s ${number(pipeline.wallClockRates.scheduled)}, published/s ${number(pipeline.wallClockRates.published)}, completed/s ${number(pipeline.wallClockRates.completed)}.`,
      `Scheduler P50/P95/P99 ${pgPercentiles(pipeline.counts.scheduler_delay)} ms. Queue wait ${compact(pipeline.queueWaitingMs)} ms. Start delay ${pgPercentiles(pipeline.counts.start_delay)} ms. Scheduled-to-commit acknowledgement ${compact(pipeline.endToEndCommitMs)} ms.`,
      `Synthetic endpoint failures ${pipeline.counts.endpoint_failures}. Missed/coalesced ${pipeline.missedOrCoalesced}. Duplicate HTTP executions ${pipeline.duplicateExecutions}. Duplicate persisted rows ${pipeline.counts.duplicate_persistence}. Final queue ${JSON.stringify(pipeline.snapshot)}.`,
      `Scheduler and queue backlog peak ${Math.max(0, ...backlogs)}, late-minus-early median ${number(backlogTrend)}. Drain ${pipeline.backlogDrained ? "completed" : "timed out"} in ${number(pipeline.drainMs / 1000)}s. Pipeline target ${pipelineTarget ? "passed" : "missed"}.`, "");
  }
  lines.push("## Infrastructure", "", "| Metric | P50 / P95 / P99 |", "|---|---:|",
    ...Object.entries(metrics).map(([name, values]) => `| ${name} | ${compact(values)} |`), "",
    `Schema footprint growth ${footprint ? number((footprint.after.schema_bytes - footprint.before.schema_bytes) / 1024 ** 2) : "n/a"} MiB.`,
    "", "## Database", "");
  if (data.databaseTelemetry) {
    for (const [name, timing] of Object.entries(data.databaseTelemetry)) {
      if (name === "observer") continue;
      lines.push(`- ${name} checkout P95 ${number(timing.checkout.p95)} ms, hold P95 ${number(timing.hold.p95)} ms, query P95 ${number(timing.query.p95)} ms, transaction P95 ${number(timing.transaction.p95)} ms.`);
    }
    lines.push("", `WAL generated by the dedicated instance during observation and drain was ${number(data.walBytes / 2 ** 20)} MiB.`);
  }
  if (planSummary) {
    for (const [name, query] of Object.entries(planSummary)) lines.push(`- ${name} took ${number(query.executionMs)} ms under EXPLAIN ANALYZE with ${query.sharedHits} shared buffer hits and ${query.sharedReads} shared reads.`);
  }
  if (pgQueries?.length) {
    lines.push("", "Largest aggregate execution time in the PostgreSQL interval", "",
      ...pgQueries.slice(0, 5).map(({ calls, totalMs, meanMs, query }) =>
        `- ${calls} calls, ${number(totalMs)} ms total, ${number(meanMs)} ms mean — ${query.replace(/\s+/g, " ").slice(0, 110)}`));
  }
  lines.push("", "Raw samples, k6 output, and query plans are in this result directory.", "");
  await writeFile(join(output, "README.md"), lines.join("\n"));
  return { apiTarget, pipelineTarget };
}
