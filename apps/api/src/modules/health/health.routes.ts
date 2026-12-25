import { Router } from "express";

export function createHealthRoutes(
  checks: ReadonlyArray<() => Promise<unknown>>,
  shuttingDown: () => boolean,
  timeoutMs = 1_000,
) {
  const router = Router();
  let checking: Promise<boolean> | undefined;

  function checkDependencies(): Promise<boolean> {
    if (checking) return checking;
    checking = new Promise<boolean>((resolve) => {
      const timeout = setTimeout(() => resolve(false), timeoutMs);
      void Promise.allSettled(checks.map((check) => Promise.resolve().then(check))).then((results) => {
        clearTimeout(timeout);
        checking = undefined;
        resolve(results.every(({ status }) => status === "fulfilled"));
      });
    });
    return checking;
  }

  router.get(["/health", "/health/live"], (_request, response) => {
    response.set("Cache-Control", "no-store").status(200).json({
      service: "api", status: "ok", timestamp: new Date().toISOString(),
    });
  });
  router.get("/health/ready", async (_request, response) => {
    const ready = !shuttingDown() && await checkDependencies() && !shuttingDown();
    response.set("Cache-Control", "no-store").status(ready ? 200 : 503)
      .json({ status: ready ? "ready" : "unavailable" });
  });

  return router;
}
