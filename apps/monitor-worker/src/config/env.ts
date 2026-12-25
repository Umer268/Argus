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

const integer = z.string().regex(/^\d+$/, "Expected a positive decimal integer")
  .transform(Number).pipe(z.number().int().positive().max(2_147_483_647));

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DB_POOL_MAX: z.string().regex(/^\d+$/).transform(Number).pipe(z.int().min(1).max(100)).default(5),
  DATABASE_URL: z.string().trim().refine((value) => {
    if (!/^postgres(?:ql)?:\/\//.test(value) || !URL.canParse(value)) return false;
    const url = new URL(value);
    return Boolean(url.hostname || url.pathname.length > 1 || url.searchParams.get("host"));
  }, "Expected a PostgreSQL connection URL."),
  REDIS_URL: z.string().trim().pipe(z.url({ protocol: /^rediss?$/, hostname: /.+/ })),
  MONITOR_WORKER_CONCURRENCY: integer.pipe(z.int().max(200)).default(20),
  MONITOR_WORKER_LOCK_DURATION_MS: integer.refine((value) => value >= 2, "Expected at least 2 milliseconds").default(30_000),
  MONITOR_WORKER_STALLED_INTERVAL_MS: integer.default(30_000),
});

const result = schema.safeParse(process.env);
if (!result.success) {
  const issues = result.error.issues.map(({ path, message }) => `${path.join(".")} ${message}`);
  throw new Error(`Invalid monitor worker environment.\n${issues.join("\n")}`);
}
export const env = result.data;
