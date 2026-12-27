import { Link, Navigate, useNavigate, useOutletContext } from "react-router";
import { authPost, requestOtp } from "../api/client";
import { Button } from "../ui";
import { useAuth } from "./AuthProvider";
import type { RecoveryContext } from "./AuthLayout";
import { challengeFor, CodeForm } from "./challenge";
import {
  EmailField, FormError, NewPasswordFields, passwordError, readForm, useSubmission,
} from "./form";

export function ForgotPassword() {
  const form = useSubmission();
  const { setReset } = useOutletContext<RecoveryContext>();
  const navigate = useNavigate();

  return (
    <>
      <h1>Forgot password?</h1>
      <p>Enter your email to request a password reset code.</p>
      <form onSubmit={event => {
        const email = readForm(event)("email").trim();
        void form.run(async signal => {
          const result = await requestOtp("/auth/forgot-password", email, signal);
          setReset(challengeFor(email, result));
          navigate("/reset-password", { replace: true });
        });
      }}>
        <EmailField form={form} />
        <FormError message={form.message} />
        <Button type="submit" variant="primary" disabled={form.busy || !!form.wait}>
          {form.busy ? "Requesting code…" : "Send reset code"}
        </Button>
      </form>
      <Link to="/signin">Back to sign in</Link>
    </>
  );
}

export function ResetPassword() {
  const form = useSubmission();
  const auth = useAuth();
  const navigate = useNavigate();
  const { reset, setReset } = useOutletContext<RecoveryContext>();
  if (!reset) return <Navigate to="/forgot-password" replace />;
  const { email, challengeId } = reset;

  return (
    <>
      <h1>Reset password</h1>
      <p>If an account is eligible for a password reset, a code will arrive at {email}.</p>
      <p>Choose a password with 15 to 128 characters.</p>
      <CodeForm purpose="reset" challenge={reset} form={form} onResend={setReset} onVerify={async (otp, read, signal) => {
        const newPassword = read("newPassword");
        const error = passwordError(newPassword, read("confirmation"));
        if (error) {
          form.setError(error);
          return;
        }
        await authPost("/auth/reset-password", { email, challengeId, otp, newPassword }, signal);
        void auth.logout();
        navigate("/signin", { replace: true, state: { notice: "Password updated. Sign in with your new password." } });
      }}>
        <NewPasswordFields form={form} name="newPassword" />
      </CodeForm>
      <Link to="/forgot-password">Use a different email</Link>
    </>
  );
}
