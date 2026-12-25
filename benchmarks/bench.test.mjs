import assert from "node:assert/strict";
import test from "node:test";
import { localInfrastructure, options } from "./environment.mjs";
import { writerCount } from "./seed.mjs";
import { quantiles } from "./observe.mjs";

test("requires deliberate opt-in for high rates, worker concurrency, or large history", () => {
  for (const flags of [
    ["http", "--rate", "50"], ["pipeline", "--monitors", "5000"], ["pipeline", "--concurrency", "100"],
    ["http", "--monitors", "500", "--history-hours", "72"],
  ]) {
    assert.throws(() => options(flags), /requires --allow-high-load/);
    assert.doesNotThrow(() => options([...flags, "--allow-high-load"]));
  }
});

test("rejects an invalid cleanup scope and keeps the first synchronized burst in the measured window", () => {
  assert.throws(() => options(["cleanup", "public"]), /Invalid benchmark run ID/);
  assert.throws(() => options(["cleanup", "argus_bench_ni'ce;DROP"]), /Invalid benchmark run ID/);
  assert.equal(options(["pipeline", "--pattern", "burst"]).warmup, 0);
  assert.equal(options(["pipeline", "--pattern", "steady"]).warmup, 10);
});

test("rejects seed and cleanup before opening a connection without the explicit benchmark marker", async () => {
  const previous = process.env.ARGUS_BENCHMARK;
  delete process.env.ARGUS_BENCHMARK;
  try {
    for (const args of [["seed"], ["cleanup", "argus_bench_0123456789abcdef"]]) {
      await assert.rejects(localInfrastructure(options(args)), /explicit benchmark environment/);
    }
  } finally {
    if (previous !== undefined) process.env.ARGUS_BENCHMARK = previous;
  }
});

test("reserves enough writer accounts without using a reader's monitor limit", () => {
  for (const mix of ["write", "mixed"]) {
    const config = options(["http", "--mix", mix, "--seconds", "66", "--warmup", "19"]);
    const expected = Math.ceil(config.rate * (config.seconds + config.warmup) / (mix === "write" ? 2 : 8));
    assert.ok(writerCount(config) * 19 >= expected + 1);
  }
  assert.equal(writerCount(options(["http", "--mix", "read"])), 0);
});

test("uses nearest-rank percentiles and represents empty metrics as unavailable", () => {
  assert.equal(quantiles([]), null);
  assert.deepEqual(quantiles([20, 1, 8, 2]), { p50: 2, p95: 20, p99: 20, max: 20 });
});
