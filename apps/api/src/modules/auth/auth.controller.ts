import type { RequestHandler } from "express";
import { sendUnauthorized } from "../../middleware/auth.middleware.js";
import { InvalidCredentialsError } from "./auth.errors.js";
import type { LoginInput, SignupInput } from "./auth.schemas.js";
import { getCurrentUser, login, signup } from "./auth.service.js";

export function createAuthController(db: Parameters<typeof signup>[0]) {
  const signupHandler: RequestHandler<Record<string, string>, unknown, SignupInput> =
    async (request, response) => {
      const user = await signup(db, request.body);
      response.status(201).json(user);
    };

  const loginHandler: RequestHandler<Record<string, string>, unknown, LoginInput> =
    async (request, response) => {
      const result = await login(db, request.body);
      response.set("Cache-Control", "no-store").status(200).json(result);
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

  return { signup: signupHandler, login: loginHandler, me: meHandler };
}
