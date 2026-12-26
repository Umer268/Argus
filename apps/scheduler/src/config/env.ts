import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { z } from "zod";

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

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DB_POOL_MAX: z.string().regex(/^\d+$/).transform(Number).pipe(z.int().min(1).max(100)).default(5),
  DATABASE_URL: z.string().trim().refine((value) => {
    if (!/^postgres(?:ql)?:\/\//.test(value) || !URL.canParse(value)) return false;
    const url = new URL(value);
    return Boolean(url.hostname || url.pathname.length > 1 || url.searchParams.get("host"));
  }, "Expected a PostgreSQL connection URL."),
  SCHEDULER_POLL_INTERVAL_MS: z.string()
    .regex(/^\d+$/, "Expected a decimal number of milliseconds")
    .transform(Number)
    .pipe(z.number().int().min(1).max(2_147_483_647))
    .default(1000),
  SCHEDULER_RUN_RETENTION: z.enum(["true", "false"]).default("true").transform((value) => value === "true"),
  SCHEDULER_BATCH_SIZE: z.string()
    .regex(/^\d+$/, "Expected a decimal batch size")
    .transform(Number)
    .pipe(z.number().int().min(1).max(1_000))
    .default(100),
});

const result = envSchema.safeParse(process.env);
if (!result.success) {
  const issues = result.error.issues.map(({ path, message }) => `${path.join(".")} ${message}`);
  throw new Error(`Invalid scheduler environment.\n${issues.join("\n")}`);
}

export const env = result.data;
