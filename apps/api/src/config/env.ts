import { isIP } from "node:net";
import { fileURLToPath } from "node:url";
import { parseEmailConfig } from "@argus/email";
import dotenv from "dotenv";
import ipaddr from "ipaddr.js";
import { z } from "zod";
import type { EmailVerificationSettings } from "../modules/auth/email-verification/email-verification.service.js";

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

function isTrustedProxy(value: string): boolean {
  if (ipaddr.isValid(value)) return true;
  try {
    const [, prefixLength] = ipaddr.parseCIDR(value);
    return prefixLength > 0;
  } catch {
    return false;
  }
}

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.string()
    .regex(/^\d+$/, "Expected a decimal port number")
    .transform(Number)
    .pipe(z.number().int().min(1).max(65_535))
    .default(3000),
  API_DOCS_ENABLED: z.enum(["true", "false"]).transform((value) => value === "true").optional(),
  API_HOST: z.string().trim().refine((value) => isIP(value) !== 0, "Expected an IP address.").optional(),
  TRUST_PROXY_CIDRS: z.string().transform((value) => value.trim() ? value.split(",").map((entry) => entry.trim()) : [])
    .refine((value) => value.every(isTrustedProxy), "Expected a comma-separated list of proxy IP addresses or CIDRs.")
    .default([]),
  MONITORS_PER_USER_LIMIT: z.string().regex(/^\d+$/).transform(Number).pipe(z.int().min(1).max(1_000)).default(20),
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
    .pipe(z.number().int().min(1).max(100))
    .default(5),
  REDIS_URL: z.string().trim().pipe(z.url({ protocol: /^rediss?$/, hostname: /.+/ }))
    .optional(),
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
  EMAIL_OTP_SECRET: z.preprocess((value) => value === "" ? undefined : value, z.string().transform((value, context) => {
    const key = Buffer.from(value, "base64url");
    if (key.length < 32 || key.toString("base64url") !== value || key.every((byte) => byte === key[0])) {
      context.addIssue({ code: "custom", message: "Expected at least 32 random bytes encoded as unpadded base64url." });
      return z.NEVER;
    }
    return key;
  }).optional()),
  EMAIL_OTP_TTL_SECONDS: z.literal("600").transform(Number).default(600),
  EMAIL_OTP_MAX_ATTEMPTS: z.literal("5").transform(Number).default(5),
  EMAIL_OTP_RESEND_COOLDOWN_SECONDS: z.literal("60").transform(Number).default(60),
  EMAIL_OTP_IP_MAX_REQUESTS: z.string().regex(/^\d+$/).transform(Number).pipe(z.int().positive()).default(10),
  EMAIL_OTP_IP_WINDOW_SECONDS: z.string().regex(/^\d+$/).transform(Number)
    .pipe(z.int().min(1).max(2_147_483_647)).default(3_600),
  EMAIL_OTP_GLOBAL_DAILY_LIMIT: z.string().regex(/^\d+$/).transform(Number).pipe(z.int().positive()).default(30),
}).refine(({ EMAIL_OTP_SECRET, JWT_SECRET }) => !EMAIL_OTP_SECRET || !EMAIL_OTP_SECRET.equals(Buffer.from(JWT_SECRET, "base64url")), {
  path: ["EMAIL_OTP_SECRET"], message: "Must be generated independently of JWT_SECRET.",
}).refine(({ NODE_ENV, REDIS_URL }) => NODE_ENV !== "production" || Boolean(REDIS_URL), {
  path: ["REDIS_URL"], message: "Required in production.",
}).refine(({ NODE_ENV, FRONTEND_ORIGIN }) => NODE_ENV !== "production" || FRONTEND_ORIGIN?.startsWith("https://"), {
  path: ["FRONTEND_ORIGIN"], message: "An HTTPS origin is required in production.",
});

const result = envSchema.safeParse(process.env);
if (!result.success) {
  const issues = result.error.issues.map(({ path, message }) => `${path.join(".")} ${message}`);
  throw new Error(`Invalid API environment.\n${issues.join("\n")}`);
}

export const env = {
  ...result.data,
  API_DOCS_ENABLED: result.data.API_DOCS_ENABLED ?? result.data.NODE_ENV === "development",
  API_HOST: result.data.API_HOST ?? (result.data.NODE_ENV === "production" ? "127.0.0.1" : "::"),
  REDIS_URL: result.data.REDIS_URL ?? "redis://127.0.0.1:6379",
};

const email = parseEmailConfig(process.env);
export const emailProviderTimeoutMs = email.EMAIL_PROVIDER_TIMEOUT_MS;
if (email.EMAIL_DELIVERY_MODE !== "disabled" && !env.EMAIL_OTP_SECRET) {
  throw new Error("EMAIL_OTP_SECRET is required when email delivery is enabled.");
}

export function loadEmailVerificationSettings(): EmailVerificationSettings {
  if (!env.EMAIL_OTP_SECRET) throw new Error("EMAIL_OTP_SECRET is required for email verification.");
  return {
    email,
    secret: env.EMAIL_OTP_SECRET,
    ttlSeconds: env.EMAIL_OTP_TTL_SECONDS,
    maxAttempts: env.EMAIL_OTP_MAX_ATTEMPTS,
    resendCooldownSeconds: env.EMAIL_OTP_RESEND_COOLDOWN_SECONDS,
    globalDailyLimit: env.EMAIL_OTP_GLOBAL_DAILY_LIMIT,
  };
}
