import cors from "cors";
import type { createLogger } from "@argus/logger";
import { json, Router, type RequestHandler } from "express";
import { env, loadEmailVerificationSettings } from "../../config/env.js";
import { createRequireAuth } from "../../middleware/auth.middleware.js";
import type { RateLimitRedis } from "../../middleware/rate-limit.js";
import { validateBody } from "../../middleware/validate.middleware.js";
import type { GoogleChallengeRedis } from "./auth.challenge.js";
import { createAuthController } from "./auth.controller.js";
import { createAuthRateLimiters } from "./auth.rate-limit.js";
import {
  emptyAuthBodySchema, forgotPasswordSchema, googleLoginSchema, loginSchema, requestSignupOtpSchema, resetPasswordSchema, signupSchema,
} from "./auth.schemas.js";
import type { EmailVerificationRedis } from "./email-verification/email-verification.repository.js";
import { createEmailVerificationService } from "./email-verification/email-verification.service.js";
import { createPasswordResetService } from "./password-reset.service.js";

const parseJson = json({ limit: "100kb" });
const authCors = cors({
  origin: (origin, callback) => callback(null, Boolean(env.FRONTEND_ORIGIN && origin === env.FRONTEND_ORIGIN)),
  credentials: true,
  methods: ["GET", "POST"],
  allowedHeaders: ["Content-Type", "Authorization"],
  exposedHeaders: ["Retry-After", "X-Request-ID"],
});

const requireFrontendOrigin: RequestHandler = (request, response, next) => {
  const origin = request.headersDistinct.origin;
  if (!env.FRONTEND_ORIGIN || origin?.length !== 1 || origin[0] !== env.FRONTEND_ORIGIN) {
    response.status(403).json({ error: "origin_not_allowed" });
    return;
  }
  next();
};

const requireJson: RequestHandler = (request, response, next) => {
  const mediaType = request.get("Content-Type")?.split(";", 1)[0].trim().toLowerCase();
  if (mediaType !== "application/json" || request.is("application/json") === false) {
    response.status(415).json({ error: "unsupported_content_type" });
    return;
  }
  next();
};

export function createAuthRoutes(
  db: Parameters<typeof createAuthController>[0],
  redis: GoogleChallengeRedis & RateLimitRedis & EmailVerificationRedis,
  scheduleDelivery?: (deliver: () => Promise<void>) => void,
  logger?: Pick<ReturnType<typeof createLogger>, "info">,
) {
  const router = Router();
  const requireAuth = createRequireAuth(db);
  const settings = env.EMAIL_OTP_SECRET ? loadEmailVerificationSettings() : undefined;
  const controller = createAuthController(db, redis, settings && {
    ttlSeconds: settings.ttlSeconds, resendCooldownSeconds: settings.resendCooldownSeconds,
    verification: createEmailVerificationService({ db, redis, settings }),
  }, settings && createPasswordResetService({ db, redis, settings }), scheduleDelivery, logger);
  const rateLimit = createAuthRateLimiters(redis, {
    maxRequests: env.EMAIL_OTP_IP_MAX_REQUESTS, windowMs: env.EMAIL_OTP_IP_WINDOW_SECONDS * 1_000,
  }, (requestId, category) => logger?.info("Signup email", { requestId, stage: "ip_limit", category }));
  const cookieRequest = [requireFrontendOrigin, requireJson];
  const emptyBody = validateBody(emptyAuthBodySchema);

  router.use((_request, response, next) => {
    response.set("Cache-Control", "no-store").vary("Origin");
    next();
  });
  router.options(["/login", "/google/challenge", "/google", "/refresh", "/logout"], requireFrontendOrigin, authCors);
  router.use(authCors);

  router.post("/signup/request-otp", rateLimit.requestSignupOtpIp, parseJson, validateBody(requestSignupOtpSchema), controller.requestSignupOtp);
  router.post("/signup", rateLimit.signup, parseJson, validateBody(signupSchema), controller.signup);
  router.post("/forgot-password", rateLimit.forgotPasswordIp, parseJson, validateBody(forgotPasswordSchema), controller.forgotPassword);
  router.post("/reset-password", rateLimit.resetPasswordIp, parseJson, validateBody(resetPasswordSchema), controller.resetPassword);
  router.post(
    "/login", cookieRequest, rateLimit.loginIp, parseJson, validateBody(loginSchema), rateLimit.loginEmail,
    controller.login,
  );
  router.get("/me", requireAuth, controller.me);

  router.post("/google/challenge", cookieRequest, rateLimit.googleChallenge, parseJson, emptyBody, controller.googleChallenge);
  router.post("/google", cookieRequest, rateLimit.googleLogin, parseJson, validateBody(googleLoginSchema), controller.googleLogin);
  router.post("/refresh", cookieRequest, rateLimit.refresh, parseJson, emptyBody, controller.refresh);
  router.post("/logout", cookieRequest, parseJson, emptyBody, controller.logout);

  return router;
}
