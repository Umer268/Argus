import {
  ArchivedMonitorCheckError,
  createIncident,
  createNotification,
  findUserById,
  insertMonitorCheck,
  insertOutboxEvent,
  lockMonitorForCheck,
  lockMonitorStateForCheck,
  resolveIncident,
  updateMonitorStateForCheck,
  withTransaction,
  type Incident,
  type Monitor,
  type NotificationEventType,
} from "@argus/database";
import { INCIDENT_OPENED, INCIDENT_RESOLVED, type CheckScheduledJob } from "@argus/queue";
import { evaluateMonitorHealth } from "./health/health-state.machine.js";
import type { HttpCheckResult } from "./http/http.types.js";

type DatabasePool = Parameters<typeof withTransaction>[0];
type CompletedCheck = Extract<HttpCheckResult, { kind: "success" | "failed" }>;

interface CompletedMeasurement extends CheckScheduledJob {
  outboxEventId: string;
  workerId: string;
  result: CompletedCheck;
}

async function createIncidentNotification(
  client: Parameters<typeof createNotification>[0],
  monitor: Pick<Monitor, "user_id" | "name" | "url">,
  incident: Incident,
  eventType: NotificationEventType,
  failure?: Extract<CompletedCheck, { kind: "failed" }>,
): Promise<void> {
  const owner = await findUserById(client, monitor.user_id);
  if (!owner) throw new Error("Cannot create a notification without a monitor owner");
  const endpoint = failure && URL.canParse(monitor.url) ? new URL(monitor.url) : undefined;
  const origin = endpoint && (endpoint.protocol === "https:" || endpoint.protocol === "http:") ? endpoint.origin : undefined;

  const notification = await createNotification(client, {
    incident_id: incident.id,
    event_type: eventType,
    recipient: owner.email,
    template_data: {
      monitorId: incident.monitor_id,
      monitorName: monitor.name,
      endpointOrigin: origin,
      httpStatus: failure?.statusCode ?? undefined,
      startedAt: incident.started_at.toISOString(),
      detectedAt: incident.detected_at.toISOString(),
      resolvedAt: incident.resolved_at?.toISOString() ?? null,
      failureReason: failure?.errorType,
    },
  });
  await insertOutboxEvent(client, {
    event_type: eventType === "OPENED" ? INCIDENT_OPENED : INCIDENT_RESOLVED,
    deduplication_key: notification.id,
    payload: { incidentId: incident.id, notificationId: notification.id },
  });
}

export async function storeMonitorResult(
  db: DatabasePool,
  measurement: CompletedMeasurement,
  signal: AbortSignal,
): Promise<"stored" | "historical" | "duplicate" | "missing" | "archived"> {
  const { monitorId, scheduledAt, configVersion, outboxEventId, workerId, result } = measurement;
  signal.throwIfAborted();
  return withTransaction(db, async (client) => {
    const monitor = await lockMonitorForCheck(client, monitorId);
    signal.throwIfAborted();
    if (!monitor) return "missing";

    const inserted = await insertMonitorCheck(client, {
      monitor_id: monitorId,
      scheduled_at: scheduledAt,
      config_version: configVersion,
      outbox_event_id: outboxEventId,
      worker_id: workerId,
      started_at: result.startedAt,
      completed_at: result.completedAt,
      response_time_ms: result.responseTimeMs,
      status_code: result.statusCode,
      response_size_bytes: result.responseSizeBytes,
      is_success: result.isSuccess,
      error_type: result.errorType,
    });
    signal.throwIfAborted();
    if (inserted.status === "already_exists") return "duplicate";
    if (!monitor.is_active || monitor.deleted_at !== null || monitor.config_version !== configVersion) return "historical";

    const slot = inserted.check.scheduled_at;
    const state = await lockMonitorStateForCheck(client, monitorId, slot);
    signal.throwIfAborted();
    if (!state) throw new Error("Cannot apply check to missing monitor state");
    if (!state.accepts_check) return "historical";

    const health = evaluateMonitorHealth({
      status: state.status,
      consecutiveFailures: state.consecutive_failures,
      consecutiveSuccesses: state.consecutive_successes,
      isSuccess: result.isSuccess,
      failureThreshold: monitor.failure_threshold,
      recoveryThreshold: monitor.recovery_threshold,
    });
    const previousStreakStart = state.consecutive_failures > 0 ? state.failure_streak_started_at : null;
    const streakStartedAt = result.isSuccess ? null : previousStreakStart ?? slot;
    await updateMonitorStateForCheck(client, monitorId, {
      status: health.nextStatus,
      consecutive_failures: health.consecutiveFailures,
      consecutive_successes: health.consecutiveSuccesses,
      last_response_time_ms: inserted.check.response_time_ms,
      last_status_code: inserted.check.status_code,
      last_processed_at: slot,
      last_checked_at: inserted.check.completed_at,
      failure_streak_started_at: streakStartedAt,
    });
    signal.throwIfAborted();

    if (health.transitionIntent === INCIDENT_OPENED) {
      if (result.isSuccess || streakStartedAt === null) throw new Error("Incident opening requires a failure streak");
      const incident = await createIncident(client, {
        monitor_id: monitorId,
        config_version: monitor.config_version,
        started_at: streakStartedAt,
        failure_reason: result.errorType,
      });
      if (incident.status === "conflict") throw new Error("Cannot open a second active incident");
      await createIncidentNotification(client, monitor, incident.incident, "OPENED", result);
    } else if (health.transitionIntent === INCIDENT_RESOLVED) {
      const incident = await resolveIncident(client, monitorId, "RECOVERED");
      if (!incident) throw new Error("Cannot recover a monitor without an active incident");
      await createIncidentNotification(client, monitor, incident, "RESOLVED");
    }

    signal.throwIfAborted();
    return "stored" as const;
  }).catch((error: unknown) => {
    if (error instanceof ArchivedMonitorCheckError) return "archived" as const;
    throw error;
  });
}
