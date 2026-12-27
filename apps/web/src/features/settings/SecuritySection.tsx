import { ChevronRight } from "lucide-react";
import { Link } from "react-router";
import type { SignInMethod } from "../../auth/session";

const methods: Record<SignInMethod, string> = { password: "Password", google: "Google" };

export function SecuritySection({ method, verified }: { method?: SignInMethod; verified: boolean }) {
  return (
    <section className="dashboard-panel settings-panel" aria-labelledby="settings-security">
      <h2 id="settings-security">Security</h2>
      <dl className="settings-details">
        <div><dt>Sign-in method for this session</dt><dd>{method ? methods[method] : "Unavailable"}</dd></div>
      </dl>
      {method === "password" && (verified ? (
        <div className="settings-actions">
          <Link to="/forgot-password" className="btn secondary small">Reset password <ChevronRight size={15} aria-hidden /></Link>
        </div>
      ) : <p className="settings-note">Password recovery requires a verified email address.</p>)}
    </section>
  );
}
