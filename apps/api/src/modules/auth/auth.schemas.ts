import { z } from "zod";
import { emailVerificationCodePattern } from "./email-verification/email-verification.otp.js";

export const emailSchema = z.string().trim().toLowerCase().max(255).pipe(z.email());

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

export const requestSignupOtpSchema = z.strictObject({ email: emailSchema });

export const signupSchema = z.strictObject({
  name: z.string().trim().superRefine(characterLength(1, 100)),
  email: emailSchema,
  password: z.string().superRefine(characterLength(15, 128)),
  challengeId: z.uuid(),
  otp: z.string().length(6).regex(emailVerificationCodePattern),
});

export const loginSchema = z.strictObject({
  email: emailSchema,
  password: z.string().superRefine(characterLength(1, 128)),
});

export const emptyAuthBodySchema = z.strictObject({}).default({});

export const googleLoginSchema = z.strictObject({
  credential: z.string().min(1),
});

export type SignupInput = z.infer<typeof signupSchema>;
export type RequestSignupOtpInput = z.infer<typeof requestSignupOtpSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type GoogleLoginInput = z.infer<typeof googleLoginSchema>;
