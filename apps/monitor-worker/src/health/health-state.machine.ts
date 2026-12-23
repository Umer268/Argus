import type { MonitorStatus } from "@argus/database";

export interface MonitorHealthInput {
  status: MonitorStatus;
  consecutiveFailures: number;
  consecutiveSuccesses: number;
  isSuccess: boolean;
  failureThreshold: number;
  recoveryThreshold: number;
}

export interface MonitorHealthEvaluation {
  previousStatus: MonitorStatus;
  nextStatus: MonitorStatus;
  consecutiveFailures: number;
  consecutiveSuccesses: number;
  transitionIntent: "NONE" | "INCIDENT_OPENED" | "INCIDENT_RESOLVED";
}

export function evaluateMonitorHealth(input: Readonly<MonitorHealthInput>): MonitorHealthEvaluation {
  const { status, isSuccess, failureThreshold, recoveryThreshold } = input;

  if (isSuccess) {
    const consecutiveSuccesses = input.consecutiveSuccesses + 1;
    const nextStatus = status === "DOWN" && consecutiveSuccesses < recoveryThreshold ? "DOWN" : "UP";
    return {
      previousStatus: status,
      nextStatus,
      consecutiveFailures: 0,
      consecutiveSuccesses,
      transitionIntent: status === "DOWN" && nextStatus === "UP" ? "INCIDENT_RESOLVED" : "NONE",
    };
  }

  const consecutiveFailures = input.consecutiveFailures + 1;
  const nextStatus = status === "DOWN" || consecutiveFailures >= failureThreshold ? "DOWN" : "SUSPECT";
  return {
    previousStatus: status,
    nextStatus,
    consecutiveFailures,
    consecutiveSuccesses: 0,
    transitionIntent: status !== "DOWN" && nextStatus === "DOWN" ? "INCIDENT_OPENED" : "NONE",
  };
}
