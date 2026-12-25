import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { writeFile, rm, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createLogger } from "../packages/logger/dist/index.js";

const script = fileURLToPath(new URL("./api.k6.js", import.meta.url));

async function binary(config) {
  if (config.k6) return resolve(config.k6);
  const folder = fileURLToPath(new URL("./.local/bin/", import.meta.url));
  const executable = process.platform === "win32" ? "k6.exe" : "k6";
  try {
    const entries = await readdir(folder, { withFileTypes: true, recursive: true });
    const match = entries.find((entry) => entry.isFile() && entry.name === executable);
    if (match) return join(match.parentPath, match.name);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return executable;
}

export async function openApi(infra, config) {
  process.env.NODE_ENV = "production";
  process.env.JWT_SECRET = randomBytes(32).toString("base64url");
  process.env.JWT_ACCESS_TOKEN_TTL_SECONDS = "3600";
  process.env.DATABASE_URL = infra.pgUrl;
  process.env.REDIS_URL = infra.redisUrl;
  process.env.EMAIL_DELIVERY_MODE = "disabled";
  process.env.RESEND_API_KEY = "";
  process.env.EMAIL_OTP_SECRET = "";
  process.env.GOOGLE_CLIENT_ID = "";
  process.env.FRONTEND_ORIGIN = "https://benchmark.example.test";
  process.env.TRUST_PROXY_CIDRS = "";
  process.env.MONITORS_PER_USER_LIMIT = "20";

  const [{ createApp }, tokens] = await Promise.all([
    import("../apps/api/dist/app.js"), import("../apps/api/dist/modules/auth/auth.token.js"),
  ]);
  const logger = createLogger("benchmark-api");
  logger.silent = true;
  const pool = infra.pool("api");
  const redis = infra.makeRedis(config.id + ":api:");
  const marker = randomBytes(16).toString("hex");
  const app = createApp(pool, logger, redis);
  const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000, maxHeaderSize: 16 * 1024 }, (request, response) => {
    if (request.method === "GET" && request.url === "/__benchmark/" + marker) {
      response.end(marker);
      return;
    }
    app(request, response);
  });
  async function close() {
    if (server.listening) {
      const stopped = new Promise((resolve) => server.close(resolve));
      server.closeAllConnections();
      await stopped;
    }
    if (redis.isOpen) redis.destroy();
    await pool.end();
  }
  try {
    await redis.connect();
    const listening = once(server, "listening");
    server.listen(0, "127.0.0.1");
    await listening;
    const address = server.address();
    if (!address || typeof address === "string" || address.address !== "127.0.0.1") throw new Error("Benchmark API did not bind to loopback.");
    const base = "http://127.0.0.1:" + address.port;
    if (!(await fetch(base + "/health/ready", { signal: AbortSignal.timeout(3000), redirect: "error" })).ok) {
      throw new Error("Benchmark API is not ready.");
    }
    return { pool, base, marker, close, token: (id) => tokens.generateAccessToken(id, 1) };
  } catch (error) {
    await close();
    throw error;
  }
}

export async function runK6(api, config, seeded, output, signal) {
  const executable = await binary(config);
  const fixturePath = join(output, "temporary-credentials.json");
  const summaryPath = join(output, "k6-summary.json");
  const fixture = {
    base: api.base, marker: api.marker, rate: config.rate, warmup: config.warmup, seconds: config.seconds,
    mix: config.mix, apiP95: config["api-p95-ms"], maxError: config["max-error-percent"], maxDropped: config["max-dropped"],
    summaryPath,
    readers: await Promise.all(seeded.readers.map(async ({ userId, ...row }) => ({ ...row, token: await api.token(userId) }))),
    writers: await Promise.all(seeded.writers.map(async ({ userId, ...row }) => ({ ...row, token: await api.token(userId) }))),
  };
  await writeFile(fixturePath, JSON.stringify(fixture), { mode: 0o600, flag: "wx" });
  let child;
  const stop = () => child?.kill();
  try {
    const env = Object.fromEntries(["PATH", "Path", "SystemRoot", "WINDIR", "TEMP", "TMP", "USERPROFILE", "HOME"]
      .filter((key) => process.env[key]).map((key) => [key, process.env[key]]));
    Object.assign(env, { NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost", ARGUS_BENCHMARK_FIXTURE: fixturePath });
    if (signal.aborted) throw new Error("Benchmark interrupted before k6 launch.");
    child = spawn(executable, ["run", "--quiet", "--no-usage-report", "--out", "json=" + join(output, "k6-events.ndjson"), script],
      { env, stdio: ["ignore", "inherit", "inherit"], windowsHide: true });
    signal.addEventListener("abort", stop, { once: true });
    const [code] = await once(child, "exit");
    return { code, summaryPath };
  } catch (error) {
    if (error.code === "ENOENT") throw new Error("k6 executable not found. Install k6 or specify --k6.");
    throw error;
  } finally {
    signal.removeEventListener("abort", stop);
    await rm(fixturePath, { force: true });
  }
}
