import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { authPost, requestOtp, type LoginInput } from "../api/client";
import { Button, Input } from "../ui";
import { challengeFor, CodeForm, type Challenge } from "./challenge";
import {
  EmailField, FormError, NewPasswordFields, passwordError, readForm, useSubmission,
} from "./form";

export function SignUp() {
  const form = useSubmission();
  const navigate = useNavigate();
  const [pending, setPending] = useState<(LoginInput & { name: string }) | null>(null);
  const [challenge, setChallenge] = useState<Challenge | null>(null);

  if (pending && challenge) {
    return (
      <>
        <h1>Verify your email</h1>
        <p>If {pending.email} is eligible for signup, a verification code will arrive by email.</p>
        <CodeForm purpose="signup" challenge={challenge} form={form} onResend={setChallenge}
          onVerify={async (otp, _, signal) => {
            await authPost("/auth/signup", { ...pending, challengeId: challenge.challengeId, otp }, signal);
            setPending(null);
            setChallenge(null);
            navigate("/signin", { replace: true, state: { notice: "Account created. Sign in to continue." } });
          }} />
        <button className="text-button" type="button" disabled={form.busy} onClick={() => {
          form.setError(undefined);
          setPending({ ...pending, password: "" });
          setChallenge(null);
        }}>
          Change email
        </button>
        <p>Already have an account? <Link to="/signin">Sign in</Link></p>
      </>
    );
  }

  return (
    <>
      <h1>Create your account</h1>
      <p>Choose a password with 15 to 128 characters.</p>
      <form onSubmit={event => {
        const read = readForm(event);
        const name = read("name").trim();
        const email = read("email").trim();
        const password = read("password");
        const error = !name || Array.from(name).length > 100
          ? "Enter a name with 1 to 100 characters."
          : passwordError(password, read("confirmation"));
        if (error) {
          form.setError(error);
          return;
        }
        void form.run(async signal => {
          const result = await requestOtp("/auth/signup/request-otp", email, signal);
          setPending({ name, email, password });
          setChallenge(challengeFor(email, result));
        });
      }}>
        <Input label="Name" name="name" autoComplete="name" defaultValue={pending?.name}
          required disabled={form.busy} error={form.fieldError("name")} />
        <EmailField form={form} email={pending?.email} />
        <NewPasswordFields form={form} name="password" />
        <FormError message={form.message} />
        <Button variant="primary" type="submit" disabled={form.busy || !!form.wait}>
          {form.busy ? "Requesting code…" : "Send verification code"}
        </Button>
      </form>
      <p>Already have an account? <Link to="/signin">Sign in</Link></p>
    </>
  );
}
