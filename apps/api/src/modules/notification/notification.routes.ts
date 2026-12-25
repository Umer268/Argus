import { Router } from "express";
import { createRequireAuth } from "../../middleware/auth.middleware.js";
import { validateParams, validateQuery } from "../../middleware/validate.middleware.js";
import { createNotificationController } from "./notification.controller.js";
import { listNotificationsQuerySchema, notificationIdParamsSchema } from "./notification.schemas.js";

export function createNotificationRoutes(db: Parameters<typeof createNotificationController>[0]) {
  const router = Router();
  const requireAuth = createRequireAuth(db);
  const controller = createNotificationController(db);
  router.use(requireAuth);
  router.get("/", validateQuery(listNotificationsQuerySchema), controller.list);
  router.get("/:notificationId", validateParams(notificationIdParamsSchema), controller.detail);
  return router;
}
