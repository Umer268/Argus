import type { CreateMonitorInput, MonitorListOptions, UpdateMonitorInput } from "@argus/database";
import type { Request, Response } from "express";
import { expect, expectTypeOf, test, vi } from "vitest";
import { validateBody, validateParams, validateQuery } from "../../src/middleware/validate.middleware.js";
import {
  createMonitorSchema,
  listMonitorsQuerySchema,
  monitorIdParamsSchema,
  monitorUrlSchema,
  updateMonitorSchema,
  type CreateMonitorBody,
  type ListMonitorsQuery,
  type MonitorIdParams,
  type UpdateMonitorBody,
} from "../../src/modules/monitor/monitor.schemas.js";

const monitor = { name: "Homepage", url: "https://example.test/health?detail=full" };
const monitorId = "9894d820-ea0b-4ced-96b3-1f511881d7ef";

test("parses a complete monitor and trims its name", () => {
  const input = {
    ...monitor,
    method: "HEAD",
    interval_seconds: 30,
    timeout_ms: 15000,
    expected_status: 599,
    failure_threshold: 20,
    recovery_threshold: 1,
    is_active: false,
  };
  expect(createMonitorSchema.parse({ ...input, name: "  Homepage  " })).toEqual(input);
  expectTypeOf<CreateMonitorBody>().toExtend<CreateMonitorInput>();
  expectTypeOf<UpdateMonitorBody>().toExtend<UpdateMonitorInput>();
  expectTypeOf<ListMonitorsQuery>().toExtend<MonitorListOptions>();
});

test("defaults omitted creation settings", () => {
  expect(createMonitorSchema.parse(monitor)).toEqual({
    ...monitor,
    method: "GET",
    interval_seconds: 60,
    timeout_ms: 5000,
    expected_status: 200,
    failure_threshold: 3,
    recovery_threshold: 2,
    is_active: true,
  });
});

test("validates the trimmed name by Unicode character length", () => {
  const maxName = "🌍".repeat(100);
  expect(createMonitorSchema.parse({ ...monitor, name: ` ${maxName} ` }).name).toBe(maxName);
  expect(createMonitorSchema.safeParse({ ...monitor, name: `${maxName}!` }).success).toBe(false);
  expect(createMonitorSchema.safeParse({ ...monitor, name: " \t " }).success).toBe(false);
});

test("accepts absolute HTTP and HTTPS URLs up to 2048 characters", () => {
  expect(monitorUrlSchema.parse("http://example.test/")).toBe("http://example.test/");
  expect(monitorUrlSchema.parse("HTTPS://example.test/path?value=%23%20")).toBe("HTTPS://example.test/path?value=%23%20");
  const maxUrl = monitor.url + "a".repeat(2048 - monitor.url.length);
  expect(monitorUrlSchema.safeParse(maxUrl).success).toBe(true);
  expect(monitorUrlSchema.safeParse(`${maxUrl}a`).success).toBe(false);
});

test.each([
  "ftp://example.test/file",
  "file:///tmp/file",
  "/relative",
  "//example.test/path",
  "https:example.test",
  "https:///example.test",
  "http://",
  "https://[invalid]/",
  "https://example.test:notaport/",
  "https://example.test/path\\part",
  "https://example.test/path with spaces",
  "https://example.test/path%zz",
  "https://example.test/path#fragment",
  "https://example.test/path#",
  "https://example.test/\u0000path",
  "https://example.test/\tpath",
  "https://example.test/\u0085path",
])("rejects invalid monitor URL %j", (url) => {
  expect(createMonitorSchema.safeParse({ ...monitor, url }).success).toBe(false);
  expect(updateMonitorSchema.safeParse({ url }).success).toBe(false);
});

test.each([
  "https://user@example.test/",
  "https://user:pass@example.test/",
  "https://:pass@example.test/",
  "https://@example.test/",
])("rejects embedded credentials in %s", (url) => {
  expect(monitorUrlSchema.safeParse(url).success).toBe(false);
});

test.each([
  ["method", "POST"],
  ["method", "get"],
  ["interval_seconds", 29],
  ["interval_seconds", 86401],
  ["interval_seconds", 30.5],
  ["interval_seconds", "60"],
  ["timeout_ms", 99],
  ["timeout_ms", 15001],
  ["expected_status", 99],
  ["expected_status", 600],
  ["failure_threshold", 0],
  ["failure_threshold", 21],
  ["recovery_threshold", 0],
  ["recovery_threshold", 21],
])("rejects invalid %s value %j", (field, value) => {
  expect(createMonitorSchema.safeParse({ ...monitor, [field]: value }).success).toBe(false);
  expect(updateMonitorSchema.safeParse({ [field]: value }).success).toBe(false);
});

test("requires a boolean activation flag on creation and rejects it on update", () => {
  expect(createMonitorSchema.safeParse({ ...monitor, is_active: "false" }).success).toBe(false);
  expect(updateMonitorSchema.safeParse({ name: "New name", is_active: false }).success).toBe(false);
});

test.each([
  "extra", "id", "user_id", "config_version", "next_check_at", "deleted_at", "status",
])("rejects unknown or internal field %s", (field) => {
  expect(createMonitorSchema.safeParse({ ...monitor, [field]: "unexpected" }).success).toBe(false);
  expect(updateMonitorSchema.safeParse({ name: "New name", [field]: "unexpected" }).success).toBe(false);
});

test("requires a nonempty update and leaves omitted settings out of the result", () => {
  expect(updateMonitorSchema.safeParse({}).success).toBe(false);
  expect(updateMonitorSchema.safeParse({ name: undefined }).success).toBe(false);
  expect(updateMonitorSchema.parse({ name: "  New name  " })).toEqual({ name: "New name" });
  expect(updateMonitorSchema.parse({ timeout_ms: 100 })).toEqual({ timeout_ms: 100 });
});

test("requires a valid monitor UUID", () => {
  expect(monitorIdParamsSchema.parse({ monitorId })).toEqual({ monitorId });
  expect(monitorIdParamsSchema.safeParse({ monitorId: "not-a-uuid" }).success).toBe(false);
  expect(monitorIdParamsSchema.safeParse({ monitorId: "9894d820-ea0b-4ced-06b3-1f511881d7ef" }).success).toBe(false);
  expect(monitorIdParamsSchema.safeParse({}).success).toBe(false);
});

test("applies pagination defaults and parses integer query strings", () => {
  expect(listMonitorsQuerySchema.parse({})).toEqual({ limit: 20, offset: 0 });
  expect(listMonitorsQuerySchema.parse({ limit: "1" })).toEqual({ limit: 1, offset: 0 });
  expect(listMonitorsQuerySchema.parse({ limit: "100", offset: "25" })).toEqual({ limit: 100, offset: 25 });
});

test.each([
  { limit: "0" }, { limit: "101" }, { limit: "" }, { limit: "  " }, { limit: "10\n" },
  { limit: "1.5" }, { limit: "1.0" }, { limit: "1e2" }, { limit: "0x10" }, { limit: ["20"] },
  { offset: "-1" }, { offset: "" }, { offset: "1.5" }, { offset: ["1", "2"] },
  { offset: "9007199254740992" }, { offset: { value: "2" } }, { page: "2" },
])("rejects invalid pagination query %j", (query) => {
  expect(listMonitorsQuerySchema.safeParse(query).success).toBe(false);
});

function stubResponse<Locals extends Record<string, unknown>>() {
  const json = vi.fn();
  const status = vi.fn(() => ({ json }));
  return { response: { locals: {}, status } as unknown as Response<unknown, Locals>, json, status };
}

test("reuses body validation and preserves the redacted invalid_request_body response", () => {
  const middleware = validateBody(createMonitorSchema);
  const { response, status, json } = stubResponse();
  const next = vi.fn();
  middleware({ body: { ...monitor, method: "POST", internal: "secret" } } as Request, response, next);

  expect(status).toHaveBeenCalledWith(400);
  expect(json).toHaveBeenCalledWith({ error: "invalid_request_body", details: [
    { field: "method", code: "invalid_value" }, { field: null, code: "unrecognized_keys" },
  ] });
  expect(next).not.toHaveBeenCalled();

  const request = { body: monitor } as Request;
  middleware(request, response, next);
  expect(request.body).toEqual(createMonitorSchema.parse(monitor));
  expect(next).toHaveBeenCalledOnce();
});

test("stores typed route parameters and query values separately from the request", () => {
  const rawQuery = Object.freeze({ limit: "10", offset: "2" });
  const request = {
    params: { monitorId },
    get query() { return rawQuery; },
  } as unknown as Request;
  const { response } = stubResponse<{ params: MonitorIdParams; query: ListMonitorsQuery }>();
  const next = vi.fn();

  validateParams(monitorIdParamsSchema)(request, response, next);
  validateQuery(listMonitorsQuerySchema)(request, response, next);
  expect(response.locals).toEqual({ params: { monitorId }, query: { limit: 10, offset: 2 } });
  expect(request.query).toBe(rawQuery);
  expect(next).toHaveBeenCalledTimes(2);
});

test("rejects invalid parameters and query input before storing results", () => {
  const request = { params: { monitorId: "bad" }, query: { limit: ["10"] } } as unknown as Request;
  const { response, status, json } = stubResponse<{ params: MonitorIdParams; query: ListMonitorsQuery }>();
  const next = vi.fn();

  validateParams(monitorIdParamsSchema)(request, response, next);
  validateQuery(listMonitorsQuerySchema)(request, response, next);
  expect(status.mock.calls).toEqual([[400], [400]]);
  expect(json).toHaveBeenNthCalledWith(1, { error: "invalid_request_params", details: [
    { field: "monitorId", code: "invalid_format" },
  ] });
  expect(json).toHaveBeenNthCalledWith(2, { error: "invalid_request_query", details: [
    { field: "limit", code: "invalid_union" },
  ] });
  expect(response.locals).toEqual({});
  expect(next).not.toHaveBeenCalled();
});
