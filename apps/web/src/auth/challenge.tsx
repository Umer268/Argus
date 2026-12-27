import { useState, type FormEvent, type ReactNode } from "react";
import { requestOtp, type OtpChallenge } from "../api/client";
import { Button, Input } from "../ui";
import { FormError, formatWait, readForm, useSecondsUntil, useSubmission, type Submission } from "./form";

export interface Challenge {
  email: string;
  challengeId: string;
  expiresAt: number;
  resendAt: number;
}

export function challengeFor(email: string, result: OtpChallenge): Challenge {
  const now = Date.now();
  return {
    email,
    challengeId: result.challengeId,
    expiresAt: now + result.expiresInSeconds * 1000,
    resendAt: now + Math.max(result.resendCooldownSeconds, result.resendAfterSeconds ?? 0) * 1000,
  };
}

export function CodeForm({ challenge, form, purpose, onResend, onVerify, children }: {
  purpose: "signup" | "reset";
  challenge: Challenge;
  form: Submission;
  onResend: (challenge: Challenge) => void;
  onVerify: (otp: string, read: (name: string) => string, signal: AbortSignal) => Promise<void>;
  children?: ReactNode;
}) {
  const remaining = useSecondsUntil(challenge.expiresAt);
  const resendForm = useSubmission();
  const initialCooldown = useSecondsUntil(challenge.resendAt);
  const cooldown = Math.max(initialCooldown, resendForm.wait);
  const [otp, setOtp] = useState("");
  const expired = remaining === 0;
  const disabled = form.busy || resendForm.busy;

  function verify(event: FormEvent<HTMLFormElement>) {
    const read = readForm(event);
    if (disabled || form.wait || form.exhausted || Date.now() >= challenge.expiresAt) return;
    void form.run(signal => onVerify(otp, read, signal));
  }

  function resend() {
    if (Date.now() < challenge.resendAt) return;
    void resendForm.run(async signal => {
      const path = purpose === "reset" ? "/auth/forgot-password" : "/auth/signup/request-otp";
      const result = await requestOtp(path, challenge.email, signal);
      onResend(challengeFor(challenge.email, result));
      form.setError(undefined);
      setOtp("");
    });
  }

  return (
    <form onSubmit={verify}>
      <Input label="Six-digit code" name="otp" className="otp" type="text" inputMode="numeric"
        autoComplete="one-time-code" pattern="[0-9]{6}" required disabled={disabled}
        value={otp} onChange={event => setOtp(event.target.value.replace(/[^0-9]/g, "").slice(0, 6))}
        error={form.fieldError("otp")} aria-describedby="code-expiry" />
      <div className="timers">
        <span id="code-expiry">
          {expired ? "Code expired" : `Expires in ${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, "0")}`}
        </span>
        <button type="button" className="text-button" disabled={disabled || cooldown > 0} onClick={resend}>
          {cooldown ? `Resend in ${formatWait(cooldown)}` : "Resend code"}
        </button>
      </div>
      {children}
      {!resendForm.wait && <FormError message={resendForm.message} />}
      <FormError message={form.message} />
      <Button variant="primary" type="submit" disabled={disabled || !!form.wait || expired || form.exhausted}>
        {disabled ? "Please wait…" : purpose === "reset" ? "Reset password" : "Verify and create account"}
      </Button>
    </form>
  );
}
