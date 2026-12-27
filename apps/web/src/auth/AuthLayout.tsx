import { useEffect, useState } from "react";
import { Link, Outlet, useLocation } from "react-router";
import { Brand } from "../layouts";
import { WaveBackground } from "../landing/WaveBackground";
import { Card } from "../ui";
import { useAuth } from "./AuthProvider";
import type { Challenge } from "./challenge";
import "./auth.css";

export interface RecoveryContext {
  reset: Challenge | null;
  setReset: (challenge: Challenge | null) => void;
}

export function AuthLayout() {
  const auth = useAuth();
  const { pathname } = useLocation();
  const showHomeLink = pathname === "/signin" || pathname === "/signup";
  const [reset, setReset] = useState<Challenge | null>(null);
  useEffect(() => {
    if (pathname !== "/reset-password") setReset(null);
  }, [pathname]);

  return (
    <main className="auth-page">
      <WaveBackground />
      <Card className="auth-card">
        <Brand />
        {auth.status === "loading" ? (
          <p role="status">Checking your session…</p>
        ) : (
          <Outlet context={{ reset, setReset } satisfies RecoveryContext} />
        )}
        {showHomeLink && <Link className="auth-back" to="/">Back to home page</Link>}
      </Card>
    </main>
  );
}
