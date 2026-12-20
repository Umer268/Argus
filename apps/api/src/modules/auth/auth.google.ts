import { OAuth2Client } from "google-auth-library";
import { z } from "zod";
import { env } from "../../config/env.js";

const googleClientId = env.GOOGLE_CLIENT_ID;
const googleClient = new OAuth2Client(googleClientId);

const googleClaimsSchema = z.object({
  sub: z.string().refine((value) => value.trim().length > 0),
  email: z.email(),
  email_verified: z.literal(true),
  exp: z.number().int().positive(),
  nonce: z.string().min(1).optional(),
  name: z.string().trim().min(1).optional().catch(undefined),
  picture: z.url({ protocol: /^https$/ }).optional().catch(undefined),
});

export interface GoogleUserProfile {
  providerUserId: string;
  email: string;
  name: string;
  avatarUrl?: string;
}

export async function verifyGoogleIdToken(
  idToken: string,
  expectedNonce?: string,
): Promise<GoogleUserProfile> {
  if (!googleClientId) {
    throw new Error("Google ID token verification requires GOOGLE_CLIENT_ID.");
  }

  try {
    const ticket = await googleClient.verifyIdToken({ idToken, audience: googleClientId });
    const claims = googleClaimsSchema.safeParse(ticket.getPayload());

    // Enforce the expiry timestamp without the library's clock-skew allowance.
    if (
      claims.success &&
      claims.data.exp > Math.floor(Date.now() / 1_000) &&
      (expectedNonce === undefined || claims.data.nonce === expectedNonce)
    ) {
      const { sub, email, name, picture } = claims.data;
      return {
        providerUserId: sub,
        email,
        name: name ?? email,
        ...(picture === undefined ? {} : { avatarUrl: picture }),
      };
    }
  } catch {
    // Library errors can contain the raw token. Discard them at this boundary.
  }

  throw new Error("Invalid Google ID token.");
}
