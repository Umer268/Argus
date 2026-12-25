import express from "express";
import supertest from "supertest";
import { expect, test, vi } from "vitest";
import { createHealthRoutes } from "../../src/modules/health/health.routes.js";

test("readiness bounds stalled checks and coalesces probes until dependencies recover", async () => {
  let resolve!: () => void;
  const stalled = new Promise<void>((done) => { resolve = done; });
  const check = vi.fn().mockReturnValueOnce(stalled).mockResolvedValue(undefined);
  const app = express().use(createHealthRoutes([check], () => false, 25));
  try {
    const probes = await Promise.all([supertest(app).get("/health/ready"), supertest(app).get("/health/ready")]);
    expect(probes.map(({ status }) => status)).toEqual([503, 503]);
    await supertest(app).get("/health/ready").expect(503, { status: "unavailable" });
    expect(check).toHaveBeenCalledOnce();
  } finally {
    resolve();
  }
  await supertest(app).get("/health/ready").expect(200, { status: "ready" });
});
