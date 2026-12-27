import { LogOut } from "lucide-react";
import { useSignOut } from "../../auth/useSignOut";
import { Button } from "../../ui";

export function SessionSection() {
  const signOut = useSignOut();

  return (
    <section className="dashboard-panel settings-panel settings-session" aria-labelledby="settings-session">
      <div><h2 id="settings-session">Session</h2><p className="settings-note">Sign out of Argus in this browser.</p></div>
      <Button size="small" onClick={signOut}><LogOut size={16} aria-hidden /> Sign out</Button>
    </section>
  );
}
