import { readFileSync } from "node:fs";
import type { Express } from "express";
import supertest from "supertest";
import { afterEach, expect, test, vi } from "vitest";
import { parse } from "yaml";
import { openApiZodSchemas } from "../../src/modules/docs/openapi.schemas.js";

vi.mock("dotenv", () => ({ default: { config: () => ({}) } }));

const source = new URL("../../../../docs/openapi.yaml", import.meta.url);
const specification = parse(readFileSync(source, "utf8")) as {
  openapi: string;
  paths: Record<string, Record<string, object>>;
  components: { schemas: Record<string, object> };
};

afterEach(() => vi.unstubAllEnvs());

async function appWithDocs(mode: "development" | "production", enabled?: "true" | "false") {
  vi.resetModules();
  vi.stubEnv("NODE_ENV", mode);
  vi.stubEnv("API_DOCS_ENABLED", enabled);
  vi.stubEnv("DATABASE_URL", "postgresql://127.0.0.1/argus_docs_test");
  vi.stubEnv("REDIS_URL", "redis://127.0.0.1:6379");
  vi.stubEnv("JWT_SECRET", Buffer.alloc(32, 7).toString("base64url"));
  vi.stubEnv("EMAIL_DELIVERY_MODE", "disabled");
  vi.stubEnv("EMAIL_OTP_SECRET", "");
  vi.stubEnv("FRONTEND_ORIGIN", "https://app.example.test");
  const { createApp } = await import("../../src/app.js");
  const db = {} as Parameters<typeof createApp>[0];
  const logger = { error: vi.fn(), info: vi.fn() };
  const redis = {
    isReady: true,
    ping: vi.fn(),
    withCommandOptions() { return this; },
  } as unknown as Parameters<typeof createApp>[2];
  return createApp(db, logger, redis);
}

interface ExpressLayer {
  route?: { path: string | string[]; methods: Record<string, boolean> };
  handle: { stack?: ExpressLayer[] };
  rawPath?: string | string[];
}

const methods = new Set(["delete", "get", "head", "options", "patch", "post", "put", "trace"]);

function registeredOperations(app: Express): string[] {
  // Use the registered mount path from the pinned Express router, independent of the spec.
  function collect(stack: ExpressLayer[], prefix = ""): string[] {
    return stack.flatMap((layer) => {
      if (layer.route) {
        const routes = [layer.route.path].flat();
        return routes.flatMap((route) => {
          const path = (prefix + (prefix && route === "/" ? "" : route)).replace(/:([A-Za-z0-9_]+)/g, "{$1}");
          if (path.startsWith("/api/v1/docs/assets/")) return [];
          return Object.keys(layer.route!.methods).filter((method) => methods.has(method) && layer.route!.methods[method])
            .map((method) => method + " " + path);
        });
      }
      if (!layer.handle.stack) return [];
      const mount = layer.rawPath;
      if (!mount) throw new Error("An Express router has no discoverable mount path.");
      const nested = layer.handle.stack;
      return [mount].flat().flatMap((path) => collect(nested, prefix + (path === "/" ? "" : path)));
    });
  }
  return collect(app.router.stack as unknown as ExpressLayer[]).sort();
}

test("the canonical contract matches the public Express router and the generated Zod inputs", async () => {
  const app = await appWithDocs("development");
  expect(specification.openapi).toBe("3.1.0");
  const documented = Object.entries(specification.paths).flatMap(([path, operations]) =>
    Object.keys(operations).filter((method) => methods.has(method)).map((method) => method + " " + path)).sort();
  expect(registeredOperations(app)).toEqual(documented);
  for (const [name, schema] of Object.entries(openApiZodSchemas())) {
    expect(specification.components.schemas[name], name).toEqual(schema);
  }
});

test("development serves same-origin Swagger UI and the canonical JSON with Helmet enabled", async () => {
  const app = await appWithDocs("development");
  const client = supertest(app);
  const page = await client.get("/api/v1/docs").expect(200).expect("Content-Type", /html/);
  expect(page.headers["content-security-policy"]).toContain("script-src 'self'");
  expect(page.text).toContain('src="/api/v1/docs/assets/swagger-ui-bundle.js"');
  expect(page.text).not.toMatch(/<script(?![^>]*\bsrc=)/i);
  const script = await client.get("/api/v1/docs/assets/init.js").expect(200).expect("Content-Type", /javascript/);
  expect(script.text).toContain('url: "/api/v1/openapi.json"');
  expect(script.text).toContain("validatorUrl: null");
  await client.get("/api/v1/docs/assets/swagger-ui-bundle.js").expect(200);
  await client.get("/api/v1/docs/assets/swagger-ui.css").expect(200).expect("Content-Type", /css/);
  const document = await client.get("/api/v1/openapi.json").expect(200).expect("Cache-Control", "no-store");
  expect(document.body).toEqual(specification);
});

test.each([["production", undefined], ["development", "false"]] as const)(
  "documentation and static assets are absent in %s with flag %s", async (mode, flag) => {
    const client = supertest(await appWithDocs(mode, flag));
    for (const path of ["/api/v1/docs", "/api/v1/openapi.json", "/api/v1/docs/assets/swagger-ui-bundle.js"]) {
      await client.get(path).expect(404, { error: "not_found" });
    }
  },
);

test("production can opt in without disabling security headers", async () => {
  const client = supertest(await appWithDocs("production", "true"));
  const page = await client.get("/api/v1/docs").expect(200);
  expect(page.headers["strict-transport-security"]).toBeDefined();
  expect(page.headers["content-security-policy"]).toContain("script-src 'self'");
  await client.get("/api/v1/openapi.json").expect(200);
});
