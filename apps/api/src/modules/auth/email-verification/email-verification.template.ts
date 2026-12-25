import type { RenderedEmail } from "@argus/email";
import { emailVerificationCodePattern } from "./email-verification.otp.js";

export function renderEmailVerification(otp: string, ttlSeconds: number): RenderedEmail {
  if (!emailVerificationCodePattern.test(otp) || !Number.isSafeInteger(ttlSeconds) || ttlSeconds < 1) {
    throw new Error("Invalid email verification template input.");
  }
  const minutes = ttlSeconds % 60 === 0;
  const amount = minutes ? ttlSeconds / 60 : ttlSeconds;
  const unit = minutes ? "minute" : "second";
  const expires = `${amount} ${unit}${amount === 1 ? "" : "s"}`;
  return {
    subject: "Verify your Argus email address",
    text: `Argus email verification\n\nYour verification code is ${otp}. It expires in ${expires}.`,
    html: `<h1>Argus email verification</h1><p>Your verification code is <strong>${otp}</strong>. It expires in ${expires}.</p>`,
  };
}
