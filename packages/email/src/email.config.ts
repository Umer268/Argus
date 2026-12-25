import { z } from "zod";

const mailbox = z.email();
const sender = z.string().refine((value) => {
  if (/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(value)) return false;
  const address = /^[^<>,]+ <([^<>]+)>$/.exec(value)?.[1] ?? value;
  return mailbox.safeParse(address).success;
});
const timeoutMs = z.string().regex(/^\d+$/).transform(Number).pipe(z.int().min(1).max(60_000)).default(10_000);
const configSchema = z.discriminatedUnion("EMAIL_DELIVERY_MODE", [
  z.object({ EMAIL_DELIVERY_MODE: z.literal("disabled"), EMAIL_PROVIDER_TIMEOUT_MS: timeoutMs }),
  z.object({
    EMAIL_DELIVERY_MODE: z.literal("test"),
    EMAIL_PROVIDER_TIMEOUT_MS: timeoutMs,
    RESEND_API_KEY: z.string().regex(/^[\x21-\x7E]+$/),
    EMAIL_FROM: sender,
    RESEND_TEST_RECIPIENT: mailbox,
  }),
]);

export type EmailConfig = z.infer<typeof configSchema>;

export function parseEmailConfig(settings: NodeJS.ProcessEnv): EmailConfig {
  const result = configSchema.safeParse({
    ...settings,
    EMAIL_DELIVERY_MODE: settings.EMAIL_DELIVERY_MODE ?? "disabled",
  });
  if (result.success) return result.data;

  const fields = result.error.issues.map(({ path }) => path.join("."));
  throw new Error(`Invalid email configuration (${fields.join(", ")}).`);
}
