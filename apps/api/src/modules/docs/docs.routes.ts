import { createRequire } from "node:module";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Router } from "express";

const require = createRequire(import.meta.url);
const specFile = fileURLToPath(new URL("../../../dist/openapi.json", import.meta.url));
const assetPrefix = "/api/v1/docs/assets";
const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Argus API reference</title>
  <link rel="stylesheet" href="${assetPrefix}/swagger-ui.css">
</head>
<body>
  <main id="swagger-ui"></main>
  <script src="${assetPrefix}/swagger-ui-bundle.js" defer></script>
  <script src="${assetPrefix}/init.js" defer></script>
</body>
</html>`;

export function createDocsRoutes() {
  const router = Router();
  router.get("/docs", (_request, response) => {
    response.set("Cache-Control", "no-store").type("html").send(html);
  });
  router.get("/openapi.json", (_request, response) => {
    response.set("Cache-Control", "no-store").sendFile(specFile);
  });
  for (const asset of ["swagger-ui.css", "swagger-ui-bundle.js"]) {
    const root = dirname(require.resolve("swagger-ui-dist/" + asset));
    router.get("/docs/assets/" + asset, (_request, response) => response.sendFile(asset, { root }));
  }
  router.get("/docs/assets/init.js", (_request, response) => {
    response.type("application/javascript").send(`SwaggerUIBundle({
  url: "/api/v1/openapi.json",
  dom_id: "#swagger-ui",
  validatorUrl: null,
  persistAuthorization: false,
  queryConfigEnabled: false
});`);
  });
  return router;
}
