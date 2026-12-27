import { z } from "zod";

const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const incidentId = z.uuid();
const timestamp = z.iso.datetime();
const timelineDate = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC", year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit",
});

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, character => entities[character]);
}

export function oneLine(value: string): string {
  return value.replace(/[\s\p{Cc}\p{Cf}]+/gu, " ").trim();
}

export function monitorLabel(value?: string | null): string {
  // Ignore pasted URLs and query-bearing tokens in user-defined monitor labels.
  return oneLine((value ?? "").replace(/(?:\b[a-z][\w+.-]*:)?\/\/[^\s<>"']+|[^\s<>"']*\?[^\s?&=<>"']+=[^\s<>"']+/giu, " "));
}

export function endpointOrigin(value?: string | null): string | undefined {
  if (!value || !URL.canParse(value)) return undefined;
  const url = new URL(value);
  if (url.protocol === "https:" || url.protocol === "http:") return url.origin;
}

export function trustedFrontendOrigin(value?: string | null): string | undefined {
  if (!value || !/^https?:\/\/[^/?#]+\/?$/i.test(value) || /[\\\s\p{Cc}\p{Cf}]/u.test(value) || !URL.canParse(value)) return undefined;
  const url = new URL(value);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.href !== `${url.origin}/`) return undefined;
  if (url.protocol === "https:" || (url.protocol === "http:" && loopback)) return url.origin;
}

export function incidentLink(id: string, frontendOrigin?: string): string | undefined {
  const origin = trustedFrontendOrigin(frontendOrigin);
  if (origin && incidentId.safeParse(id).success) return `${origin}/app/incidents/${id.toLowerCase()}`;
}

export function isUuid(id: unknown): id is string {
  return incidentId.safeParse(id).success;
}

export function utcTimestamp(value?: string | null): string | undefined {
  if (value && timestamp.safeParse(value).success && Number.isFinite(Date.parse(value))) {
    return new Date(value).toISOString();
  }
}

export function utcLabel(value: string): string {
  return `${timelineDate.format(new Date(value))} UTC`;
}

export function durationLabel(durationMs: number): string {
  const totalSeconds = Math.floor(durationMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor(totalSeconds / 60) % 60;
  const seconds = totalSeconds % 60;
  return [hours && `${hours}h`, minutes && `${minutes}m`, `${seconds}s`].filter(Boolean).join(" ");
}

export function otpExpiry(otp: string, ttlSeconds: number): string {
  if (typeof otp !== "string" || otp.length !== 6 || !/^[0-9]{6}$/.test(otp) || !Number.isSafeInteger(ttlSeconds) || ttlSeconds < 1) {
    throw new Error("Invalid email verification template input.");
  }
  const minutes = ttlSeconds % 60 === 0;
  const amount = minutes ? ttlSeconds / 60 : ttlSeconds;
  const unit = minutes ? "minute" : "second";
  return `${amount} ${unit}${amount === 1 ? "" : "s"}`;
}
