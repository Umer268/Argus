import { expect, test } from "vitest";
import { authRateLimitConfig } from "../../src/modules/auth/auth.rate-limit.js";
import { generateRefreshToken, hashRefreshToken } from "../../src/modules/auth/auth.refresh-token.js";

test("refresh token hashing matches the SHA-256 test vector", () => {
  expect(hashRefreshToken("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("refresh tokens are distinct canonical base64url values encoding 32 bytes", () => {
  const tokens = new Set(Array.from({ length: 32 }, () => generateRefreshToken()));
  expect(tokens.size).toBe(32);
  for (const token of tokens) {
    expect(/^[A-Za-z0-9_-]{43}$/.test(token)).toBe(true);
    const bytes = Buffer.from(token, "base64url");
    expect(bytes.length).toBe(32);
    expect(bytes.toString("base64url") === token).toBe(true);
  }
});

test("rate-limit identifiers normalize mapped IPv4 and equivalent IPv6 forms", () => {
  const identify = authRateLimitConfig.loginIp.identifier;
  const ipv4 = identify({ ip: "127.0.0.1" } as Parameters<typeof identify>[0]);
  const mapped = identify({ ip: "::ffff:127.0.0.1" } as Parameters<typeof identify>[0]);
  const ipv6 = identify({ ip: "2001:db8::1" } as Parameters<typeof identify>[0]);
  const expanded = identify({ ip: "2001:0DB8:0000:0000:0000:0000:0000:0001" } as Parameters<typeof identify>[0]);
  expect(ipv4).toBe("127.0.0.1");
  expect(mapped).toBe(ipv4);
  expect(expanded).toBe(ipv6);
});
