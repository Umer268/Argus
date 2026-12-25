import { fileURLToPath } from "node:url";
import { parseEmailConfig, type EmailConfig } from "@argus/email";
import dotenv from "dotenv";
import { z } from "zod";

const positiveInteger = z.string().regex(/^\d+$/).transform(Number).pipe(z.int().min(1).max(2_147_483_647));
const workerConfigSchema = z.object({
  DATABASE_URL: z.string().trim().refine((value) => /^postgres(?:ql)?:\/\//.test(value) && URL.canParse(value)),
  REDIS_URL: z.string().trim().pipe(z.url({ protocol: /^rediss?$/, hostname: /.+/ })),
  NOTIFICATION_WORKER_CONCURRENCY: positiveInteger.default(5),
  NOTIFICATION_RATE_LIMIT_MAX: positiveInteger.default(2),
  NOTIFICATION_RATE_LIMIT_DURATION_MS: positiveInteger.default(1_000),
  NOTIFICATION_CLAIM_DURATION_MS: positiveInteger.default(30_000),
  NOTIFICATION_MAX_ATTEMPTS: positiveInteger.default(5),
  NOTIFICATION_RETRY_BASE_MS: positiveInteger.default(5_000),
});

export type NotificationWorkerConfig = Extract<EmailConfig, { EMAIL_DELIVERY_MODE: "disabled" }>
  | (Extract<EmailConfig, { EMAIL_DELIVERY_MODE: "test" }> & z.infer<typeof workerConfigSchema>);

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

  const worker = workerConfigSchema.safeParse(settings);
  if (!worker.success) {
    const fields = worker.error.issues.map(({ path }) => path.join("."));
    throw new Error(`Invalid notification worker configuration (${fields.join(", ")}).`);
  }
  if (worker.data.NOTIFICATION_CLAIM_DURATION_MS <= email.EMAIL_PROVIDER_TIMEOUT_MS) {
    throw new Error("NOTIFICATION_CLAIM_DURATION_MS must exceed EMAIL_PROVIDER_TIMEOUT_MS.");
  }
  return { ...email, ...worker.data };
}

export function loadNotificationWorkerConfig(): NotificationWorkerConfig {
  return parseNotificationWorkerConfig(loadSettings());
}
