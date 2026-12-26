import { mkdir, readFile, writeFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import SwaggerParser from "@apidevtools/swagger-parser";
import { parseDocument } from "yaml";

const source = new URL("../../../docs/openapi.yaml", import.meta.url);
const output = new URL("../dist/openapi.json", import.meta.url);
const command = process.argv[2];
if (command && !["--sync", "--bundle-only"].includes(command)) throw new Error("Unexpected OpenAPI build option.");

const yaml = parseDocument(await readFile(source, "utf8"));
if (yaml.errors.length) throw yaml.errors[0];

if (command !== "--bundle-only") {
  const { openApiZodSchemas } = await import("../dist/modules/docs/openapi.schemas.js");
  for (const [name, schema] of Object.entries(openApiZodSchemas())) {
    const path = ["components", "schemas", name];
    if (command === "--sync") {
      yaml.setIn(path, schema);
    } else if (!isDeepStrictEqual(yaml.getIn(path)?.toJSON(), schema)) {
      throw new Error(`OpenAPI schema ${name} differs from Zod. Run pnpm --filter @argus/api run docs:sync.`);
    }
  }
}

const specification = yaml.toJS();
await SwaggerParser.validate(structuredClone(specification), { resolve: { external: false } });
if (command === "--sync") await writeFile(source, String(yaml), "utf8");
await mkdir(new URL(".", output), { recursive: true });
await writeFile(output, JSON.stringify(specification, null, 2) + "\n", "utf8");
