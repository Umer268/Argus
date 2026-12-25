import { findMonitorCheckBySlot, findMonitorForCheck, isMonitorCheckArchived, type createDatabasePool } from "@argus/database";
import type { createLogger } from "@argus/logger";
import { CHECK_SCHEDULED, UnrecoverableError, checkScheduledJobSchema, outboxJobIdSchema, type CheckScheduledJob } from "@argus/queue";
import { executeHttpCheck } from "./http/http.executor.js";
import { storeMonitorResult } from "./monitor-result.service.js";

type DatabasePool = ReturnType<typeof createDatabasePool>;
type MonitorLogger = Pick<ReturnType<typeof createLogger>, "info" | "warn" | "error">;

interface MonitoringJob {
  id?: string;
  name: string;
  data: unknown;
}

interface ProcessorOptions {
  db: DatabasePool;
  workerId: string;
  logger: MonitorLogger;
  shutdownSignal: AbortSignal;
  execute?: typeof executeHttpCheck;
}

function checkInterrupted(signal: AbortSignal): void {
  if (signal.aborted) throw new Error("Monitoring job interrupted");
}

async function loadMonitor(db: DatabasePool, { monitorId, configVersion, scheduledAt }: CheckScheduledJob) {
  if (await isMonitorCheckArchived(db, scheduledAt)) return { status: "archived" } as const;
  const monitor = await findMonitorForCheck(db, monitorId);
  if (!monitor) return { status: "missing" } as const;
  if (!monitor.is_active || monitor.deleted_at !== null) return { status: "inactive" } as const;
  if (monitor.config_version !== configVersion) return { status: "obsolete" } as const;
  if (await findMonitorCheckBySlot(db, monitorId, scheduledAt)) return { status: "duplicate" } as const;
  return { status: "ready", monitor } as const;
}

export function createMonitorProcessor({ db, workerId, logger, shutdownSignal, execute = executeHttpCheck }: ProcessorOptions) {
  return async (job: MonitoringJob, _token?: string, jobSignal?: AbortSignal) => {
    const signal = jobSignal ? AbortSignal.any([shutdownSignal, jobSignal]) : shutdownSignal;
    checkInterrupted(signal);
    const id = outboxJobIdSchema.safeParse(job.id);
    const payload = checkScheduledJobSchema.safeParse(job.data);
    if (job.name !== CHECK_SCHEDULED || !id.success || !payload.success) {
      throw new UnrecoverableError("Invalid monitoring job");
    }
    const { monitorId } = payload.data;
    const context = { jobId: id.data, monitorId };

    let loaded: Awaited<ReturnType<typeof loadMonitor>>;
    try {
      loaded = await loadMonitor(db, payload.data);
    } catch {
      checkInterrupted(signal);
      logger.error("Monitoring database lookup failed", context);
      throw new Error("Monitoring database lookup failed");
    }
    checkInterrupted(signal);
    if (loaded.status !== "ready") {
      logger.info("Monitoring job skipped", { ...context, reason: loaded.status });
      return { status: loaded.status };
    }

    let result: Awaited<ReturnType<typeof executeHttpCheck>>;
    const { url, method, timeout_ms: timeoutMs, expected_status: expectedStatus } = loaded.monitor;
    try {
      result = await execute({ url, method, timeoutMs, expectedStatus, signal });
    } catch {
      checkInterrupted(signal);
      throw new Error("Monitoring executor failed");
    }
    checkInterrupted(signal);
    if (result.kind === "cancelled") throw new Error("Monitoring job interrupted");
    if (result.kind === "rejected") {
      logger.warn("Monitoring target rejected by policy", { ...context, reason: result.reason });
      return { status: "rejected" } as const;
    }

    let status: Awaited<ReturnType<typeof storeMonitorResult>>;
    try {
      status = await storeMonitorResult(db, { ...payload.data, outboxEventId: id.data, workerId, result }, signal);
    } catch {
      checkInterrupted(signal);
      logger.error("Monitor check persistence failed", context);
      throw new Error("Monitor check database persistence failed");
    }
    checkInterrupted(signal);
    if (status === "duplicate" || status === "missing" || status === "archived") {
      logger.info("Monitor check insert skipped", { ...context, reason: status });
    }
    return { status };
  };
}
