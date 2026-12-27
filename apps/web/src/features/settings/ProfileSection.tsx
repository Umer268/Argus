import { CircleCheck } from "lucide-react";
import { useState } from "react";
import type { User } from "../../api/client";
import { hasVerifiedEmail, profileInitials } from "../../auth/profile";

const joinedDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

function ProfileAvatar({ user }: { user: User }) {
  const [failed, setFailed] = useState(false);
  const src = user.avatar_url && URL.canParse(user.avatar_url) ? new URL(user.avatar_url) : null;
  if (!failed && src?.protocol === "https:" && !src.username && !src.password) {
    return <img className="settings-avatar" src={src.href} width="48" height="48" alt="Profile avatar"
      referrerPolicy="no-referrer" onError={() => setFailed(true)} />;
  }
  return <span role="img" aria-label="Profile initials" className="settings-avatar settings-avatar-fallback">{profileInitials(user)}</span>;
}

export function ProfileSection({ user }: { user: User }) {
  const memberSince = Number.isFinite(Date.parse(user.created_at)) ? joinedDate.format(new Date(user.created_at)) : null;
  const verified = hasVerifiedEmail(user);
  const verification = verified ? "Verified" : user.email_verified_at === null ? "Unverified" : "Unavailable";

  return (
    <section className="dashboard-panel settings-panel" aria-labelledby="settings-profile">
      <h2 id="settings-profile">Profile</h2>
      <div className="settings-profile">
        <ProfileAvatar key={user.avatar_url} user={user} />
        <div>
          <strong>{user.name?.trim() || "Name unavailable"}</strong>
          <p>{user.email?.trim() || "Email unavailable"}</p>
        </div>
      </div>
      <dl className="settings-details">
        <div><dt>Email verification</dt><dd className="settings-verification">
          {verified && <CircleCheck size={14} aria-hidden />} {verification}
        </dd></div>
        <div><dt>Member since</dt><dd>{memberSince ? <time dateTime={user.created_at}>{memberSince}</time> : "Unavailable"}</dd></div>
      </dl>
    </section>
  );
}
