import { Router } from "express";

export const healthRoutes = Router();

healthRoutes.get("/health", (_request, response) => {
  response.status(200).json({
    service: "api",
    status: "ok",
    timestamp: new Date().toISOString(),
  });
});
