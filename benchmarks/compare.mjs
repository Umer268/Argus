import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const ids = process.argv.slice(2);
if (!ids.length || ids.some((id) => !/^argus_bench_[a-f0-9]{16}$/.test(id))) {
  throw new Error("Usage: node benchmarks/compare.mjs <run-id> ...");
}
const data = await Promise.all(ids.map(async (id) =>
  JSON.parse(await readFile(new URL("./results/" + id + "/summary.json", import.meta.url), "utf8"))));
const format = (value) => Number.isFinite(value) ? value.toFixed(2) : "-";
const lines = [
  "# Argus benchmark campaign", "",
  "HTTP throughput counts successful requests only. Pipeline completion rate covers the steady clock window.",
  "", "| Run | Mode | API mix | Steady (s) | RPS target / success | API P50 / P95 / P99 (ms) | HTTP errors / 429 / dropped | Monitors | Worker concurrency | Scheduler poll (ms) | Due / completed per s | Start P95 (ms) | Targets |",
  "|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|",
];
for (const result of data) {
  const { config, pipeline } = result;
  const api = result.api?.noSummary ? null : result.api;
  const rate = api ? config.rate + " / " + format(api.successfulPerSec) : "-";
  const latency = api?.latency ? [api.latency.p50, api.latency.p95, api.latency.p99].map(format).join(" / ") : "-";
  const errors = api ? format(api.unexpectedRate * 100) + "% / " + api.rateLimited + " / " + api.dropped : "-";
  const jobs = pipeline ? format(pipeline.rates.due) + " / " + format(pipeline.wallClockRates.completed) : "-";
  const start = format(pipeline?.counts.start_delay?.[1]);
  const targets = [result.apiTarget, result.pipelineTarget].filter((value) => value !== null && value !== undefined);
  const outcome = targets.length ? (targets.every(Boolean) ? "pass" : "fail") : "unmeasured";
  lines.push("| [" + config.id + "](" + config.id + "/README.md) | " + config.mode + (pipeline ? " " + config.pattern : "") +
    " | " + (api ? config.mix : "-") + " | " + config.seconds + " | " + rate + " | " + latency + " | " + errors +
    " | " + config.monitors + " | " + (pipeline ? config.concurrency + " × " + config.workers : "-") +
    " | " + (pipeline ? config["scheduler-poll-ms"] : "-") +
    " | " + jobs + " | " + start + " | " + outcome + " |");
}
lines.push("", "## Resource observations", "",
  "| Run | Host CPU P95 (%) | Harness CPU P95 (% of one core) | Harness P95 RSS (MiB) | PG connections peak | PG pool wait peak | DB probe P95 (ms) | Redis P95 (MiB) | Schema growth (MiB) |",
  "|---|---:|---:|---:|---:|---:|---:|---:|---:|");
for (const { config, metrics, samples, footprint } of data) {
  const mib = (bytes) => format(bytes / 2 ** 20);
  const poolWait = Math.max(0, ...samples.flatMap((sample) => Object.values(sample.pools ?? {}).map((pool) => pool.waiting)));
  lines.push("| " + config.id + " | " + [format(metrics.hostCpuPercent?.p95), format(metrics.processCpuPercent?.p95),
    mib(metrics.processRssBytes?.p95), format(metrics.connections?.max), poolWait, format(metrics.dbProbeMs?.p95),
    mib(metrics.redisBytes?.p95), mib(footprint?.after.schema_bytes - footprint?.before.schema_bytes)].join(" | ") + " |");
}
const path = fileURLToPath(new URL("./results/CAMPAIGN.md", import.meta.url));
await writeFile(path, lines.join("\n") + "\n");
console.log(path);
