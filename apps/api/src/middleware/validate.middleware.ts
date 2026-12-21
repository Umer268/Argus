import type { Request, RequestHandler, Response } from "express";
import { z } from "zod";

function createRequestParser<Output>(schema: z.ZodType<Output>, error: string) {
  // Report declared fields only. Zod issue paths and messages can contain request data.
  const fields = new Set(schema instanceof z.ZodObject ? Object.keys(schema.shape) : []);

  return (value: unknown, response: Pick<Response, "status">) => {
    const result = schema.safeParse(value);
    if (!result.success) {
      const details = result.error.issues.map(({ code, path }) => {
        const field = path[0];
        return {
          field: typeof field === "string" && fields.has(field) ? field : null,
          code,
        };
      });

      response.status(400).json({ error, details });
    }
    return result;
  };
}

export function validateBody(schema: z.ZodType): RequestHandler {
  const parse = createRequestParser(schema, "invalid_request_body");
  return (request, response, next) => {
    const result = parse(request.body, response);
    if (result.success) {
      request.body = result.data;
      next();
    }
  };
}

function validateRequestPart<Part extends "params" | "query", Output>(
  part: Part,
  schema: z.ZodType<Output>,
): RequestHandler<Request["params"], unknown, unknown, Request["query"], Record<Part, Output>> {
  const parse = createRequestParser(schema, `invalid_request_${part}`);
  return (request, response, next) => {
    const result = parse(request[part], response);
    if (!result.success) return;

    const locals: Record<Part, Output> = response.locals;
    locals[part] = result.data;
    next();
  };
}

export function validateParams<Output>(schema: z.ZodType<Output>) {
  return validateRequestPart("params", schema);
}

export function validateQuery<Output>(schema: z.ZodType<Output>) {
  return validateRequestPart("query", schema);
}
