import { randomBytes } from "node:crypto";
import type { createClient } from "redis";

export type GoogleChallengeRedis = Pick<ReturnType<typeof createClient>, "set" | "getDel">;

export const googleChallengeTtlSeconds = 300;
const keyPrefix = "auth:google:challenge:";
const challengeIdPattern = /^[A-Za-z0-9_-]{43}$/;

export async function createGoogleChallenge(redis: GoogleChallengeRedis): Promise<{
  challengeId: string;
  nonce: string;
}> {
  const challengeId = randomBytes(32).toString("base64url");
  const nonce = randomBytes(32).toString("base64url");
  const stored = await redis.set(`${keyPrefix}${challengeId}`, nonce, {
    expiration: { type: "EX", value: googleChallengeTtlSeconds },
    condition: "NX",
  });
  if (stored !== "OK") {
    throw new Error("Unable to store Google authentication challenge.");
  }
  return { challengeId, nonce };
}

export async function consumeGoogleChallenge(
  redis: GoogleChallengeRedis,
  challengeId: string | undefined,
): Promise<string | null> {
  if (!challengeId || !challengeIdPattern.test(challengeId)) {
    return null;
  }
  return redis.getDel(`${keyPrefix}${challengeId}`);
}
