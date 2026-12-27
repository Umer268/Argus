import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { parseEnv } from "node:util";

const envFile = ".env.smoke";
const config = parseEnv(readFileSync(envFile, "utf8"));
assert.equal(config.POSTGRES_DB, "argus_smoke");
const project = "argus-smoke";
const composeArgs = ["compose", "--env-file", envFile, "-f", "compose.production.yml",
  "-f", "deploy/smoke/compose.smoke.yml", "-p", project, "--profile", "email"];
const docker = (...args) => execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const compose = (...args) => docker(...composeArgs, ...args);
const origin = "http://127.0.0.1:" + config.NGINX_HOST_PORT;
const backend = ["api", "scheduler", "outbox-publisher", "monitor-worker", "notification-worker"];

async function awaitCondition(label, action, timeout = 60_000) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try {
      if (await action()) return;
      lastError = undefined;
    } catch (error) {
      // Dependencies can be unavailable during recovery. Keep diagnostics free of request data.
      lastError = error.code ?? error.name;
    }
    await delay(1_000);
  }
  throw new Error("Timed out waiting for " + label + (lastError ? " (" + lastError + ")" : ""));
}

const request = (path, options) => fetch(origin + path, { ...options, signal: AbortSignal.timeout(4_000) });
const health = async () => (await request("/health/ready")).ok;
for (const service of ["postgres", "redis", ...backend]) {
  const id = compose("ps", "-q", service);
  assert.ok(id, service + " is running");
  assert.deepEqual(JSON.parse(docker("inspect", "--format", "{{json .HostConfig.PortBindings}}", id)) ?? {}, {});
}
const proxy = compose("ps", "-q", "nginx");
const proxyPorts = JSON.parse(docker("inspect", "--format", "{{json .HostConfig.PortBindings}}", proxy));
assert.deepEqual(proxyPorts, { "8080/tcp": [{ HostIp: "127.0.0.1", HostPort: config.NGINX_HOST_PORT }] });
assert.equal((await request("/health/live")).status, 200);
await awaitCondition("initial readiness", health);
const index = await request("/");
assert.equal(index.status, 200);
assert.match(index.headers.get("content-type"), /^text\/html/);
assert.equal(index.headers.get("cache-control"), "no-cache");
const html = await index.text();
assert.match(html, /<title>Argus/);
for (const route of ["/app/dashboard", "/app/settings", "/app/monitors", "/signin"]) {
  const page = await request(route);
  assert.equal(page.status, 200, route);
  assert.equal(page.headers.get("cache-control"), "no-cache");
  assert.equal(await page.text(), html);
}
const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)];
assert.ok(assets.length >= 2);
for (const [, path] of assets) {
  const asset = await request(path);
  assert.equal(asset.status, 200);
  assert.match(asset.headers.get("cache-control"), /max-age=31536000, immutable/);
  assert.equal(asset.headers.get("x-content-type-options"), "nosniff");
}
assert.equal((await request("/assets/missing.js")).status, 404);
const missing = await request("/api/v1/missing");
assert.equal(missing.status, 404);
assert.deepEqual(await missing.json(), { error: "not_found" });
assert.equal((await request("/api/missing")).status, 404);
console.log("React entry point, direct routes, asset caching and API boundaries passed.");
assert.equal((await request("/api/v1/monitors")).status, 401);
const tooLarge = await request("/api/v1/auth/login", {
  method: "POST", headers: { Origin: config.FRONTEND_ORIGIN, "Content-Type": "application/json" },
  body: JSON.stringify({ filler: "a".repeat(102_401) }),
});
assert.equal(tooLarge.status, 413);
console.log("Proxy paths, loopback binding, readiness and body limit passed.");

const account = JSON.parse(compose("exec", "-T", "api", "node", "seed-user.mjs"));
const login = await request("/api/v1/auth/login", {
  method: "POST", headers: { Origin: config.FRONTEND_ORIGIN, "Content-Type": "application/json", "X-Forwarded-For": "203.0.113.7" },
  body: JSON.stringify(account),
});
assert.equal(login.status, 200);
const { accessToken } = await login.json();
assert.ok(accessToken);
const headers = { Authorization: "Bearer " + accessToken, "Content-Type": "application/json" };
async function api(path, status = 200, method = "GET", body) {
  const response = await request("/api/v1" + path, { method, headers, body: body && JSON.stringify(body) });
  assert.equal(response.status, status, path);
  return response.json();
}
const monitor = await api("/monitors", 201, "POST", {
  name: "Argus smoke pipeline", url: "https://93.184.216.34/smoke/" + randomUUID(), interval_seconds: 30,
  failure_threshold: 1, recovery_threshold: 1,
});
const checkHistory = () => api("/monitors/" + monitor.id + "/checks");
const notices = () => api("/notifications?monitor_id=" + monitor.id);
await awaitCondition("failed and successful checks plus both accepted mock notifications", async () => {
  const { items: checks } = await checkHistory();
  const { items: notifications } = await notices();
  return checks.some((check) => check.status_code === 503 && !check.is_success) &&
    checks.some((check) => check.status_code === 200 && check.is_success) &&
    ["OPENED", "RESOLVED"].every((event_type) => notifications.some((notice) => notice.event_type === event_type && notice.status === "SENT"));
}, 120_000);
const { items: delivered } = await notices();
assert.equal(delivered.filter((notice) => notice.status === "SENT").length, 2);
const dashboard = await api("/dashboard/overview?range=24h");
assert.ok(dashboard.recent_incidents.some(incident =>
  incident.monitor_id === monitor.id && incident.resolution_reason === "RECOVERED"));
const analytics = await api("/monitors/" + monitor.id + "/analytics?range=24h");
assert.ok(analytics.summary.failed_checks >= 1 && analytics.summary.successful_checks >= 1);
console.log("Scheduler, outbox, monitor checks, incident opening/recovery and mocked Resend acceptance passed.");

const dryRun = compose("run", "--rm", "--no-deps", "retention", "node", "scheduler/dist/retention.js", "--dry-run");
const dryResult = dryRun.split(/\r?\n/).map((line) => {
  try { return JSON.parse(line); } catch { return undefined; }
}).find((event) => event?.status === "dry_run");
assert.ok(dryResult);
assert.equal(dryResult.rawCutoff, new Date(Date.now() - 7 * 86400_000).toISOString().slice(0, 10));
assert.equal(dryResult.aggregateCutoff, new Date(Date.now() - 90 * 86400_000).toISOString().slice(0, 10));
assert.equal(dryResult.rawDeleted, 0);

const before = (await checkHistory()).items;
const key = "argus:smoke:persistence";
assert.equal(compose("exec", "-T", "redis", "redis-cli", "SET", key, monitor.id), "OK");
compose("restart", "postgres", "redis");
await awaitCondition("readiness after database and Redis restart", health);
compose("up", "-d", "--no-deps", "--force-recreate", "--wait", "postgres", "redis");
await awaitCondition("readiness after database and Redis recreation", health);
assert.equal(compose("exec", "-T", "redis", "redis-cli", "GET", key), monitor.id);
const after = (await checkHistory()).items;
assert.ok(before.every((check) => after.some(({ id }) => id === check.id)));
await awaitCondition("a new successful check after dependency recreation", async () => {
  const { items } = await checkHistory();
  return items.some((check) => check.is_success && !before.some(({ id }) => id === check.id));
}, 90_000);
assert.equal(compose("exec", "-T", "redis", "redis-cli", "DEL", key), "1");
console.log("Retention preview, dependency restart, recovery, and PostgreSQL and Redis persistence passed.");
