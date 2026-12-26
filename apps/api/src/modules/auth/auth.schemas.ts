import { z } from "zod";
import { emailVerificationCodePattern } from "./email-verification/email-verification.otp.js";

export const emailSchema = z.string().trim().toLowerCase().max(255).pipe(z.email()).meta({
  format: "email",
  description: "Whitespace is trimmed and the address is lowercased before validation. The normalized address is limited to 255 characters.",
});

function characterLength(minimum: number, maximum: number) {
  return (value: string, context: z.RefinementCtx): void => {
    const length = Array.from(value).length;
    if (length < minimum) {
      context.addIssue({ code: "too_small", origin: "string", minimum, inclusive: true });
    } else if (length > maximum) {
      context.addIssue({ code: "too_big", origin: "string", maximum, inclusive: true });
    }
  };
}

function passwordSchema(minimum: number, maximum: number) {
  return z.string().superRefine(characterLength(minimum, maximum)).meta({
    minLength: minimum, maxLength: maximum, format: "password",
  });
}

const passwordPolicy = passwordSchema(15, 128);
const otpSchema = z.string().length(6).regex(emailVerificationCodePattern);

export const requestSignupOtpSchema = z.strictObject({ email: emailSchema });
export const forgotPasswordSchema = requestSignupOtpSchema;

export const resetPasswordSchema = z.strictObject({
  email: emailSchema,
  challengeId: z.uuid().transform((id) => id.toLowerCase()),
  otp: otpSchema,
  newPassword: passwordPolicy,
});

export const signupSchema = z.strictObject({
  name: z.string().trim().superRefine(characterLength(1, 100)).meta({ description: "1 to 100 Unicode characters after trimming." }),
  email: emailSchema,
  password: passwordPolicy,
  challengeId: z.uuid(),
  otp: otpSchema,
});

export const loginSchema = z.strictObject({
  email: emailSchema,
  password: passwordSchema(1, 128),
});

export const emptyAuthBodySchema = z.strictObject({}).default({});

export const googleLoginSchema = z.strictObject({
  credential: z.string().min(1),
});

export type SignupInput = z.infer<typeof signupSchema>;
export type RequestSignupOtpInput = z.infer<typeof requestSignupOtpSchema>;
export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>;
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type GoogleLoginInput = z.infer<typeof googleLoginSchema>;
