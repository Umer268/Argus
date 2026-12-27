import { fileURLToPath } from "node:url";
import { parseEmailConfig, trustedFrontendOrigin, type EmailConfig, type EnabledEmailConfig } from "@argus/email";
import dotenv from "dotenv";
import { z } from "zod";

const positiveInteger = z.string().regex(/^\d+$/).transform(Number).pipe(z.int().min(1).max(2_147_483_647));
const workerConfigSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DB_POOL_MAX: positiveInteger.pipe(z.int().max(100)).default(5),
  INCIDENT_EMAIL_DAILY_LIMIT: positiveInteger.pipe(z.int().max(10_000)).default(20),
  INCIDENT_EMAIL_30_DAY_LIMIT: positiveInteger.pipe(z.int().max(100_000)).default(600),
  DATABASE_URL: z.string().trim().refine((value) => /^postgres(?:ql)?:\/\//.test(value) && URL.canParse(value)),
  REDIS_URL: z.string().trim().pipe(z.url({ protocol: /^rediss?$/, hostname: /.+/ })),
  FRONTEND_ORIGIN: z.string().trim().transform(trustedFrontendOrigin).optional(),
  NOTIFICATION_WORKER_CONCURRENCY: positiveInteger.pipe(z.int().max(100)).default(5),
  NOTIFICATION_RATE_LIMIT_MAX: positiveInteger.default(2),
  NOTIFICATION_RATE_LIMIT_DURATION_MS: positiveInteger.default(1_000),
  NOTIFICATION_CLAIM_DURATION_MS: positiveInteger.default(30_000),
  NOTIFICATION_MAX_ATTEMPTS: positiveInteger.pipe(z.int().max(20)).default(5),
  NOTIFICATION_RETRY_BASE_MS: positiveInteger.default(5_000),
});

export const incidentBudgetOverheadMs = 7_000;

export type NotificationWorkerConfig = Extract<EmailConfig, { EMAIL_DELIVERY_MODE: "disabled" }>
  | (EnabledEmailConfig & z.infer<typeof workerConfigSchema>);

function loadSettings(): NodeJS.ProcessEnv {
  const settings = { ...process.env };
  if (settings.NODE_ENV === undefined || settings.NODE_ENV === "development") {
    const { error } = dotenv.config({
      path: fileURLToPath(new URL("../../../../.env", import.meta.url)),
      processEnv: settings,
      quiet: true,
    });
    if (error && (!("code" in error) || error.code !== "ENOENT")) {
      throw new Error("Unable to load the Argus workspace .env file.");
    }
  }
  return settings;
}

export function parseNotificationWorkerConfig(settings: NodeJS.ProcessEnv): NotificationWorkerConfig {
  const email = parseEmailConfig(settings);
  if (email.EMAIL_DELIVERY_MODE === "disabled") return email;

  const worker = workerConfigSchema.safeParse({
    ...settings,
    NOTIFICATION_RATE_LIMIT_MAX: settings.NOTIFICATION_RATE_LIMIT_MAX ??
      (email.EMAIL_DELIVERY_MODE === "production" ? "1" : undefined),
  });
  if (!worker.success) {
    const fields = worker.error.issues.map(({ path }) => path.join("."));
    throw new Error(`Invalid notification worker configuration (${fields.join(", ")}).`);
  }
  if (worker.data.NOTIFICATION_CLAIM_DURATION_MS <= email.EMAIL_PROVIDER_TIMEOUT_MS) {
    throw new Error("NOTIFICATION_CLAIM_DURATION_MS must exceed EMAIL_PROVIDER_TIMEOUT_MS.");
  }
  if (email.EMAIL_DELIVERY_MODE === "production" &&
      worker.data.NOTIFICATION_CLAIM_DURATION_MS <= email.EMAIL_PROVIDER_TIMEOUT_MS + incidentBudgetOverheadMs) {
    throw new Error("NOTIFICATION_CLAIM_DURATION_MS must cover the provider timeout and incident budget lookup.");
  }
  if (worker.data.INCIDENT_EMAIL_30_DAY_LIMIT < worker.data.INCIDENT_EMAIL_DAILY_LIMIT) {
    throw new Error("INCIDENT_EMAIL_30_DAY_LIMIT must be at least INCIDENT_EMAIL_DAILY_LIMIT.");
  }
  const origin = worker.data.FRONTEND_ORIGIN;
  return { ...email, ...worker.data,
    FRONTEND_ORIGIN: worker.data.NODE_ENV === "production" && !origin?.startsWith("https://") ? undefined : origin,
  };
}

export function loadNotificationWorkerConfig(): NotificationWorkerConfig {
  return parseNotificationWorkerConfig(loadSettings());
}
