import type { RequestHandler } from "express";
import { z } from "zod";

export function validateBody(schema: z.ZodType): RequestHandler {
  // Report declared fields only. Zod issue paths and messages can contain request data.
  const fields = new Set(schema instanceof z.ZodObject ? Object.keys(schema.shape) : []);

  return (request, response, next) => {
    const result = schema.safeParse(request.body);
    if (!result.success) {
      const details = result.error.issues.map(({ code, path }) => {
        const field = path[0];
        return {
          field: typeof field === "string" && fields.has(field) ? field : null,
          code,
        };
      });

      response.status(400).json({ error: "invalid_request_body", details });
      return;
    }

    request.body = result.data;
    next();
  };
}
