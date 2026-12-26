import { Queue, Worker, createNodeRedisClient, type IRedisClient, type Processor } from "bullmq";
import { createClient } from "redis";
import { z } from "zod";

export const MONITORING_QUEUE = "monitoring";
export const NOTIFICATION_QUEUE = "notification";
export const QUEUE_PREFIX = "argus";

export const CHECK_SCHEDULED = "CHECK_SCHEDULED";
export const INCIDENT_OPENED = "INCIDENT_OPENED";
export const INCIDENT_RESOLVED = "INCIDENT_RESOLVED";
export { DelayedError, UnrecoverableError } from "bullmq";

export const outboxJobIdSchema = z.uuid();
export const checkScheduledJobSchema = z.object({
  monitorId: z.uuid(),
  scheduledAt: z.iso.datetime().regex(/^(?!0000)\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/,
    "Expected a UTC scheduled slot with at most six fractional digits"),
  configVersion: z.number().int().positive(),
});
export const incidentNotificationJobSchema = z.object({ incidentId: z.uuid(), notificationId: z.uuid() });

export type CheckScheduledJob = z.infer<typeof checkScheduledJobSchema>;
export type IncidentNotificationJob = z.infer<typeof incidentNotificationJobSchema>;
export type IncidentNotificationJobName = typeof INCIDENT_OPENED | typeof INCIDENT_RESOLVED;

const connectTimeoutMs = 5_000;

export function createProducerRedisConnection(url: string, commandTimeoutMs = 5_000) {
  return createClient({
    url,
    disableOfflineQueue: true,
    socket: { connectTimeout: connectTimeoutMs, reconnectStrategy: false },
    commandOptions: { timeout: commandTimeoutMs, rejectInFlight: true },
  });
}

type ProducerRedisConnection = ReturnType<typeof createProducerRedisConnection>;

export async function connectProducerRedis(client: ProducerRedisConnection): Promise<void> {
  if (client.isReady) return;
  const deadline = setTimeout(() => {
    if (client.isOpen) client.destroy();
  }, connectTimeoutMs);
  try {
    await client.connect();
  } finally {
    clearTimeout(deadline);
  }
}

export async function checkProducerRedisReady(client: ProducerRedisConnection): Promise<void> {
  if (!client.isReady) throw new Error("Redis producer is unavailable");
  try {
    await client.ping();
  } catch (error) {
    if (client.isOpen) client.destroy();
    throw error;
  }
}

export function createQueueConnection(client: ProducerRedisConnection): IRedisClient {
  if (!client.isReady) throw new Error("Redis producer must be connected before creating queues");
  const connection = createNodeRedisClient(client);
  // The raw client also receives connection errors when no queue is listening on the adapter.
  connection.on("error", () => {});
  return connection;
}

export function createWorkerRedisConnection(url: string, onError: () => void): IRedisClient {
  const client = createClient({ url, socket: { connectTimeout: connectTimeoutMs } });
  const connection = createNodeRedisClient(client);
  connection.on("error", onError);
  return connection;
}

const producerQueueOptions = {
  skipWaitingForReady: true,
  defaultJobOptions: { removeOnComplete: false, removeOnFail: false },
};

export function createMonitoringQueue(connection: IRedisClient, prefix = QUEUE_PREFIX) {
  return new Queue<CheckScheduledJob, unknown, typeof CHECK_SCHEDULED>(MONITORING_QUEUE, {
    ...producerQueueOptions, connection, prefix,
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: "exponential", delay: 5_000 },
      removeOnComplete: { age: 24 * 60 * 60, count: 50_000 },
      removeOnFail: { age: 7 * 24 * 60 * 60, count: 50_000 },
    },
  });
}

export function createNotificationQueue(connection: IRedisClient, prefix = QUEUE_PREFIX) {
  return new Queue<IncidentNotificationJob, unknown, IncidentNotificationJobName>(NOTIFICATION_QUEUE, {
    ...producerQueueOptions, connection, prefix,
    defaultJobOptions: {
      ...producerQueueOptions.defaultJobOptions,
      // PostgreSQL retains notification outcomes and gates any replay after Redis evicts a completed job.
      removeOnComplete: { age: 30 * 24 * 60 * 60 },
      // Delivery retries are scheduled by the worker. BullMQ retries recover infrastructure failures.
      attempts: 5,
      backoff: { type: "exponential", delay: 5_000 },
    },
  });
}

export interface NotificationWorkerOptions extends MonitoringWorkerOptions {
  rateLimitMax: number;
  rateLimitDurationMs: number;
  maxStalledCount: number;
}

export function createNotificationWorker<Result>(
  connection: IRedisClient,
  processor: Processor<unknown, Result>,
  { name, concurrency, lockDuration, stalledInterval, prefix = QUEUE_PREFIX, rateLimitMax, rateLimitDurationMs,
    maxStalledCount }: NotificationWorkerOptions,
) {
  return new Worker<unknown, Result>(NOTIFICATION_QUEUE, processor, {
    connection, name, concurrency, lockDuration, stalledInterval, prefix, maxStalledCount,
    lockRenewTime: Math.floor(lockDuration / 2),
    limiter: { max: rateLimitMax, duration: rateLimitDurationMs },
    autorun: false,
  });
}

export interface MonitoringWorkerOptions {
  name: string;
  concurrency: number;
  lockDuration: number;
  stalledInterval: number;
  prefix?: string;
}

export function createMonitoringWorker<Result>(
  connection: IRedisClient,
  processor: Processor<unknown, Result>,
  { name, concurrency, lockDuration, stalledInterval, prefix = QUEUE_PREFIX }: MonitoringWorkerOptions,
) {
  return new Worker<unknown, Result>(MONITORING_QUEUE, processor, {
    connection, name, concurrency, lockDuration, stalledInterval, prefix,
    lockRenewTime: Math.floor(lockDuration / 2),
    maxStalledCount: 1,
    autorun: false,
  });
}
