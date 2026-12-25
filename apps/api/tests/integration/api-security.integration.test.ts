import { createDatabasePool } from "@argus/database";
import { createClient } from "redis";
import supertest from "supertest";
import { expect, test, vi } from "vitest";
import { authPath, createIntegrationContext, frontendOrigin } from "./setup.js";

const api = createIntegrationContext();

test("sets security headers and exposes CORS only to the configured origin", async () => {
  const response = await supertest(api.app).get("/health/live").expect(200)
    .expect("X-Content-Type-Options", "nosniff").expect("Strict-Transport-Security", /max-age=/)
    .expect("Content-Security-Policy", /frame-ancestors/).expect("X-Request-ID", /^[a-f0-9-]{36}$/);
  expect(response.headers["x-powered-by"]).toBeUndefined();

  await supertest(api.app).options("/api/v1/monitors").set("Origin", frontendOrigin)
    .set("Access-Control-Request-Method", "PATCH").expect(204).expect("Access-Control-Allow-Origin", frontendOrigin);
  const foreign = await supertest(api.app).get("/api/v1/monitors").set("Origin", "https://other.example.test").expect(401);
  expect(foreign.headers["access-control-allow-origin"]).toBeUndefined();

  await supertest(api.app).options(authPath + "/refresh").set("Origin", frontendOrigin)
    .set("Access-Control-Request-Method", "POST").expect(204)
    .expect("Access-Control-Allow-Credentials", "true");
});

test("reports readiness failures without leaking dependency details and stops accepting API requests during drain", async () => {
  const { createApp } = await import("../../src/app.js");
  await supertest(api.app).get("/health/ready").expect(200, { status: "ready" });

  const disconnected = createClient({ url: api.redisUrl });
  const closedPool = createDatabasePool(api.databaseUrl);
  await closedPool.end();
  for (const unavailable of [
    createApp(closedPool, api.logger, api.redis),
    createApp(api.db, api.logger, disconnected),
    createApp(api.db, api.logger, api.redis, () => true),
  ]) {
    await supertest(unavailable).get("/health/ready").expect(503, { status: "unavailable" });
    await supertest(unavailable).get("/health/live").expect(200);
  }
  const draining = createApp(api.db, api.logger, api.redis, () => true);
  await supertest(draining).get("/api/v1/monitors").expect(503, { error: "service_unavailable" });
});

test("logs generated correlation IDs and timing without request contents", async () => {
  const info = vi.spyOn(api.logger, "info");
  const sensitive = "sample-private-data";
  const response = await supertest(api.app).post(authPath + "/login?private=" + sensitive)
    .set("Origin", frontendOrigin).set("X-Request-ID", sensitive)
    .set("Authorization", "Bearer " + sensitive).set("Cookie", "example=" + sensitive)
    .send({ email: "owner@example.test", password: sensitive }).expect(401);
  expect(info).toHaveBeenCalledWith("HTTP request completed", {
    requestId: response.headers["x-request-id"], method: "POST", statusCode: 401, durationMs: expect.any(Number),
  });
  expect(JSON.stringify(info.mock.calls)).not.toContain(sensitive);
});
