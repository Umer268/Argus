import { randomUUID } from "node:crypto";
import { errors, jwtVerify, SignJWT } from "jose";
import { z } from "zod";
import { env } from "../../config/env.js";

const algorithm = "HS256";
const issuer = "argus";
const audience = "argus-api";
const signingKey = Buffer.from(env.JWT_SECRET, "base64url");
const subjectSchema = z.uuid();

const accessTokenPayloadSchema = z.object({
  sub: subjectSchema,
  iss: z.literal(issuer),
  aud: z.literal(audience),
  iat: z.number().int().nonnegative(),
  exp: z.number().int().positive(),
  auth_version: z.number().int().positive(),
});

export type AccessTokenPayload = z.infer<typeof accessTokenPayloadSchema>;

export async function generateAccessToken(userId: string, authVersion: number): Promise<string> {
  const subject = subjectSchema.parse(userId);
  const auth_version = accessTokenPayloadSchema.shape.auth_version.parse(authVersion);
  const issuedAt = Math.floor(Date.now() / 1_000);
  const expiresAt = accessTokenPayloadSchema.shape.exp.parse(
    issuedAt + env.JWT_ACCESS_TOKEN_TTL_SECONDS,
  );

  return new SignJWT({ auth_version })
    .setProtectedHeader({ alg: algorithm })
    .setSubject(subject)
    .setIssuer(issuer)
    .setAudience(audience)
    .setJti(randomUUID())
    .setIssuedAt(issuedAt)
    .setExpirationTime(expiresAt)
    .sign(signingKey);
}

export async function verifyAccessToken(token: string): Promise<AccessTokenPayload> {
  try {
    const { payload } = await jwtVerify(token, signingKey, {
      algorithms: [algorithm],
      issuer,
      audience,
      requiredClaims: ["sub", "iat", "exp", "auth_version"],
    });
    const result = accessTokenPayloadSchema.safeParse(payload);
    if (result.success) {
      return result.data;
    }
  } catch (error) {
    if (!(error instanceof errors.JOSEError)) {
      throw error;
    }
  }
  throw new Error("Invalid access token.");
}
