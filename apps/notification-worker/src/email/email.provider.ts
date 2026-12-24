import { z } from "zod";
import type { SendEmailInput, SendEmailResult } from "./email.types.js";

const idempotencyKeyPrefix = "argus-notification/";
const notificationIdSchema = z.uuid();

export interface EmailProvider {
  /**
   * Persist firstAttemptAt before the first send and reuse it with the original payload on every retry.
   * A payload conflict or expired window requires reconciliation before another send.
   */
  sendEmail(input: SendEmailInput, firstAttemptAt: Date): Promise<SendEmailResult>;
}

export function createNotificationIdempotencyKey(notificationId: string): string {
  if (!notificationIdSchema.safeParse(notificationId).success) throw new Error("Expected a notification UUID.");
  return `${idempotencyKeyPrefix}${notificationId.toLowerCase()}`;
}

export function isNotificationIdempotencyKey(key: string): boolean {
  return key.startsWith(idempotencyKeyPrefix) &&
    key === key.toLowerCase() &&
    notificationIdSchema.safeParse(key.slice(idempotencyKeyPrefix.length)).success;
}
