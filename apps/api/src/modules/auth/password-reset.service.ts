import {
  findUserCredentialsByEmail, lockUserCredentialsById, revokeUserSessions, updateUserPassword, withTransaction,
  type UserCredentials,
} from "@argus/database";
import {
  createEmailVerificationIdempotencyKey, getEmailProvider, type EmailProvider, type RenderedEmail,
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

function canResetPassword(account: UserCredentials | null): account is UserCredentials {
  return account !== null && account.password_hash !== null && account.email_verified_at !== null;
}

export function createPasswordResetService({ db, redis, settings, provider }: Options) {
  const { email: emailConfig, secret } = settings;
  const challenges = createEmailVerificationRepository(redis, settings);
  const transport = provider ?? getEmailProvider(emailConfig);

  function allowsDelivery(email: string) {
    return emailConfig.EMAIL_DELIVERY_MODE === "test" && email === emailConfig.RESEND_TEST_RECIPIENT;
  }

  function digest(email: string, challengeId: string, otp: string, account: UserCredentials | null) {
    return digestEmailVerificationCode(secret, {
      email, challengeId, otp, purpose: passwordResetPurpose,
      account: account ? { id: account.id, authVersion: account.auth_version } : { id: "", authVersion: 0 },
    });
  }

  async function send(recipient: string, messageId: string, message: RenderedEmail): Promise<void> {
    if (emailConfig.EMAIL_DELIVERY_MODE !== "test" || !allowsDelivery(recipient)) return;
    try {
      await transport.sendEmail({
        ...message, sender: emailConfig.EMAIL_FROM, recipient,
        idempotencyKey: createEmailVerificationIdempotencyKey(messageId),
      }, new Date());
    } catch {
      // Delivery is best-effort and cannot change the HTTP result or a committed password update.
    }
  }

  async function prepareAndSend(email: string, challengeId: string, otp: string): Promise<void> {
    if (!allowsDelivery(email)) return;
    try {
      const credentials = await findUserCredentialsByEmail(db, email);
      if (!canResetPassword(credentials)) return;
      if (!await challenges.setPasswordResetDigest(email, challengeId, digest(email, challengeId, otp, credentials))) return;

      await send(email, challengeId, {
        subject: "Reset your Argus password",
        text: `Your Argus password reset code is ${otp}. It expires in 10 minutes.`,
        html: `<p>Your Argus password reset code is <strong>${otp}</strong>. It expires in 10 minutes.</p>`,
      });
    } catch {
      // The generic response has already finished. Expired or superseded challenges are never rebound.
    }
  }

  async function requestPasswordReset(email: string) {
    const challengeId = generateEmailVerificationChallengeId();
    const otp = generateEmailVerificationCode();
    // Every request reserves an unbound challenge and uses the same budgets before checking eligibility.
    const issued = await challenges.issuePasswordReset(email, challengeId, digest(email, challengeId, otp, null));
    if (issued.status !== "issued") return issued;
    return { challengeId, deliver: () => prepareAndSend(email, challengeId, otp) };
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
