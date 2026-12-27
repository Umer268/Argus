import { z } from "zod";
import type { SendEmailInput, SendEmailResult } from "./email.types.js";

const notificationPrefix = "argus-notification/";
const verificationPrefix = "argus-email-verification/";
const idSchema = z.uuid();

export interface EmailProvider {
  /**
   * Persist firstAttemptAt before the first send and reuse it with the original payload on every retry.
   * A payload conflict or expired window requires reconciliation before another send.
   */
  sendEmail(input: SendEmailInput, firstAttemptAt: Date, onDispatch?: () => void): Promise<SendEmailResult>;
}

export function createNotificationIdempotencyKey(notificationId: string): string {
  if (!idSchema.safeParse(notificationId).success) throw new Error("Expected a notification UUID.");
  return `${notificationPrefix}${notificationId.toLowerCase()}`;
}

export function createEmailVerificationIdempotencyKey(challengeId: string): string {
  if (!idSchema.safeParse(challengeId).success) throw new Error("Expected a verification challenge UUID.");
  return `${verificationPrefix}${challengeId.toLowerCase()}`;
}

export function isEmailIdempotencyKey(key: string): boolean {
  return key === key.toLowerCase() && [notificationPrefix, verificationPrefix].some((prefix) =>
    key.startsWith(prefix) && idSchema.safeParse(key.slice(prefix.length)).success
  );
}
