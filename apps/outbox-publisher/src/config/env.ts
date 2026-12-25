import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { z } from "zod";
import { DEFAULT_MAX_ATTEMPTS, DEFAULT_RETRY_BASE_MS, DEFAULT_RETRY_MAX_MS } from "../publisher.retry.js";

if (process.env.NODE_ENV === undefined || process.env.NODE_ENV === "development") {
  const { error } = dotenv.config({
    path: fileURLToPath(new URL("../../../../.env", import.meta.url)),
    override: false,
    quiet: true,
  });
  if (error && (!("code" in error) || error.code !== "ENOENT")) {
    throw new Error("Unable to load the Argus workspace .env file.", { cause: error });
  }
}

const positiveInteger = z.string().regex(/^\d+$/, "Expected a positive decimal integer")
  .transform(Number).pipe(z.number().int().positive().max(2_147_483_647));

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DB_POOL_MAX: z.string().regex(/^\d+$/).transform(Number).pipe(z.int().min(1).max(100)).default(5),
  DATABASE_URL: z.string().trim().refine((value) => {
    if (!/^postgres(?:ql)?:\/\//.test(value) || !URL.canParse(value)) return false;
    const url = new URL(value);
    return Boolean(url.hostname || url.pathname.length > 1 || url.searchParams.get("host"));
  }, "Expected a PostgreSQL connection URL."),
  REDIS_URL: z.string().trim().pipe(z.url({ protocol: /^rediss?$/, hostname: /.+/ })),
  OUTBOX_POLL_INTERVAL_MS: positiveInteger.default(500),
  OUTBOX_BATCH_SIZE: positiveInteger.pipe(z.int().max(1_000)).default(10),
  OUTBOX_LEASE_DURATION_MS: positiveInteger.default(30_000),
  OUTBOX_MAX_ATTEMPTS: positiveInteger.pipe(z.int().max(100)).default(DEFAULT_MAX_ATTEMPTS),
  OUTBOX_RETRY_BASE_MS: positiveInteger.default(DEFAULT_RETRY_BASE_MS),
  OUTBOX_RETRY_MAX_MS: positiveInteger.default(DEFAULT_RETRY_MAX_MS),
}).refine((value) => value.OUTBOX_RETRY_MAX_MS >= value.OUTBOX_RETRY_BASE_MS, {
  path: ["OUTBOX_RETRY_MAX_MS"], message: "Must be greater than or equal to OUTBOX_RETRY_BASE_MS",
});

const result = envSchema.safeParse(process.env);
if (!result.success) {
  const issues = result.error.issues.map(({ path, message }) => `${path.join(".")} ${message}`);
  throw new Error(`Invalid outbox publisher environment.\n${issues.join("\n")}`);
}
export const env = result.data;
