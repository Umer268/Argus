import type { OutboxEvent } from "@argus/database";
import {
  CHECK_SCHEDULED,
  INCIDENT_OPENED,
  INCIDENT_RESOLVED,
  checkScheduledJobSchema,
  incidentNotificationJobSchema,
  type createMonitoringQueue,
  type createNotificationQueue,
} from "@argus/queue";

export type PublishableEvent = Pick<OutboxEvent, "id" | "event_type" | "payload">;
export type PublicationResult = "enqueued" | "invalid_payload" | "unsupported_event_type";

export interface PublisherQueues {
  monitoring: Pick<ReturnType<typeof createMonitoringQueue>, "add">;
  notification: Pick<ReturnType<typeof createNotificationQueue>, "add">;
}

export async function routeOutboxEvent(event: PublishableEvent, queues: PublisherQueues): Promise<PublicationResult> {
  const jobOptions = { jobId: event.id };
  switch (event.event_type) {
    case CHECK_SCHEDULED: {
      const payload = checkScheduledJobSchema.safeParse(event.payload);
      if (!payload.success) return "invalid_payload";
      await queues.monitoring.add(CHECK_SCHEDULED, payload.data, jobOptions);
      return "enqueued";
    }
    case INCIDENT_OPENED:
    case INCIDENT_RESOLVED: {
      const payload = incidentNotificationJobSchema.safeParse(event.payload);
      if (!payload.success) return "invalid_payload";
      await queues.notification.add(event.event_type, payload.data, jobOptions);
      return "enqueued";
    }
    default:
      return "unsupported_event_type";
  }
}
