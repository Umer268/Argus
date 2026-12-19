import { Router } from "express";
import { requireAuth } from "../../middleware/auth.middleware.js";
import { validateBody } from "../../middleware/validate.middleware.js";
import { createAuthController } from "./auth.controller.js";
import { loginSchema, signupSchema } from "./auth.schemas.js";

export function createAuthRoutes(db: Parameters<typeof createAuthController>[0]) {
  const router = Router();
  const controller = createAuthController(db);

  router.post("/signup", validateBody(signupSchema), controller.signup);
  router.post("/login", validateBody(loginSchema), controller.login);
  router.get("/me", requireAuth, controller.me);

  return router;
}
