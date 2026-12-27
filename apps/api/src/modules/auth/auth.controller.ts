import { parseCookie } from "cookie";
import type { createLogger } from "@argus/logger";
import type { CookieOptions, RequestHandler } from "express";
import { env } from "../../config/env.js";
import { sendUnauthorized } from "../../middleware/auth.middleware.js";
import {
  consumeGoogleChallenge,
  createGoogleChallenge,
  googleChallengeTtlSeconds,
  type GoogleChallengeRedis,
} from "./auth.challenge.js";
import { clearRefreshTokenCookie, readRefreshTokenCookie, setRefreshTokenCookie } from "./auth.cookies.js";
import { InvalidCredentialsError, InvalidRefreshTokenError, InvalidSignupOtpError } from "./auth.errors.js";
import { verifyGoogleIdToken } from "./auth.google.js";
import type {
  ForgotPasswordInput, GoogleLoginInput, LoginInput, RequestSignupOtpInput, ResetPasswordInput, SignupInput,
} from "./auth.schemas.js";
import { authenticateWithGoogle, getCurrentUser, login, signup } from "./auth.service.js";
import { revokeAuthSession, rotateRefreshToken } from "./auth.session.service.js";
import {
  generateEmailVerificationChallengeId, passwordResetCooldownSeconds, passwordResetTtlSeconds,
} from "./email-verification/email-verification.otp.js";
import type { createEmailVerificationService, EmailVerificationSettings } from "./email-verification/email-verification.service.js";
import type { createPasswordResetService } from "./password-reset.service.js";

const secureCookies = env.NODE_ENV === "production";
const challengeCookieName = secureCookies ? "__Host-argus_google_challenge" : "argus_google_challenge";
const challengeCookieOptions: CookieOptions = {
  httpOnly: true,
  sameSite: "lax",
  secure: secureCookies,
  path: "/",
};

export function createAuthController(
  db: Parameters<typeof authenticateWithGoogle>[0],
  redis: GoogleChallengeRedis,
  signupOtp?: Pick<EmailVerificationSettings, "ttlSeconds" | "resendCooldownSeconds"> & {
    verification: ReturnType<typeof createEmailVerificationService>;
  },
  passwordReset?: ReturnType<typeof createPasswordResetService>,
  scheduleDelivery: (deliver: () => Promise<void>) => void = (deliver) => {
    setImmediate(() => void deliver().catch(() => {}));
  },
  logger?: Pick<ReturnType<typeof createLogger>, "info">,
) {
  const forgotPasswordHandler: RequestHandler<Record<string, string>, unknown, ForgotPasswordInput> =
    async (request, response) => {
      const requestId = response.get("X-Request-ID");
      const diagnose = (stage: string, category: string) => logger?.info("Password reset email", { requestId, stage, category });
      if (!passwordReset) diagnose("configuration", "verification_unavailable");
      const result = await passwordReset?.requestPasswordReset(request.body.email, diagnose);
      if (result && "retryAfterSeconds" in result) {
        response.set("Retry-After", String(result.retryAfterSeconds));
        response.status(429).json({ error: "rate_limit_exceeded" });
        return;
      }
      if (result?.deliver) {
        if (result.resendAfterSeconds) response.set("Retry-After", String(result.resendAfterSeconds));
        const deliver = result.deliver;
        response.once("finish", () => scheduleDelivery(deliver));
      }
      response.status(202).json({
        challengeId: result?.challengeId ?? generateEmailVerificationChallengeId(),
        expiresInSeconds: passwordResetTtlSeconds,
        resendCooldownSeconds: passwordResetCooldownSeconds,
      });
    };

  const resetPasswordHandler: RequestHandler<Record<string, string>, unknown, ResetPasswordInput> =
    async (request, response) => {
      const result = await passwordReset?.resetPassword(request.body);
      if (!result?.updated) {
        response.status(400).json({ error: "invalid_password_reset" });
        return;
      }
      response.once("finish", () => scheduleDelivery(result.deliver));
      response.status(204).end();
    };

  const requestSignupOtpHandler: RequestHandler<Record<string, string>, unknown, RequestSignupOtpInput> =
    async (request, response) => {
      const requestId = response.get("X-Request-ID");
      const diagnose = (stage: string, category: string) => logger?.info("Signup email", { requestId, stage, category });
      if (!signupOtp) {
        diagnose("configuration", "verification_unavailable");
        response.status(503).json({ error: "signup_unavailable" });
        return;
      }
      let result;
      try {
        result = await signupOtp.verification.requestSignupOtp(request.body.email, diagnose);
      } catch {
        diagnose("controller", "request_failed");
        response.status(503).json({ error: "signup_unavailable" });
        return;
      }
      if ("retryAfterSeconds" in result) {
        response.set("Retry-After", String(result.retryAfterSeconds));
        response.status(429).json({ error: "rate_limit_exceeded" });
      } else if ("challengeId" in result) {
        if (result.resendAfterSeconds) response.set("Retry-After", String(result.resendAfterSeconds));
        if (result.deliver) {
          const deliver = result.deliver;
          response.once("finish", () => scheduleDelivery(deliver));
        }
        response.status(202).json({
          challengeId: result.challengeId,
          expiresInSeconds: signupOtp.ttlSeconds,
          resendCooldownSeconds: signupOtp.resendCooldownSeconds,
        });
      } else {
        response.status(503).json({ error: "signup_unavailable" });
      }
    };

  const signupHandler: RequestHandler<Record<string, string>, unknown, SignupInput> =
    async (request, response) => {
      if (!signupOtp) {
        response.status(503).json({ error: "signup_unavailable" });
        return;
      }
      try {
        const user = await signup(db, request.body, signupOtp.verification);
        response.status(201).json(user);
      } catch (error) {
        if (!(error instanceof InvalidSignupOtpError)) throw error;
        if (error.status === "attempts_exhausted") {
          response.status(429).json({ error: "signup_otp_attempts_exhausted" });
        } else {
          response.status(400).json({ error: "invalid_signup_otp" });
        }
      }
    };

  const loginHandler: RequestHandler<Record<string, string>, unknown, LoginInput> =
    async (request, response) => {
      const { accessToken, user, refreshToken, expiresAt } = await login(db, request.body);
      setRefreshTokenCookie(response, refreshToken, expiresAt);
      response.status(200).json({ accessToken, user });
    };

  const googleChallengeHandler: RequestHandler = async (_request, response) => {
    let challenge;
    try {
      challenge = await createGoogleChallenge(redis);
    } catch {
      response.status(503).json({ error: "google_auth_unavailable" });
      return;
    }

    response.cookie(challengeCookieName, challenge.challengeId, {
      ...challengeCookieOptions,
      maxAge: googleChallengeTtlSeconds * 1_000,
    });
    response.status(200).json({ nonce: challenge.nonce });
  };

  const googleLoginHandler: RequestHandler<Record<string, string>, unknown, GoogleLoginInput> =
    async (request, response) => {
      const challengeId = parseCookie(request.get("Cookie") ?? "")[challengeCookieName];
      response.clearCookie(challengeCookieName, challengeCookieOptions);

      let nonce;
      try {
        nonce = await consumeGoogleChallenge(redis, challengeId);
      } catch {
        response.status(503).json({ error: "google_auth_unavailable" });
        return;
      }
      if (!nonce) {
        response.status(401).json({ error: "invalid_google_challenge" });
        return;
      }

      let profile;
      try {
        profile = await verifyGoogleIdToken(request.body.credential, nonce);
      } catch {
        response.status(401).json({ error: "invalid_google_credential" });
        return;
      }

      const { accessToken, user, refreshToken, expiresAt } = await authenticateWithGoogle(db, profile);
      setRefreshTokenCookie(response, refreshToken, expiresAt);
      response.status(200).json({ accessToken, user });
    };

  const refreshHandler: RequestHandler = async (request, response) => {
    const refreshToken = readRefreshTokenCookie(request);
    try {
      if (!refreshToken) {
        throw new InvalidRefreshTokenError();
      }

      const rotated = await rotateRefreshToken(db, refreshToken);
      setRefreshTokenCookie(response, rotated.refreshToken, rotated.expiresAt);
      response.status(200).json({ accessToken: rotated.accessToken });
    } catch (error) {
      if (!(error instanceof InvalidRefreshTokenError)) {
        throw error;
      }

      clearRefreshTokenCookie(response);
      response.status(401).json({ error: "invalid_refresh_token" });
    }
  };

  const logoutHandler: RequestHandler = async (request, response) => {
    const refreshToken = readRefreshTokenCookie(request);
    if (refreshToken) {
      await revokeAuthSession(db, refreshToken);
    }

    clearRefreshTokenCookie(response);
    response.status(204).end();
  };

  const meHandler: RequestHandler = async (request, response) => {
    if (!request.auth) {
      sendUnauthorized(response);
      return;
    }

    try {
      const user = await getCurrentUser(db, request.auth.userId);
      response.status(200).json(user);
    } catch (error) {
      if (!(error instanceof InvalidCredentialsError)) {
        throw error;
      }
      sendUnauthorized(response);
    }
  };

  return {
    forgotPassword: forgotPasswordHandler,
    resetPassword: resetPasswordHandler,
    requestSignupOtp: requestSignupOtpHandler,
    signup: signupHandler,
    login: loginHandler,
    googleChallenge: googleChallengeHandler,
    googleLogin: googleLoginHandler,
    refresh: refreshHandler,
    logout: logoutHandler,
    me: meHandler,
  };
}
