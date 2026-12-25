import type { MonitorWithState } from "@argus/database";
import type { Request, RequestHandler, Response } from "express";
import { sendUnauthorized } from "../../middleware/auth.middleware.js";
import type {
  CreateMonitorBody,
  ListMonitorsQuery,
  MonitorIdParams,
  UpdateMonitorBody,
} from "./monitor.schemas.js";
import {
  createMonitor,
  deleteMonitor,
  getMonitor,
  getMonitors,
  pauseMonitor,
  resumeMonitor,
  updateMonitor,
} from "./monitor.service.js";

type MonitorParamsLocals = { params: MonitorIdParams };
type MonitorQueryLocals = { query: ListMonitorsQuery };

function serializeMonitor(monitor: MonitorWithState) {
  const { state } = monitor;
  return {
    id: monitor.id,
    user_id: monitor.user_id,
    name: monitor.name,
    url: monitor.url,
    method: monitor.method,
    interval_seconds: monitor.interval_seconds,
    timeout_ms: monitor.timeout_ms,
    expected_status: monitor.expected_status,
    failure_threshold: monitor.failure_threshold,
    recovery_threshold: monitor.recovery_threshold,
    is_active: monitor.is_active,
    next_check_at: monitor.next_check_at.toISOString(),
    created_at: monitor.created_at.toISOString(),
    updated_at: monitor.updated_at.toISOString(),
    state: state === null ? null : {
      monitor_id: state.monitor_id,
      status: state.status,
      consecutive_failures: state.consecutive_failures,
      consecutive_successes: state.consecutive_successes,
      last_response_time_ms: state.last_response_time_ms,
      last_status_code: state.last_status_code,
      last_processed_at: state.last_processed_at?.toISOString() ?? null,
      last_checked_at: state.last_checked_at?.toISOString() ?? null,
      updated_at: state.updated_at.toISOString(),
    },
  };
}

function withAuthenticatedUser<Body = unknown, Locals extends Record<string, unknown> = Record<string, unknown>>(
  handler: (
    userId: string,
    request: Request<Request["params"], unknown, Body>,
    response: Response<unknown, Locals>,
  ) => Promise<void>,
): RequestHandler<Request["params"], unknown, Body, Request["query"], Locals> {
  return async (request, response) => {
    if (!request.auth) {
      sendUnauthorized(response);
      return;
    }

    await handler(request.auth.userId, request, response);
  };
}

export function createMonitorController(db: Parameters<typeof createMonitor>[0], limit: number) {
  return {
    createMonitor: withAuthenticatedUser<CreateMonitorBody>(async (userId, request, response) => {
      const monitor = await createMonitor(db, userId, request.body, limit);
      response.status(201).json(serializeMonitor(monitor));
    }),
    getMonitors: withAuthenticatedUser<unknown, MonitorQueryLocals>(async (userId, _request, response) => {
      const { limit, offset } = response.locals.query;
      const monitors = await getMonitors(db, userId, { limit, offset });
      response.status(200).json({ items: monitors.map(serializeMonitor), limit, offset });
    }),
    getMonitor: withAuthenticatedUser<unknown, MonitorParamsLocals>(async (userId, _request, response) => {
      const monitor = await getMonitor(db, userId, response.locals.params.monitorId);
      response.status(200).json(serializeMonitor(monitor));
    }),
    updateMonitor: withAuthenticatedUser<UpdateMonitorBody, MonitorParamsLocals>(async (userId, request, response) => {
      const monitor = await updateMonitor(db, userId, response.locals.params.monitorId, request.body);
      response.status(200).json(serializeMonitor(monitor));
    }),
    pauseMonitor: withAuthenticatedUser<unknown, MonitorParamsLocals>(async (userId, _request, response) => {
      const monitor = await pauseMonitor(db, userId, response.locals.params.monitorId);
      response.status(200).json(serializeMonitor(monitor));
    }),
    resumeMonitor: withAuthenticatedUser<unknown, MonitorParamsLocals>(async (userId, _request, response) => {
      const monitor = await resumeMonitor(db, userId, response.locals.params.monitorId);
      response.status(200).json(serializeMonitor(monitor));
    }),
    deleteMonitor: withAuthenticatedUser<unknown, MonitorParamsLocals>(async (userId, _request, response) => {
      await deleteMonitor(db, userId, response.locals.params.monitorId);
      response.status(204).end();
    }),
  };
}
