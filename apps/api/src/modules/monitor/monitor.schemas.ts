import { z } from "zod";

export const monitorUrlSchema = z.string().max(2048).refine((value) => {
  // The URL parser can normalize malformed input and discard empty credentials.
  const authority = /^https?:\/\/([^/?#]+)/i.exec(value)?.[1];
  return Boolean(authority && !authority.includes("@")) &&
    !/[\s\p{Cc}\\#]/u.test(value) &&
    !/%(?![0-9a-f]{2})/i.test(value) &&
    URL.canParse(value);
}, { message: "Expected an absolute HTTP or HTTPS URL without credentials or a fragment." }).meta({
  description: "Absolute HTTP or HTTPS URL without credentials, a fragment, whitespace, control characters or malformed percent escapes.",
});

const monitorConfigFields = {
  name: z.string().trim().min(1).superRefine((value, context) => {
    if (value.includes("\u0000")) {
      context.addIssue({ code: "custom", message: "Remove NUL characters from the monitor name." });
    }
    if (Array.from(value).length > 100) {
      context.addIssue({ code: "too_big", origin: "string", maximum: 100, inclusive: true });
    }
  }).meta({ description: "1 to 100 Unicode characters after trimming, without NUL characters." }),
  url: monitorUrlSchema,
  method: z.enum(["GET", "HEAD"]),
  interval_seconds: z.int().min(30).max(86400),
  timeout_ms: z.int().min(100).max(15000),
  expected_status: z.int().min(100).max(599),
  failure_threshold: z.int().min(1).max(20),
  recovery_threshold: z.int().min(1).max(20),
};

export const createMonitorSchema = z.strictObject({
  ...monitorConfigFields,
  method: monitorConfigFields.method.default("GET"),
  interval_seconds: monitorConfigFields.interval_seconds.default(60),
  timeout_ms: monitorConfigFields.timeout_ms.default(5000),
  expected_status: monitorConfigFields.expected_status.default(200),
  failure_threshold: monitorConfigFields.failure_threshold.default(3),
  recovery_threshold: monitorConfigFields.recovery_threshold.default(2),
  is_active: z.boolean().default(true),
});

export const updateMonitorSchema = z.strictObject(monitorConfigFields).partial().refine(
  (value) => Object.values(value).some((field) => field !== undefined),
  { message: "Provide at least one monitor configuration field." },
);

export const monitorIdParamsSchema = z.strictObject({
  monitorId: z.uuid(),
});

const numericQueryValue = z.union([z.number(), z.string().regex(/^[0-9]+$/).transform(Number)]);

export const listMonitorsQuerySchema = z.strictObject({
  limit: numericQueryValue.pipe(z.int().min(1).max(100)).default(20),
  offset: numericQueryValue.pipe(z.int().min(0)).default(0),
});

export type CreateMonitorBody = z.infer<typeof createMonitorSchema>;
export type UpdateMonitorBody = z.infer<typeof updateMonitorSchema>;
export type MonitorIdParams = z.infer<typeof monitorIdParamsSchema>;
export type ListMonitorsQuery = z.infer<typeof listMonitorsQuerySchema>;
