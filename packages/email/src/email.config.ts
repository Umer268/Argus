import { z } from "zod";

const mailbox = z.email();
const testDomain = "resend.dev";
const mailboxAddress = (value: string) => /^[^<>,]+ <([^<>]+)>$/.exec(value)?.[1] ?? value;
const sender = z.string().refine((value) =>
  !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(value) && mailbox.safeParse(mailboxAddress(value)).success,
);
const productionSender = sender.refine((value) => !mailboxAddress(value).toLowerCase().endsWith("@" + testDomain));
const apiKey = z.string().regex(/^[\x21-\x7E]+$/);
const timeoutMs = z.string().regex(/^\d+$/).transform(Number).pipe(z.int().min(1).max(60_000)).default(10_000);
const configSchema = z.discriminatedUnion("EMAIL_DELIVERY_MODE", [
  z.object({ EMAIL_DELIVERY_MODE: z.literal("disabled"), EMAIL_PROVIDER_TIMEOUT_MS: timeoutMs }),
  z.object({
    EMAIL_DELIVERY_MODE: z.literal("test"),
    EMAIL_PROVIDER_TIMEOUT_MS: timeoutMs,
    RESEND_API_KEY: apiKey,
    EMAIL_FROM: sender,
    RESEND_TEST_RECIPIENT: mailbox,
  }),
  z.object({
    EMAIL_DELIVERY_MODE: z.literal("production"),
    EMAIL_PROVIDER_TIMEOUT_MS: timeoutMs,
    RESEND_API_KEY: apiKey,
    EMAIL_FROM: productionSender,
  }),
]);

export type EmailConfig = z.infer<typeof configSchema>;
export type EnabledEmailConfig = Exclude<EmailConfig, { EMAIL_DELIVERY_MODE: "disabled" }>;

export function isEmailRecipient(recipient: string): boolean {
  return mailbox.safeParse(recipient).success;
}

export function allowsEmailRecipient(config: EmailConfig, recipient: string): boolean {
  return isEmailRecipient(recipient) && (config.EMAIL_DELIVERY_MODE === "production" ||
    (config.EMAIL_DELIVERY_MODE === "test" && recipient === config.RESEND_TEST_RECIPIENT));
}

export function parseEmailConfig(settings: NodeJS.ProcessEnv): EmailConfig {
  const result = configSchema.safeParse({
    ...settings,
    EMAIL_DELIVERY_MODE: settings.EMAIL_DELIVERY_MODE ?? "disabled",
  });
  if (result.success) return result.data;

  const fields = result.error.issues.map(({ path }) => path.join("."));
  throw new Error(`Invalid email configuration (${fields.join(", ")}).`);
}
