import cors from "cors";
import { json, Router, type RequestHandler } from "express";
import { env } from "../../config/env.js";
import { requireAuth } from "../../middleware/auth.middleware.js";
import type { RateLimitRedis } from "../../middleware/rate-limit.js";
import { validateBody } from "../../middleware/validate.middleware.js";
import type { GoogleChallengeRedis } from "./auth.challenge.js";
import { createAuthController } from "./auth.controller.js";
import { createAuthRateLimiters } from "./auth.rate-limit.js";
import { emptyAuthBodySchema, googleLoginSchema, loginSchema, signupSchema } from "./auth.schemas.js";

const parseJson = json({ limit: "100kb" });
const authCors = cors({
  origin: (origin, callback) => callback(null, Boolean(env.FRONTEND_ORIGIN && origin === env.FRONTEND_ORIGIN)),
  credentials: true,
  methods: ["GET", "POST"],
  allowedHeaders: ["Content-Type", "Authorization"],
});

const requireFrontendOrigin: RequestHandler = (request, response, next) => {
  if (!env.FRONTEND_ORIGIN || request.get("Origin") !== env.FRONTEND_ORIGIN) {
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
  redis: GoogleChallengeRedis & RateLimitRedis,
) {
  const router = Router();
  const controller = createAuthController(db, redis);
  const rateLimit = createAuthRateLimiters(redis);
  const cookieRequest = [requireFrontendOrigin, requireJson];
  const emptyBody = validateBody(emptyAuthBodySchema);

  router.use((_request, response, next) => {
    response.set("Cache-Control", "no-store").vary("Origin");
    next();
  });
  router.options(["/login", "/google/challenge", "/google", "/refresh", "/logout"], requireFrontendOrigin, authCors);
  router.use(authCors);

  router.post("/signup", rateLimit.signup, parseJson, validateBody(signupSchema), controller.signup);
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
