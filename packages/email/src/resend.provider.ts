import { Resend } from "resend";
import { isEmailRecipient, parseEmailConfig, type EmailConfig } from "./email.config.js";
import { classifyResendError } from "./email.errors.js";
import { isEmailIdempotencyKey, type EmailProvider } from "./email.provider.js";

const idempotencyRetentionMs = 24 * 60 * 60 * 1000;
const databaseClockSkewMs = 1_000;
let emailProvider: EmailProvider | undefined;

export function getEmailProvider(config?: EmailConfig): EmailProvider {
  return config ? createEmailProvider(config) : emailProvider ??= createEmailProvider(parseEmailConfig(process.env));
}

function createEmailProvider(config: EmailConfig): EmailProvider {
  if (config.EMAIL_DELIVERY_MODE === "disabled") {
    return { async sendEmail() { return { kind: "permanent_failure", code: "delivery_disabled" }; } };
  }

  // SDK debug output includes raw provider error bodies.
  if (process.env.RESEND_DEBUG === "true") throw new Error("Resend SDK debug logging must be disabled.");
  const resend = new Resend(config.RESEND_API_KEY, { baseUrl: "https://api.resend.com" });
  const timeoutMs = config.EMAIL_PROVIDER_TIMEOUT_MS;

  return {
    async sendEmail({ sender, recipient, subject, html, text, idempotencyKey }, firstAttemptAt, onDispatch) {
      if (config.EMAIL_DELIVERY_MODE === "test" && recipient !== config.RESEND_TEST_RECIPIENT) {
        return { kind: "permanent_failure", code: "test_recipient_mismatch" };
      }
      if (!isEmailRecipient(recipient)) return { kind: "permanent_failure", code: "validation_error" };
      if (sender !== config.EMAIL_FROM) return { kind: "permanent_failure", code: "sender_mismatch" };
      if (!isEmailIdempotencyKey(idempotencyKey)) return { kind: "permanent_failure", code: "invalid_idempotency_key" };

      const now = Date.now();
      const firstAttemptMs = firstAttemptAt?.getTime();
      if (!Number.isFinite(firstAttemptMs) || firstAttemptMs > now + databaseClockSkewMs ||
        !subject.trim() || /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(subject)) {
        return { kind: "permanent_failure", code: "validation_error" };
      }
      // Leave enough time for the entire request to finish within Resend's retention window.
      if (now + timeoutMs >= firstAttemptMs + idempotencyRetentionMs) {
        return { kind: "uncertain", code: "idempotency_window_expired" };
      }

      const signal = AbortSignal.timeout(timeoutMs);
      onDispatch?.();
      try {
        const { data, error, headers } = await resend.emails.send(
          { from: sender, to: recipient, subject, html, text },
          { idempotencyKey, signal },
        );
        if (error) return classifyResendError(error, headers, signal.aborted);
        if (typeof data?.id === "string" && data.id.trim()) return { kind: "accepted", providerMessageId: data.id };
        return { kind: "uncertain", code: "invalid_provider_response" };
      } catch {
        return { kind: "uncertain", code: signal.aborted ? "request_timeout" : "network_error" };
      }
    },
  };
}
