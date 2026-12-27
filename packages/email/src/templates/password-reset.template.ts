import { renderEmail } from "./base.template.js";
import { otpExpiry } from "./template.utils.js";

export function renderPasswordResetEmail(otp: string, ttlSeconds: number) {
  const expiry = otpExpiry(otp, ttlSeconds);
  return renderEmail({
    subject: "Reset your Argus password",
    title: "Reset your password",
    description: `Enter this code on the Argus password recovery screen to finish resetting your password. It expires in ${expiry}.`,
    code: otp,
    note: "Keep this code private. If you didn’t request a password reset, ignore this email.",
  });
}

export function renderPasswordChangedEmail() {
  return renderEmail({
    subject: "Your Argus password was changed",
    title: "Password changed",
    description: "Your Argus password was changed. Sign in with your new password the next time you use Argus.",
    note: "If you didn’t make this change, contact support.",
  });
}
