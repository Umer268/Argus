export { allowsEmailRecipient, parseEmailConfig, type EmailConfig, type EnabledEmailConfig } from "./email.config.js";
export { createEmailVerificationIdempotencyKey, createNotificationIdempotencyKey, type EmailProvider } from "./email.provider.js";
export type { EmailFailure, RenderedEmail, SendEmailInput, SendEmailResult } from "./email.types.js";
export { getEmailProvider } from "./resend.provider.js";
export * from "./templates/index.js";
