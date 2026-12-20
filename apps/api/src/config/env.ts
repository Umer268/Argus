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
  PORT: z.string()
    .regex(/^\d+$/, "Expected a decimal port number")
    .transform(Number)
    .pipe(z.number().int().min(1).max(65_535))
    .default(3000),
  DATABASE_URL: z.string().trim().refine((value) => {
    if (!/^postgres(?:ql)?:\/\//.test(value) || !URL.canParse(value)) {
      return false;
    }
    const url = new URL(value);
    return Boolean(url.hostname || url.pathname.length > 1 || url.searchParams.get("host"));
  }, "Expected a PostgreSQL connection URL."),
  DB_POOL_MAX: z.string()
    .regex(/^\d+$/, "Expected a decimal connection count")
    .transform(Number)
    .pipe(z.number().int().positive())
    .default(5),
  REDIS_URL: z.string().trim().pipe(z.url({ protocol: /^rediss?$/, hostname: /.+/ }))
    .default("redis://127.0.0.1:6379"),
  FRONTEND_ORIGIN: z.string().trim().pipe(z.url({ protocol: /^https?$/ }))
    .transform((value) => new URL(value))
    .refine((url) => (
      !url.hostname.includes("*") && url.pathname === "/" &&
      !url.search && !url.hash && !url.username && !url.password
    ), "Expected a single frontend origin without credentials, a path, a query, or a fragment.")
    .transform((url) => url.origin)
    .optional(),
  JWT_SECRET: z.string().refine((value) => {
    const key = Buffer.from(value, "base64url");
    return key.length >= 32 && key.toString("base64url") === value;
  }, "Expected an unpadded base64url key generated from at least 32 random bytes."),
  JWT_ACCESS_TOKEN_TTL_SECONDS: z.string()
    .regex(/^\d+$/, "Expected a decimal number of seconds")
    .transform(Number)
    .pipe(z.number().int().positive())
    .default(900),
  REFRESH_SESSION_TTL_SECONDS: z.literal("604800", "Expected 604800 seconds (seven days).")
    .transform(Number)
    .default(604_800),
  GOOGLE_CLIENT_ID: z.string().trim().optional(),
});

const result = envSchema.safeParse(process.env);
if (!result.success) {
  const issues = result.error.issues.map(({ path, message }) => `${path.join(".")} ${message}`);
  throw new Error(`Invalid API environment.\n${issues.join("\n")}`);
}

export const env = result.data;
