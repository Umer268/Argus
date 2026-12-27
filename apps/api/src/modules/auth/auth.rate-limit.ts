import type { Request } from "express";
import ipaddr from "ipaddr.js";
import { createRateLimiter, type RateLimitConfig, type RateLimitRedis } from "../../middleware/rate-limit.js";

const minute = 60_000;

function ipIdentifier(request: Request): string | undefined {
  const ip = request.ip?.split("%", 1)[0];
  return ip && ipaddr.isValid(ip) ? ipaddr.process(ip).toString() : undefined;
}

export const authRateLimitConfig = {
  signup: { namespace: "auth:signup:ip", maxRequests: 5, windowMs: 60 * minute, identifier: ipIdentifier },
  loginIp: { namespace: "auth:login:ip", maxRequests: 50, windowMs: 15 * minute, identifier: ipIdentifier },
  loginEmail: {
    namespace: "auth:login:email",
    maxRequests: 20,
    windowMs: 15 * minute,
    // The login schema has already normalized the email.
    identifier: (request) => {
      const email: unknown = request.body?.email;
      return typeof email === "string" ? email : undefined;
    },
  },
  googleChallenge: {
    namespace: "auth:google:challenge:ip", maxRequests: 30, windowMs: 15 * minute, identifier: ipIdentifier,
  },
  googleLogin: {
    namespace: "auth:google:login:ip", maxRequests: 30, windowMs: 15 * minute, identifier: ipIdentifier,
  },
  refresh: { namespace: "auth:refresh:ip", maxRequests: 60, windowMs: minute, identifier: ipIdentifier },
} satisfies Record<string, RateLimitConfig>;

export function createAuthRateLimiters(
  redis: RateLimitRedis,
  otpIpLimit: Pick<RateLimitConfig, "maxRequests" | "windowMs">,
  onSignupBlocked?: RateLimitConfig["onBlocked"],
) {
  return {
    requestSignupOtpIp: createRateLimiter(redis, {
      namespace: "auth:signup:otp:ip", ...otpIpLimit, identifier: ipIdentifier, onBlocked: onSignupBlocked,
    }),
    forgotPasswordIp: createRateLimiter(redis, {
      namespace: "auth:password-reset:issuance:ip", ...otpIpLimit, identifier: ipIdentifier,
    }),
    resetPasswordIp: createRateLimiter(redis, {
      namespace: "auth:password-reset:verification:ip", maxRequests: 50, windowMs: 15 * minute, identifier: ipIdentifier,
    }),
    signup: createRateLimiter(redis, authRateLimitConfig.signup),
    loginIp: createRateLimiter(redis, authRateLimitConfig.loginIp),
    loginEmail: createRateLimiter(redis, authRateLimitConfig.loginEmail),
    googleChallenge: createRateLimiter(redis, authRateLimitConfig.googleChallenge),
    googleLogin: createRateLimiter(redis, authRateLimitConfig.googleLogin),
    refresh: createRateLimiter(redis, authRateLimitConfig.refresh),
  };
}
