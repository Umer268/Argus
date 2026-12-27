import { Link, useLocation, useNavigate } from "react-router";
import { Button } from "../ui";
import { useAuth } from "./AuthProvider";
import { GoogleButton } from "./GoogleButton";
import {
  EmailField, FormError, PasswordField, errorMessage, passwordError, readForm, useSubmission,
} from "./form";

function returnPath(from: unknown) {
  const fallback = "/app/dashboard";
  if (!from || typeof from !== "object" || !("pathname" in from)) return fallback;
  const { pathname, search, hash } = from as Partial<Location>;
  if (typeof pathname !== "string" || !/^\/app(?:\/|$)/.test(pathname)) return fallback;
  if (/[\\?#\x00-\x1f]/.test(pathname)) return fallback;
  const url = new URL(pathname, window.location.origin);
  if (!/^\/app(?:\/|$)/.test(url.pathname)) return fallback;
  if (typeof search === "string" && search.startsWith("?")) url.search = search;
  if (typeof hash === "string" && hash.startsWith("#")) url.hash = hash;
  return url.pathname + url.search + url.hash;
}

export function SignIn() {
  const auth = useAuth();
  const form = useSubmission();
  const navigate = useNavigate();
  const { state } = useLocation();

  function finish() {
    if (state?.createMonitor === true) {
      navigate("/#demo", { replace: true, state: { createMonitor: true } });
      return;
    }
    navigate(returnPath(state?.from), { replace: true });
  }

  return (
    <>
      <h1>Sign in to Argus</h1>
      {state?.notice && <p role="status">{state.notice}</p>}
      {auth.status === "unauthenticated" && auth.logoutFailed && (
        <div role="alert">
          Could not end the server session. Check your connection.{" "}
          <button className="text-button" type="button" onClick={() => void auth.logout()}>
            Retry logout
          </button>
        </div>
      )}
      {auth.status === "unauthenticated" && auth.error && <FormError message={errorMessage(auth.error)} />}
      <form onSubmit={event => {
        const read = readForm(event);
        const email = read("email").trim();
        const password = read("password");
        const error = passwordError(password);
        if (error) {
          form.setError(error);
          return;
        }
        void form.run(async signal => {
          await auth.login({ email, password }, signal);
          finish();
        });
      }}>
        <EmailField form={form} />
        <PasswordField form={form} name="password" label="Password" current />
        <Link to="/forgot-password" className="forgot">Forgot password?</Link>
        <FormError message={form.message} />
        <Button type="submit" variant="primary" disabled={form.busy || !!form.wait}>
          {form.busy ? "Signing in…" : "Sign in"}
        </Button>
      </form>
      <div className="separator">or</div>
      <GoogleButton form={form} onCredential={async (credential, signal) => {
        await auth.googleLogin(credential, signal);
        finish();
      }} />
      <p>New to Argus? <Link to="/signup">Sign up</Link></p>
    </>
  );
}
