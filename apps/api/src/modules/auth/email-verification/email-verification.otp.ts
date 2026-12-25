import { createHmac, randomInt, randomUUID } from "node:crypto";

export const emailVerificationCodePattern = /^[0-9]{6}$/;
export const signupVerificationPurpose = "signup";

export function generateEmailVerificationCode(): string {
  return randomInt(1_000_000).toString().padStart(6, "0");
}

export function generateEmailVerificationChallengeId(): string {
  return randomUUID();
}

export function digestEmailVerificationCode(
  secret: Buffer,
  { challengeId, purpose, email, otp }: { challengeId: string; purpose: string; email: string; otp: string },
): string {
  return createHmac("sha256", secret)
    .update(JSON.stringify(["argus-email-verification", purpose, challengeId, email, otp]))
    .digest("hex");
}
