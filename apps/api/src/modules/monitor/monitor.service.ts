import {
  createMonitorWithState,
  findMonitorById,
  findMonitorState,
  listMonitorsByUser,
  lockMonitorById,
  resetMonitorState,
  setMonitorActive,
  softDeleteMonitor,
  updateMonitorConfig,
  withTransaction,
  type Monitor,
  type MonitorState,
  type MonitorWithState,
} from "@argus/database";
import { MonitorNotFoundError } from "./monitor.errors.js";
import type { CreateMonitorBody, ListMonitorsQuery, UpdateMonitorBody } from "./monitor.schemas.js";

type DatabasePool = Parameters<typeof withTransaction>[0];

function requireMonitor<T extends Monitor>(monitor: T | null): T {
  if (monitor === null) {
    throw new MonitorNotFoundError();
  }
  return monitor;
}

export function createMonitor(
  pool: DatabasePool,
  userId: string,
  input: CreateMonitorBody,
): Promise<Monitor & { state: MonitorState }> {
  return createMonitorWithState(pool, userId, input);
}

export async function getMonitor(
  db: Parameters<typeof findMonitorById>[0],
  userId: string,
  monitorId: string,
): Promise<MonitorWithState> {
  return requireMonitor(await findMonitorById(db, userId, monitorId));
}

export function getMonitors(
  db: Parameters<typeof listMonitorsByUser>[0],
  userId: string,
  options: ListMonitorsQuery,
): Promise<MonitorWithState[]> {
  return listMonitorsByUser(db, userId, options);
}

export async function updateMonitor(
  pool: DatabasePool,
  userId: string,
  monitorId: string,
  input: UpdateMonitorBody,
): Promise<MonitorWithState> {
  return withTransaction(pool, async (client) => {
    const previous = requireMonitor(await lockMonitorById(client, userId, monitorId));
    const monitor = requireMonitor(await updateMonitorConfig(client, userId, monitorId, input));
    const state = monitor.config_version !== previous.config_version
      ? await resetMonitorState(client, monitorId, { clearMeasurements: true })
      : await findMonitorState(client, monitorId);
    return { ...monitor, state };
  });
}

async function changeMonitorActivation(
  pool: DatabasePool,
  userId: string,
  monitorId: string,
  isActive: boolean,
): Promise<MonitorWithState> {
  return withTransaction(pool, async (client) => {
    const previous = requireMonitor(await lockMonitorById(client, userId, monitorId));
    const changed = previous.is_active !== isActive;
    const monitor = changed
      ? requireMonitor(await setMonitorActive(client, userId, monitorId, isActive))
      : previous;
    const state = changed && isActive
      ? await resetMonitorState(client, monitorId, { clearMeasurements: false })
      : await findMonitorState(client, monitorId);
    return { ...monitor, state };
  });
}

export function pauseMonitor(pool: DatabasePool, userId: string, monitorId: string): Promise<MonitorWithState> {
  return changeMonitorActivation(pool, userId, monitorId, false);
}

export function resumeMonitor(pool: DatabasePool, userId: string, monitorId: string): Promise<MonitorWithState> {
  return changeMonitorActivation(pool, userId, monitorId, true);
}

export async function deleteMonitor(db: Parameters<typeof softDeleteMonitor>[0], userId: string, monitorId: string): Promise<void> {
  if (!(await softDeleteMonitor(db, userId, monitorId))) {
    throw new MonitorNotFoundError();
  }
}
