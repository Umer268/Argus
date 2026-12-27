import { renderEmail } from "./base.template.js";
import { otpExpiry } from "./template.utils.js";

export function renderSignupOtpEmail(otp: string, ttlSeconds: number) {
  const expiry = otpExpiry(otp, ttlSeconds);
  return renderEmail({
    subject: "Verify your Argus email address",
    title: "Verify your email address",
    description: `Enter this code in Argus to finish signing up. It expires in ${expiry}.`,
    code: otp,
    note: "If you didn’t request this verification, you can ignore this email.",
  });
}
