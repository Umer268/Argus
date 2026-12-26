import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { localInfrastructure, options } from "./environment.mjs";
import { seed } from "./seed.mjs";
import { runPipeline } from "./pipeline.mjs";
import { openApi, runK6 } from "./http.mjs";
import { host, pgCounters, pgDelta, plans, sampler, storage } from "./observe.mjs";
import { apiResult, saveReport } from "./report.mjs";
import { measureStorage } from "./storage.mjs";

const config = options();
const infra = await localInfrastructure(config);
const output = fileURLToPath(new URL("./results/" + config.id + "/", import.meta.url));
const abort = new AbortController();
let stopped;
function interrupt() {
  stopped = "interrupted";
  abort.abort();
}
process.on("SIGINT", interrupt);
process.on("SIGTERM", interrupt);

let db, pipeline, api, stopSampling, k6Task;
try {
  if (config.mode === "cleanup") {
    console.log(await infra.cleanup() ? "Removed benchmark scope " + config.id : "Benchmark scope does not exist.");
  } else {
    await mkdir(output, { recursive: true });
    await infra.prepare();
    db = infra.pool("observer");
    console.log("Seeding", config.id, config.monitors, "monitors.");
    const seeded = await seed(db, config);
    if (config.mode === "seed") {
      const data = { config, historicalChecks: seeded.historicalChecks, footprint: await storage(db) };
      await writeFile(join(output, "seed.json"), JSON.stringify(data, null, 2) + "\n");
      console.log("Seeded", seeded.historicalChecks, "historical checks in", config.id);
    } else if (config.mode === "storage") {
      await measureStorage(db, config, output);
      console.log("Storage report:", join(output, "README.md"));
    } else {
      if (config.mode !== "pipeline") api = await openApi(infra, config);
      const { rows: [version] } = await db.query("SELECT version() AS postgres");
      const machine = { ...host(), postgres: version.postgres,
        redis: /^redis_version:([^\r\n]+)/m.exec(await infra.redis.info("server"))?.[1] };
      const captured = api ? await plans(db, seeded) : null;
      if (captured) await writeFile(join(output, "query-plans.json"), JSON.stringify(captured, null, 2) + "\n");
      const baseline = await storage(db);
      const queryBaseline = await pgCounters(db, infra.statistics);
      infra.telemetry.start();
      if (config.mode !== "http") pipeline = await runPipeline(infra, db, config);
      let earlyStop;
      let previousSample;
      let highCpuSince;
      let nextProgress = Date.now() + 60_000;
      stopSampling = sampler(db, infra, config, { ...pipeline?.pools, ...(api ? { api: api.pool } : {}) }, pipeline?.queueSnapshot,
        (sample) => {
          const backlog = sample.queue
            ? sample.queue.waiting + sample.queue.pendingOutbox + sample.queue.delayed + sample.queue.dueMonitors : 0;
          if (config.seconds >= 300 && sample.hostCpuPercent >= 95) highCpuSince ??= sample.timestamp;
          else highCpuSince = undefined;
          const sampleGap = previousSample === undefined ? 0 : sample.timestamp - previousSample;
          previousSample = sample.timestamp;
          const cpuSaturated = highCpuSince !== undefined && sample.timestamp - highCpuSince >= 30_000;
          const stopReason = backlog > config["max-backlog"] ? "backlog exceeded " + config["max-backlog"]
            : sample.availableRamBytes < 512 * 1024 * 1024 ? "host available RAM fell below 512 MiB"
            : sampleGap > 30_000 ? "host sampling gap exceeded 30 seconds"
            : cpuSaturated ? "host CPU stayed above 95% for 30 seconds"
            : undefined;
          if (!stopped && stopReason) {
            stopped = stopReason;
            earlyStop = Date.now();
            abort.abort();
          }
          if (!stopped && config.seconds >= 300 && sample.timestamp >= nextProgress) {
            console.log("Sustained run", config.id, "waiting backlog", backlog,
              "available RAM MiB", Math.round((sample.availableRamBytes ?? 0) / 2 ** 20));
            nextProgress = sample.timestamp + 60_000;
          }
        },
      );
      let result, apiMeasurements, error;
      console.log("Measuring", config.mode, "in", config.id, "for", config.seconds, "steady seconds.");
      try {
        if (api && pipeline && Date.now() < pipeline.anchor) {
          await delay(pipeline.anchor - Date.now(), undefined, { signal: abort.signal });
        }
        if (api) k6Task = runK6(api, config, seeded, output, abort.signal);
        // Handle k6 boot errors immediately even while the monitoring window is active.
        const k6 = k6Task?.catch((cause) => { error = cause.message; stopped ??= "k6 did not run"; abort.abort(); return null; });
        if (pipeline) {
          const timer = new Promise((done) => {
            const task = setTimeout(done, Math.max(0, pipeline.windowEnd - Date.now()));
            if (abort.signal.aborted) { clearTimeout(task); done(); }
            else abort.signal.addEventListener("abort", () => { clearTimeout(task); done(); }, { once: true });
          });
          await timer;
          result = await pipeline.finish(earlyStop ?? (abort.signal.aborted ? Date.now() : undefined));
        }
        if (k6) apiMeasurements = await apiResult(await k6, config);
      } finally {
        const samples = await stopSampling();
        stopSampling = undefined;
        infra.telemetry.stop();
        const after = await storage(db);
        const { rows: [wal] } = await db.query("SELECT pg_wal_lsn_diff($1, $2)::float8 AS bytes", [after.wal_lsn, baseline.wal_lsn]);
        const pgQueries = pgDelta(queryBaseline, await pgCounters(db, infra.statistics));
        if (result) {
          for (const key of ["traces", "scheduledTicks", "publishedTicks", "perSecond"]) {
            await writeFile(join(output, key + ".ndjson"), result[key].map((row) => JSON.stringify(row)).join("\n") + "\n");
          }
        }
        await writeFile(join(output, "samples.ndjson"), samples.map((row) => JSON.stringify(row)).join("\n") + "\n");
        const planSummary = captured && Object.fromEntries(Object.entries(captured.results).map(([name, plan]) => [name, {
          executionMs: plan["Execution Time"], sharedHits: plan.Plan["Shared Hit Blocks"], sharedReads: plan.Plan["Shared Read Blocks"],
        }]));
        const targets = await saveReport(output, {
          config, api: apiMeasurements, pipeline: result, samples, machine, footprint: { before: baseline, after },
          historicalChecks: seeded.historicalChecks, pgQueries, planSummary, stopped, error,
          databaseTelemetry: infra.telemetry.read(), walBytes: wal.bytes,
        });
        if (error || stopped || apiMeasurements?.noSummary || targets.apiTarget === false || targets.pipelineTarget === false) {
          process.exitCode = 2;
        }
        console.log("Report:", join(output, "README.md"));
      }
    }
  }
} catch (error) {
  console.error("Benchmark failed:", error.message, error.code ?? "");
  process.exitCode = 1;
} finally {
  try {
    abort.abort();
    if (k6Task) await Promise.allSettled([k6Task]);
    const resources = await Promise.allSettled([stopSampling?.(), pipeline?.close(), api?.close(), db?.end()]);
    if (resources.some(({ status }) => status === "rejected")) {
      console.error("A benchmark resource did not close normally.");
      process.exitCode = 1;
    }
    if (config.mode !== "cleanup" && config.mode !== "seed" && !config["keep-data"]) {
      // The marker also makes a partial seed safe to remove after migration failure.
      await infra.cleanup();
    }
  } finally {
    await infra.close();
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
  }
}
