import { findUserByEmail } from "@argus/database";
import { createEmailVerificationIdempotencyKey, getEmailProvider, type EmailConfig, type EmailProvider, type SendEmailResult } from "@argus/email";
import { z } from "zod";
import { emailSchema } from "../auth.schemas.js";
import {
  digestEmailVerificationCode,
  emailVerificationCodePattern,
  generateEmailVerificationChallengeId,
  generateEmailVerificationCode,
  signupVerificationPurpose,
} from "./email-verification.otp.js";
import { createEmailVerificationRepository, type EmailVerificationRedis } from "./email-verification.repository.js";
import { renderEmailVerification } from "./email-verification.template.js";

const uuid = z.uuid();

export interface EmailVerificationSettings {
  email: EmailConfig;
  secret: Buffer;
  ttlSeconds: number;
  maxAttempts: number;
  resendCooldownSeconds: number;
  globalDailyLimit: number;
}

interface VerificationServiceOptions {
  db: Parameters<typeof findUserByEmail>[0];
  redis: EmailVerificationRedis;
  settings: EmailVerificationSettings;
  provider?: EmailProvider;
}

interface SignupChallenge {
  email: string;
  challengeId: string;
}

type VerificationResult = ({ status: "verified" } & SignupChallenge)
  | { status: "invalid_code" | "attempts_exhausted" };

type Diagnose = (stage: string, category: string) => void;

type SignupOtpRequestResult = {
  status: "sent" | "accepted" | "delivery_uncertain" | "delivery_failed" | "superseded";
  challengeId: string;
  resendAfterSeconds?: number;
  deliver?: () => Promise<void>;
} | { status: "cooldown" | "rate_limited" | "verification_in_progress"; retryAfterSeconds: number }
  | { status: "invalid_email" | "delivery_disabled" };

export function createEmailVerificationService({ db, redis, settings, provider }: VerificationServiceOptions) {
  const { email: emailConfig, secret, ttlSeconds, maxAttempts, resendCooldownSeconds, globalDailyLimit } = settings;
  if (secret.length < 32 || !Number.isSafeInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > 600 ||
    !Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 5 ||
    !Number.isSafeInteger(resendCooldownSeconds) || resendCooldownSeconds < 60 ||
    !Number.isSafeInteger(globalDailyLimit) || globalDailyLimit < 1) {
    throw new Error("Invalid email verification security settings.");
  }
  const challenges = createEmailVerificationRepository(redis, settings);
  const transport = provider ?? getEmailProvider(emailConfig);

  async function requestSignupOtp(address: string, diagnose: Diagnose = () => {}): Promise<SignupOtpRequestResult> {
    const parsed = emailSchema.safeParse(address);
    if (!parsed.success) {
      diagnose("validation", "invalid_email");
      return { status: "invalid_email" };
    }
    const email = parsed.data;
    if (emailConfig.EMAIL_DELIVERY_MODE === "disabled") {
      diagnose("configuration", "delivery_disabled");
      return { status: "delivery_disabled" };
    }

    const challengeId = generateEmailVerificationChallengeId();

    async function eligible() {
      if (emailConfig.EMAIL_DELIVERY_MODE === "test" && email !== emailConfig.RESEND_TEST_RECIPIENT) {
        diagnose("eligibility", "test_recipient_mismatch");
        return false;
      }
      try {
        if (await findUserByEmail(db, email)) {
          diagnose("eligibility", "account_exists");
          return false;
        }
        return true;
      } catch (error) {
        diagnose("eligibility", "account_lookup_failed");
        throw error;
      }
    }

    async function issue(digest: string, reserve = false) {
      try {
        const issued = await challenges.issue(email, challengeId, digest, reserve);
        diagnose("issuance", issued.status);
        return issued;
      } catch (error) {
        diagnose("issuance", "storage_failed");
        throw error;
      }
    }

    if (emailConfig.EMAIL_DELIVERY_MODE === "production") {
      // Reserve identically for all addresses. Account lookup and delivery run after the response.
      const issued = await issue("", true);
      if (issued.status !== "issued") return issued;
      return {
        status: "accepted",
        challengeId,
        resendAfterSeconds: issued.resendAfterSeconds,
        deliver: async () => {
          if (!await eligible()) return;
          const otp = generateEmailVerificationCode();
          const digest = digestEmailVerificationCode(secret, { challengeId, email, otp, purpose: signupVerificationPurpose });
          try {
            if (!await challenges.activateSignupOtp(email, challengeId, digest)) {
              diagnose("activation", "superseded");
              return;
            }
          } catch (error) {
            diagnose("activation", "storage_failed");
            throw error;
          }
          await sendOtp(email, challengeId, otp, emailConfig.EMAIL_FROM, diagnose);
        },
      };
    }

    const otp = await eligible() ? generateEmailVerificationCode() : null;
    // Requests we cannot deliver follow the same email limits using an unverifiable challenge ID.
    const digest = otp === null ? "" : digestEmailVerificationCode(secret, {
      challengeId, email, otp, purpose: signupVerificationPurpose,
    });
    const issued = await issue(digest);
    if (issued.status !== "issued") return issued;
    const result = otp === null
      ? { status: "accepted" as const, challengeId }
      : await sendOtp(email, challengeId, otp, emailConfig.EMAIL_FROM, diagnose);
    return issued.resendAfterSeconds ? { ...result, resendAfterSeconds: issued.resendAfterSeconds } : result;
  }

  async function sendOtp(
    email: string, challengeId: string, otp: string, sender: string, diagnose: Diagnose,
  ): Promise<Extract<SignupOtpRequestResult, { challengeId: string }>> {
    let delivery: SendEmailResult;
    let stage = "provider_preflight";
    try {
      delivery = await transport.sendEmail({
        ...renderEmailVerification(otp, ttlSeconds), sender, recipient: email,
        idempotencyKey: createEmailVerificationIdempotencyKey(challengeId),
      }, new Date(), () => {
        stage = "resend";
        diagnose(stage, "dispatch_started");
      });
    } catch {
      delivery = { kind: "uncertain", code: "network_error" };
    }
    diagnose(stage, delivery.kind === "accepted" ? "accepted" : delivery.code);
    if (delivery.kind === "accepted" || delivery.kind === "uncertain" ||
      delivery.code === "temporary_provider_failure" || delivery.code === "concurrent_idempotent_requests") {
      if (!await challenges.isCurrent(email, challengeId)) return { status: "superseded", challengeId };
      return { status: delivery.kind === "accepted" ? "sent" : "delivery_uncertain", challengeId };
    }
    await challenges.remove(email, challengeId, "pending");
    return { status: "delivery_failed", challengeId };
  }

  async function verifySignupOtp(address: string, challengeId: string, otp: string): Promise<VerificationResult> {
    const parsed = emailSchema.safeParse(address);
    if (!parsed.success || !uuid.safeParse(challengeId).success ||
        typeof otp !== "string" || !emailVerificationCodePattern.test(otp)) {
      return { status: "invalid_code" };
    }
    const email = parsed.data;
    challengeId = challengeId.toLowerCase();
    const digest = digestEmailVerificationCode(secret, {
      challengeId, email, otp, purpose: signupVerificationPurpose,
    });
    const status = await challenges.validate(email, challengeId, digest);
    return status === "validated" ? { status: "verified", email, challengeId } : { status };
  }

  async function finalizeSignupOtp({ email, challengeId }: SignupChallenge): Promise<void> {
    await challenges.remove(email, challengeId, "validated");
  }

  return { requestSignupOtp, verifySignupOtp, finalizeSignupOtp };
}
