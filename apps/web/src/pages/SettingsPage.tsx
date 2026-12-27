import { useOutletContext } from "react-router";
import type { User } from "../api/client";
import { useAuth } from "../auth/AuthProvider";
import { hasVerifiedEmail } from "../auth/profile";
import { DataRetentionSection } from "../features/settings/DataRetentionSection";
import { MonitorUsage } from "../features/settings/MonitorUsage";
import { ProfileSection } from "../features/settings/ProfileSection";
import { SecuritySection } from "../features/settings/SecuritySection";
import { SessionSection } from "../features/settings/SessionSection";

export function SettingsPage() {
  const user = useOutletContext<User>();
  const auth = useAuth();

  return (
    <>
      <div className="dashboard-heading"><div><h1>Settings</h1><p>Review your account and monitor usage.</p></div></div>
      <div className="settings-grid">
        <div>
          <ProfileSection user={user} />
          <SecuritySection method={auth.status === "authenticated" ? auth.signInMethod : undefined} verified={hasVerifiedEmail(user)} />
        </div>
        <div>
          <MonitorUsage userId={user.id} />
          <DataRetentionSection />
        </div>
        <SessionSection />
      </div>
    </>
  );
}
