import {
  DelayedError,
  INCIDENT_OPENED,
  INCIDENT_RESOLVED,
  UnrecoverableError,
  incidentNotificationJobSchema,
  outboxJobIdSchema,
} from "@argus/queue";
import type { createLogger } from "@argus/logger";
import type { createNotificationService } from "./notification.service.js";

interface NotificationJob {
  id?: string;
  name: string;
  data: unknown;
  moveToDelayed(timestamp: number, token: string): Promise<void>;
}

export function createNotificationProcessor(
  deliver: ReturnType<typeof createNotificationService>,
  logger: Pick<ReturnType<typeof createLogger>, "warn">,
) {
  return async (job: NotificationJob, token?: string) => {
    const jobId = outboxJobIdSchema.safeParse(job.id);
    const payload = incidentNotificationJobSchema.safeParse(job.data);
    if (!jobId.success || !payload.success || (job.name !== INCIDENT_OPENED && job.name !== INCIDENT_RESOLVED)) {
      throw new UnrecoverableError("Invalid notification job");
    }
    if (!token) throw new Error("Notification job lock token is unavailable");

    let result: Awaited<ReturnType<typeof deliver>>;
    try {
      result = await deliver(payload.data, job.name === INCIDENT_OPENED ? "OPENED" : "RESOLVED");
    } catch {
      throw new Error("Notification processing failed");
    }
    if (result.status === "mismatched") throw new UnrecoverableError("Notification identity mismatch");
    if (result.status === "disabled") throw new Error("Notification delivery is disabled");
    if (result.status !== "deferred") return { status: result.status };

    if (result.reason === "persistence_failed") {
      logger.warn("Notification outcome needs recovery", { jobId: jobId.data, notificationId: payload.data.notificationId });
    }
    try {
      await job.moveToDelayed(result.retryAt, token);
    } catch {
      throw new Error("Notification job could not be delayed");
    }
    throw new DelayedError();
  };
}
