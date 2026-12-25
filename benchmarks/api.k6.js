import http from "k6/http";
import exec from "k6/execution";
import { Counter, Trend, Rate } from "k6/metrics";

if (!__ENV.ARGUS_BENCHMARK_FIXTURE) throw new Error("Start k6 through the benchmark runner.");
const fixture = JSON.parse(open(__ENV.ARGUS_BENCHMARK_FIXTURE));
if (!/^http:\/\/127\.0\.0\.1:[0-9]{1,5}$/.test(fixture.base) || !/^[a-f0-9]{32}$/.test(fixture.marker)) {
  throw new Error("The benchmark target must be a local Argus benchmark server.");
}
const counters = {
  attempts: new Counter("benchmark_attempts"), success: new Counter("benchmark_success"),
  rejected: new Counter("benchmark_rate_limited"), errors: new Rate("benchmark_unexpected_error"),
};
const latency = new Trend("benchmark_steady_latency_ms", true);
const endpoints = [
  "monitor_list", "monitor_detail", "check_history", "notification_history",
  "monitor_analytics", "dashboard_incidents", "monitor_create", "monitor_update",
];
const endpointTrends = Object.fromEntries(endpoints.map((name) => [name, new Trend("benchmark_ms_" + name, true)]));
const counts = {};
for (const name of endpoints) counts[name] = new Counter("benchmark_requests_" + name);

const scenarios = {};
const high = Math.max(4, Math.ceil(fixture.rate * 0.55));
const settings = { executor: "constant-arrival-rate", timeUnit: "1s", preAllocatedVUs: high, maxVUs: high * 2, rate: fixture.rate };
if (fixture.warmup) scenarios.warmup = { ...settings, duration: fixture.warmup + "s", gracefulStop: "0s" };
scenarios.steady = { ...settings, duration: fixture.seconds + "s", startTime: fixture.warmup + "s", gracefulStop: "5s" };
export const options = {
  scenarios, discardResponseBodies: true,
  summaryTrendStats: ["avg", "p(50)", "p(95)", "p(99)", "max"],
  systemTags: ["scenario", "name", "status", "method", "expected_response", "error_code"],
  thresholds: {
    benchmark_steady_latency_ms: ["p(95)<" + fixture.apiP95],
    benchmark_unexpected_error: [fixture.maxError === 0 ? "rate<=0" : "rate<" + fixture.maxError / 100],
    "dropped_iterations{scenario:steady}": ["count<=" + fixture.maxDropped],
  },
};

export function setup() {
  const response = http.get(fixture.base + "/__benchmark/" + fixture.marker, { redirects: 0, responseType: "text", timeout: "3s" });
  if (response.status !== 200 || response.body !== fixture.marker) throw new Error("Benchmark listener identity check failed.");
}

export default function () {
  const phase = exec.scenario.name;
  const ordinal = exec.scenario.iterationInTest + (phase === "steady" ? fixture.rate * fixture.warmup : 0);
  const modulo = fixture.mix === "write" ? 2 : 8;
  const position = ordinal % modulo;
  let path, method = "GET", body, name, account;
  if (fixture.mix !== "read" && position < 2) {
    const writerIndex = Math.floor(ordinal / modulo);
    const writer = Math.floor(writerIndex / 19);
    account = fixture.writers[writer];
    if (!account) throw new Error("Benchmark writer fixture exhausted.");
    if (position === 0) {
      name = "monitor_create";
      path = "/monitors";
      method = "POST";
      body = { name: "Benchmark create " + ordinal, url: "https://benchmark.example.test/", is_active: false };
    } else {
      name = "monitor_update";
      path = "/monitors/" + account.monitor;
      method = "PATCH";
      body = { timeout_ms: 4000 + (ordinal % 1000) };
    }
  } else {
    const readOrdinal = fixture.mix === "mixed" ? Math.floor(ordinal / 8) * 6 + position - 2 : ordinal;
    account = fixture.readers[Math.floor(readOrdinal / 6) % fixture.readers.length];
    const monitorId = account.monitors[Math.floor(readOrdinal / (6 * fixture.readers.length)) % account.monitors.length];
    const reads = [
      ["monitor_list", "/monitors?limit=20"],
      ["monitor_detail", "/monitors/" + monitorId],
      ["check_history", "/monitors/" + monitorId + "/checks?limit=20"],
      ["notification_history", "/notifications?limit=20"],
      ["monitor_analytics", "/monitors/" + monitorId + "/analytics?range=24h"],
      ["dashboard_incidents", "/dashboard/overview?range=24h"],
    ];
    [name, path] = reads[readOrdinal % reads.length];
  }

  const result = http.request(method, fixture.base + "/api/v1" + path, body ? JSON.stringify(body) : null, {
    headers: { Authorization: "Bearer " + account.token, ...(body ? { "Content-Type": "application/json" } : {}) },
    redirects: 0, timeout: "10s", tags: { name, phase },
  });
  if (phase !== "steady") return;
  const accepted = result.status === (method === "POST" ? 201 : 200);
  const rateLimited = result.status === 429;
  counters.attempts.add(1);
  counters.success.add(accepted ? 1 : 0);
  counters.rejected.add(rateLimited ? 1 : 0);
  counters.errors.add(!accepted && !rateLimited);
  latency.add(result.timings.duration);
  counts[name].add(1);
  endpointTrends[name].add(result.timings.duration);
}

export function handleSummary(data) {
  return { [fixture.summaryPath]: JSON.stringify(data, null, 2) + "\n" };
}
