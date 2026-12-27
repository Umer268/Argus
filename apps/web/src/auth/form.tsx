import { Eye, EyeOff } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ApiError } from "../api/client";
import { Input } from "../ui";

const messages: Record<string, string> = {
  network_error: "Check your connection and try again.",
  invalid_credentials: "The email or password is incorrect.",
  invalid_signup_otp: "This code is invalid or expired. Check it or request a new one.",
  invalid_password_reset: "This code is invalid or expired. Check it or request a new one.",
  signup_otp_attempts_exhausted: "Too many attempts. Request a new code.",
  account_already_exists: "An account already exists for this email. Sign in with your original method.",
  invalid_google_challenge: "Your Google sign-in expired. Try again.",
  invalid_google_credential: "Google sign-in could not be verified. Try again.",
  rate_limit_exceeded: "Too many requests. Try again later.",
  invalid_request_body: "Check the information you entered and try again.",
};

export function errorMessage(error: unknown) {
  if (!(error instanceof ApiError)) return "Unable to complete the request. Try again.";
  if (error.status === 409) return messages.account_already_exists;
  if (error.status === 429 && error.retryAfter) return "Too many requests. Wait before trying again.";
  if (error.status >= 500) return "The service is temporarily unavailable. Try again later.";
  return messages[error.code] ?? "Unable to complete the request. Try again.";
}

export function useSecondsUntil(deadline: number) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    setNow(Date.now());
    if (deadline <= Date.now()) return;
    const timer = window.setInterval(() => {
      setNow(Date.now());
      if (Date.now() >= deadline) window.clearInterval(timer);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [deadline]);
  return Math.max(0, Math.ceil((deadline - now) / 1000));
}

export function formatWait(seconds: number) {
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

export function useSubmission() {
  const active = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | ApiError>();
  const [retryAt, setRetryAt] = useState(0);
  const wait = useSecondsUntil(retryAt);

  useEffect(() => () => active.current?.abort(), []);

  async function run(action: (signal: AbortSignal) => Promise<void>) {
    if (active.current || Date.now() < retryAt) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError(undefined);
    try {
      await action(controller.signal);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof ApiError && error.retryAfter) {
        setRetryAt(Date.now() + error.retryAfter * 1000);
      } else {
        setError(error instanceof ApiError ? error : errorMessage(error));
      }
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const fieldError = (name: string) =>
    error instanceof ApiError && Array.isArray(error.details) && error.details.some(detail => detail.field === name)
      ? "Check this field."
      : undefined;

  return {
    busy, wait, run, fieldError, setError,
    exhausted: error instanceof ApiError && error.code === "signup_otp_attempts_exhausted",
    message: wait ? `Try again in ${formatWait(wait)}.` : error instanceof ApiError ? errorMessage(error) : error ?? "",
  };
}

export type Submission = ReturnType<typeof useSubmission>;

export function FormError({ message }: { message: string }) {
  return message ? <p role="alert">{message}</p> : null;
}

export function EmailField({ form, email = "" }: { form: Submission; email?: string }) {
  return (
    <Input label="Email" name="email" type="email" autoComplete="username"
      defaultValue={email} required maxLength={255} disabled={form.busy}
      error={form.fieldError("email")} />
  );
}

export function PasswordField({ form, name, label, current = false }: {
  form: Submission;
  name: string;
  label: string;
  current?: boolean;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <Input label={label} name={name} type={visible ? "text" : "password"}
      autoComplete={current ? "current-password" : "new-password"}
      required disabled={form.busy} error={form.fieldError(name)}
      endAdornment={
        <button type="button" className="visibility" aria-label={`${visible ? "Hide" : "Show"} ${label.toLowerCase()}`}
          onClick={() => setVisible(!visible)}>
          {visible ? <EyeOff size={17} aria-hidden /> : <Eye size={17} aria-hidden />}
        </button>
      } />
  );
}

export function NewPasswordFields({ form, name }: { form: Submission; name: "password" | "newPassword" }) {
  return (
    <>
      <PasswordField form={form} name={name} label={name === "password" ? "Password" : "New password"} />
      <PasswordField form={form} name="confirmation" label="Confirm password" />
    </>
  );
}

export function readForm(event: FormEvent<HTMLFormElement>) {
  event.preventDefault();
  const data = new FormData(event.currentTarget);
  return (field: string) => String(data.get(field) ?? "");
}

export function passwordError(password: string, confirmation?: string) {
  const length = Array.from(password).length;
  if (length > 128 || (confirmation !== undefined && length < 15)) {
    return "Use a password with 15 to 128 characters.";
  }
  if (confirmation !== undefined && confirmation !== password) return "Passwords do not match.";
  return "";
}
