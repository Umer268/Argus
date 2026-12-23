import { expect, test } from "vitest";
import {
  evaluateMonitorHealth,
  type MonitorHealthEvaluation,
  type MonitorHealthInput,
} from "../src/health/health-state.machine.js";

const initial: MonitorHealthInput = {
  status: "UNKNOWN",
  consecutiveFailures: 0,
  consecutiveSuccesses: 0,
  isSuccess: false,
  failureThreshold: 3,
  recoveryThreshold: 2,
};

type HealthCase = [
  name: string,
  overrides: Partial<MonitorHealthInput>,
  nextStatus: MonitorHealthEvaluation["nextStatus"],
  consecutiveFailures: number,
  consecutiveSuccesses: number,
  transitionIntent: MonitorHealthEvaluation["transitionIntent"],
];

const healthCases: HealthCase[] = [
  ["UNKNOWN becomes UP on success", { isSuccess: true }, "UP", 0, 1, "NONE"],
  ["UNKNOWN becomes SUSPECT on failure", {}, "SUSPECT", 1, 0, "NONE"],
  ["UNKNOWN becomes DOWN at a failure threshold of one", { failureThreshold: 1 }, "DOWN", 1, 0, "INCIDENT_OPENED"],
  ["UP becomes SUSPECT on failure", { status: "UP", consecutiveSuccesses: 4 }, "SUSPECT", 1, 0, "NONE"],
  ["SUSPECT returns to UP on success", { status: "SUSPECT", consecutiveFailures: 2, isSuccess: true }, "UP", 0, 1, "NONE"],
  ["SUSPECT stays SUSPECT below the threshold", { status: "SUSPECT", consecutiveFailures: 1 }, "SUSPECT", 2, 0, "NONE"],
  ["SUSPECT becomes DOWN at the failure threshold", { status: "SUSPECT", consecutiveFailures: 2 }, "DOWN", 3, 0, "INCIDENT_OPENED"],
  ["DOWN stays DOWN on further failures", { status: "DOWN", consecutiveFailures: 3 }, "DOWN", 4, 0, "NONE"],
  ["DOWN stays DOWN below the recovery threshold", { status: "DOWN", consecutiveFailures: 3, isSuccess: true }, "DOWN", 0, 1, "NONE"],
  ["DOWN becomes UP at the recovery threshold", { status: "DOWN", consecutiveSuccesses: 1, isSuccess: true }, "UP", 0, 2, "INCIDENT_RESOLVED"],
  ["DOWN becomes UP at a recovery threshold of one", { status: "DOWN", isSuccess: true, recoveryThreshold: 1 }, "UP", 0, 1, "INCIDENT_RESOLVED"],
  ["UP stays UP on further successes", { status: "UP", consecutiveSuccesses: 2, isSuccess: true }, "UP", 0, 3, "NONE"],
];

test.each(healthCases)("%s", (_name, overrides, nextStatus, consecutiveFailures, consecutiveSuccesses, transitionIntent) => {
  const input = Object.freeze({ ...initial, ...overrides });
  expect(evaluateMonitorHealth(input)).toEqual({
    previousStatus: input.status, nextStatus, consecutiveFailures, consecutiveSuccesses, transitionIntent,
  });
});

const runChecks = (results: boolean[], overrides: Partial<MonitorHealthInput> = {}) => {
  let input = { ...initial, ...overrides };
  return results.map((isSuccess) => {
    const result = evaluateMonitorHealth({ ...input, isSuccess });
    input = {
      ...input, status: result.nextStatus, consecutiveFailures: result.consecutiveFailures,
      consecutiveSuccesses: result.consecutiveSuccesses,
    };
    return [result.nextStatus, result.consecutiveFailures, result.consecutiveSuccesses, result.transitionIntent];
  });
};

test("interrupting a failure streak starts a new streak before opening an incident", () => {
  expect(runChecks([false, true, false, false, false, false], { failureThreshold: 2 })).toEqual([
    ["SUSPECT", 1, 0, "NONE"],
    ["UP", 0, 1, "NONE"],
    ["SUSPECT", 1, 0, "NONE"],
    ["DOWN", 2, 0, "INCIDENT_OPENED"],
    ["DOWN", 3, 0, "NONE"],
    ["DOWN", 4, 0, "NONE"],
  ]);
});

test("interrupting recovery resets progress and produces one intent at the configured threshold", () => {
  expect(runChecks([true, true, false, true, true, true, true], { status: "DOWN", recoveryThreshold: 3 })).toEqual([
    ["DOWN", 0, 1, "NONE"],
    ["DOWN", 0, 2, "NONE"],
    ["DOWN", 1, 0, "NONE"],
    ["DOWN", 0, 1, "NONE"],
    ["DOWN", 0, 2, "NONE"],
    ["UP", 0, 3, "INCIDENT_RESOLVED"],
    ["UP", 0, 4, "NONE"],
  ]);
});
