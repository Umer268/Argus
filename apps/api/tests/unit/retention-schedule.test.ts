import { setTimeout as delay } from "node:timers/promises";
import { afterEach, expect, test, vi } from "vitest";
import { runDailyRetention } from "../../../scheduler/src/retention.schedule.js";

vi.mock("node:timers/promises", () => ({ setTimeout: vi.fn() }));

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

function advanceDailyClock(after: number) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-07-31T23:59:30Z"));
  const stop = new AbortController();
  let waits = 0;
  vi.mocked(delay).mockImplementation(async (milliseconds = 0) => {
    if (++waits === after) stop.abort();
    else vi.setSystemTime(Date.now() + milliseconds);
  });
  return stop.signal;
}

test("runs at startup and once per UTC day across a month boundary", async () => {
  const signal = advanceDailyClock(3);
  const run = vi.fn(async (_now: Date) => {});
  const onError = vi.fn();
  await runDailyRetention(run, signal, onError);

  expect(run.mock.calls).toEqual([
    [new Date("2026-07-31T23:59:30Z")],
    [new Date("2026-08-01T00:00:00Z")],
    [new Date("2026-08-02T00:00:00Z")],
  ]);
  expect(vi.mocked(delay).mock.calls.map(([milliseconds]) => milliseconds)).toEqual([30_000, 86_400_000, 86_400_000]);
  expect(onError).not.toHaveBeenCalled();
});

test("reports a failed run and continues with the next day", async () => {
  const signal = advanceDailyClock(2);
  const failure = new Error("isolated test failure");
  const run = vi.fn(async (_now: Date) => {}).mockRejectedValueOnce(failure);
  const onError = vi.fn();
  await runDailyRetention(run, signal, onError);

  expect(onError).toHaveBeenCalledExactlyOnceWith(failure);
  expect(run.mock.calls).toEqual([[new Date("2026-07-31T23:59:30Z")], [new Date("2026-08-01T00:00:00Z")]]);
});
