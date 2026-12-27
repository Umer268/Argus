import {
  findUserCredentialsByEmail, lockUserCredentialsById, revokeUserSessions, updateUserPassword, withTransaction,
  type UserCredentials,
} from "@argus/database";
import {
  allowsEmailRecipient, createEmailVerificationIdempotencyKey, getEmailProvider, type EmailProvider, type RenderedEmail,
} from "@argus/email";
import { hashPassword } from "./auth.password.js";
import type { ResetPasswordInput } from "./auth.schemas.js";
import {
  digestEmailVerificationCode, generateEmailVerificationChallengeId, generateEmailVerificationCode, passwordResetPurpose,
} from "./email-verification/email-verification.otp.js";
import {
  createEmailVerificationRepository, type EmailVerificationRedis,
} from "./email-verification/email-verification.repository.js";
import type { EmailVerificationSettings } from "./email-verification/email-verification.service.js";

interface Options {
  db: Parameters<typeof withTransaction>[0];
  redis: EmailVerificationRedis;
  settings: EmailVerificationSettings;
  provider?: EmailProvider;
}

const confirmationEmail: RenderedEmail = {
  subject: "Your Argus password was changed",
  text: "Your Argus password was changed. If you did not make this change, contact support.",
  html: "<p>Your Argus password was changed. If you did not make this change, contact support.</p>",
};

function canResetPassword(
  account: UserCredentials | null,
): account is UserCredentials & { password_hash: string; email_verified_at: Date } {
  return account !== null && account.password_hash !== null && account.email_verified_at !== null;
}

export function createPasswordResetService({ db, redis, settings, provider }: Options) {
  const { email: emailConfig, secret } = settings;
  const challenges = createEmailVerificationRepository(redis, settings);
  const transport = provider ?? getEmailProvider(emailConfig);

  function digest(email: string, challengeId: string, otp: string, account: UserCredentials | null) {
    return digestEmailVerificationCode(secret, {
      email, challengeId, otp, purpose: passwordResetPurpose,
      account: account ? { id: account.id, authVersion: account.auth_version } : { id: "", authVersion: 0 },
    });
  }

  async function send(
    recipient: string, messageId: string, message: RenderedEmail, diagnose?: (stage: string, category: string) => void,
  ): Promise<void> {
    if (emailConfig.EMAIL_DELIVERY_MODE === "disabled" || !allowsEmailRecipient(emailConfig, recipient)) return;
    let stage = "provider_preflight";
    try {
      const result = await transport.sendEmail({
        ...message, sender: emailConfig.EMAIL_FROM, recipient,
        idempotencyKey: createEmailVerificationIdempotencyKey(messageId),
      }, new Date(), () => {
        stage = "resend";
        diagnose?.(stage, "dispatch_started");
      });
      diagnose?.(stage, result.kind === "accepted" ? "accepted" : result.code);
    } catch {
      diagnose?.(stage, "network_error");
      // Delivery is best-effort and cannot change the HTTP result or a committed password update.
    }
  }

  async function prepareAndSend(
    email: string, challengeId: string, otp: string, diagnose: (stage: string, category: string) => void,
  ): Promise<void> {
    if (!allowsEmailRecipient(emailConfig, email)) {
      diagnose("eligibility", emailConfig.EMAIL_DELIVERY_MODE === "disabled" ? "delivery_disabled" : "test_recipient_mismatch");
      return;
    }
    let stage = "eligibility";
    try {
      const credentials = await findUserCredentialsByEmail(db, email);
      if (!canResetPassword(credentials)) {
        const category = !credentials ? "account_missing"
          : credentials.password_hash === null ? "password_unavailable" : "email_unverified";
        diagnose(stage, category);
        return;
      }
      stage = "activation";
      if (!await challenges.setPasswordResetDigest(email, challengeId, digest(email, challengeId, otp, credentials))) {
        diagnose(stage, "superseded");
        return;
      }

      await send(email, challengeId, {
        subject: "Reset your Argus password",
        text: `Your Argus password reset code is ${otp}. It expires in 10 minutes.`,
        html: `<p>Your Argus password reset code is <strong>${otp}</strong>. It expires in 10 minutes.</p>`,
      }, diagnose);
    } catch {
      diagnose(stage, stage === "eligibility" ? "account_lookup_failed" : "storage_failed");
      // The generic response has already finished. Expired or superseded challenges are never rebound.
    }
  }

  async function requestPasswordReset(email: string, diagnose: (stage: string, category: string) => void = () => {}) {
    const challengeId = generateEmailVerificationChallengeId();
    const otp = generateEmailVerificationCode();
    // Every request reserves an unbound challenge and uses the same budgets before checking eligibility.
    const issued = await challenges.issuePasswordReset(email, challengeId, digest(email, challengeId, otp, null));
    diagnose("issuance", issued.status);
    if (issued.status !== "issued") return issued;
    return { challengeId, resendAfterSeconds: issued.resendAfterSeconds, deliver: () => prepareAndSend(email, challengeId, otp, diagnose) };
  }

  async function resetPassword({ email, challengeId, otp, newPassword }: ResetPasswordInput) {
    const credentials = await findUserCredentialsByEmail(db, email);
    const eligible = canResetPassword(credentials);
    const verified = await challenges.consumePasswordReset(email, challengeId, digest(email, challengeId, otp, eligible ? credentials : null));
    if (!verified || !eligible) return { updated: false } as const;

    const passwordHash = await hashPassword(newPassword);
    const updated = await withTransaction(db, async (client) => {
      const current = await lockUserCredentialsById(client, credentials.id);
      if (!canResetPassword(current) || current.email !== email || current.auth_version !== credentials.auth_version) return false;

      await updateUserPassword(client, current.id, passwordHash);
      await revokeUserSessions(client, current.id);
      return true;
    });
    if (!updated) return { updated: false } as const;
    return {
      updated: true,
      deliver: () => send(email, generateEmailVerificationChallengeId(), confirmationEmail),
    } as const;
  }

  return { requestPasswordReset, resetPassword };
}
