import { createLogger } from "@argus/logger";
import { expect, test } from "vitest";

test("redacts nested secret fields and omits raw Error metadata before serializing logs", () => {
  const logger = createLogger("test");
  const marker = "sensitive-unit-fixture";
  const record = logger.format.transform({
    level: "info", message: "Operation finished", requestId: "safe-id",
    headers: { authorization: marker }, details: { password: marker, otp: marker, databaseUrl: marker },
    cause: new Error("Unexpected infrastructure diagnostic " + marker),
  }, logger.format.options);
  expect(record).toMatchObject({
    requestId: "safe-id", headers: "[redacted]",
    details: { password: "[redacted]", otp: "[redacted]", databaseUrl: "[redacted]" },
    cause: { errorCategory: "unexpected_error" },
  });
  expect(JSON.stringify(record)).not.toContain(marker);
});
