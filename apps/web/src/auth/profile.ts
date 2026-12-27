import type { User } from "../api/client";

export function profileInitials({ name, email }: Pick<User, "name" | "email">) {
  const words = (name?.trim() || email?.trim() || "").split(/\s+/).slice(0, 2);
  return words.map(word => Array.from(word)[0] ?? "").join("").toLocaleUpperCase() || "?";
}

export function hasVerifiedEmail({ email_verified_at }: Pick<User, "email_verified_at">) {
  return Boolean(email_verified_at && Number.isFinite(Date.parse(email_verified_at)));
}
