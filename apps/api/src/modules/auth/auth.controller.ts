import { parseCookie } from "cookie";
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
import { InvalidCredentialsError, InvalidRefreshTokenError } from "./auth.errors.js";
import { verifyGoogleIdToken } from "./auth.google.js";
import type { GoogleLoginInput, LoginInput, SignupInput } from "./auth.schemas.js";
import { authenticateWithGoogle, getCurrentUser, login, signup } from "./auth.service.js";
import { revokeAuthSession, rotateRefreshToken } from "./auth.session.service.js";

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
) {
  const signupHandler: RequestHandler<Record<string, string>, unknown, SignupInput> =
    async (request, response) => {
      const user = await signup(db, request.body);
      response.status(201).json(user);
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
    signup: signupHandler,
    login: loginHandler,
    googleChallenge: googleChallengeHandler,
    googleLogin: googleLoginHandler,
    refresh: refreshHandler,
    logout: logoutHandler,
    me: meHandler,
  };
}
