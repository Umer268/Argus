import { useEffect, useRef, useState } from "react";
import { ApiError, authPost } from "../api/client";
import { Button } from "../ui";
import { errorMessage, useSecondsUntil, type Submission } from "./form";

interface GoogleIdentity {
  initialize(options: {
    client_id: string;
    nonce: string;
    callback: (response: { credential?: string }) => void;
  }): void;
  renderButton(element: HTMLElement, options: {
    theme: "outline";
    shape: "rectangular";
    size: "large";
    width: number;
    click_listener: () => void;
  }): void;
}

declare global {
  interface Window {
    google?: { accounts: { id: GoogleIdentity } };
  }
}

let loading: Promise<GoogleIdentity> | undefined;

function loadGoogle() {
  if (window.google) return Promise.resolve(window.google.accounts.id);
  if (loading) return loading;
  loading = new Promise<GoogleIdentity>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true;
    const timeout = window.setTimeout(fail, 15000);
    function fail() {
      clearTimeout(timeout);
      script.remove();
      loading = undefined;
      reject(new Error("Google Identity Services unavailable"));
    }
    script.onerror = fail;
    script.onload = () => {
      clearTimeout(timeout);
      if (window.google) resolve(window.google.accounts.id);
      else fail();
    };
    document.head.append(script);
  });
  return loading;
}

export function GoogleButton({ form, onCredential }: {
  form: Submission;
  onCredential: (credential: string, signal: AbortSignal) => Promise<void>;
}) {
  const clientId = import.meta.env.VITE_GOOGLE_CLIENT_ID;
  const container = useRef<HTMLDivElement>(null);
  const [attempt, setAttempt] = useState<number | null>(0);
  const [message, setMessage] = useState("");
  const [ready, setReady] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [retryAt, setRetryAt] = useState(0);
  const wait = useSecondsUntil(retryAt);
  const submit = useRef({ form, onCredential });
  useEffect(() => { submit.current = { form, onCredential }; });

  useEffect(() => {
    if (!clientId || attempt === null) return;
    const element = container.current!;
    const controller = new AbortController();
    const { signal } = controller;
    let timeout: number;
    let resize: ResizeObserver | undefined;
    setReady(false);
    setWaiting(false);
    setMessage("");

    function fail(message: string) {
      if (signal.aborted) return;
      controller.abort();
      clearTimeout(timeout);
      resize?.disconnect();
      element.replaceChildren();
      setReady(false);
      setWaiting(false);
      setMessage(message);
    }

    async function prepare() {
      const google = await loadGoogle();
      signal.throwIfAborted();
      const { nonce } = await authPost("/auth/google/challenge", {}, signal);
      signal.throwIfAborted();
      timeout = window.setTimeout(() => fail("Your Google sign-in expired. Try again."), 300000);
      google.initialize({
        client_id: clientId,
        nonce,
        callback: ({ credential }) => {
          if (signal.aborted) return;
          if (!credential) return fail("Google sign-in was cancelled. Try again.");
          fail("Request a new Google sign-in to try again.");
          const { form, onCredential } = submit.current;
          void form.run(signal => onCredential(credential, signal));
        },
      });
      let width = -1;
      function renderButton() {
        if (signal.aborted || width === element.clientWidth) return;
        width = element.clientWidth;
        element.replaceChildren();
        google.renderButton(element, {
          theme: "outline", shape: "rectangular", size: "large", width,
          click_listener: () => setWaiting(true),
        });
      }
      renderButton();
      if (typeof ResizeObserver !== "undefined") {
        resize = new ResizeObserver(renderButton);
        resize.observe(element);
      }
      setReady(true);
    }

    void prepare().catch(error => {
      if (signal.aborted) return;
      if (error instanceof ApiError && error.retryAfter) setRetryAt(Date.now() + error.retryAfter * 1000);
      fail(errorMessage(error));
    });
    return () => {
      controller.abort();
      clearTimeout(timeout);
      resize?.disconnect();
      element.replaceChildren();
    };
  }, [attempt, clientId]);

  const disabled = form.busy || !!form.wait || !!wait;
  return (
    <div className="google">
      <div ref={container} className="google-button" inert={disabled || waiting} />
      {waiting && (
        <button className="text-button mt-3" type="button" onClick={() => {
          setAttempt(null);
          setWaiting(false);
          setReady(false);
          setMessage("Google sign-in was cancelled. Try again.");
        }}>
          Cancel Google sign-in
        </button>
      )}
      {!ready && clientId && !message && <p role="status">Loading Google sign-in…</p>}
      {!ready && (!clientId || message) && (
        <Button disabled={disabled || !clientId || !message} onClick={() => setAttempt((attempt ?? 0) + 1)}>
          Sign in with Google
        </Button>
      )}
      {message && !form.busy && <p role="status">{wait ? `Try again in ${wait}s.` : message}</p>}
    </div>
  );
}
