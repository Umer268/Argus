const numeric = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

export const count = (value: number) => numeric.format(value);
export const latency = (value: number | null | undefined) =>
  value == null ? "Unavailable" : `${numeric.format(value)} ms`;

export function uptime(value: number | null) {
  if (value == null) return "Unavailable";
  if (value > 99.99 && value < 100) return ">99.99%";
  if (value > 0 && value < 0.01) return "<0.01%";
  return `${numeric.format(value)}%`;
}

const dateParts = { day: "numeric", month: "short" } as const;
const timeParts = { hour: "2-digit", minute: "2-digit" } as const;

export const day = new Intl.DateTimeFormat(undefined, dateParts);
export const hour = new Intl.DateTimeFormat(undefined, timeParts);
export const clockWithSeconds = new Intl.DateTimeFormat(undefined, { ...timeParts, second: "2-digit" });
const timestamp = new Intl.DateTimeFormat(undefined, { ...dateParts, ...timeParts });
const secondsTimestamp = new Intl.DateTimeFormat(undefined, { ...dateParts, ...timeParts, second: "2-digit" });
const fullTimestamp = new Intl.DateTimeFormat(undefined, { ...dateParts, ...timeParts, second: "2-digit", year: "numeric" });
const zonedTimestamp = new Intl.DateTimeFormat(undefined, { ...dateParts, ...timeParts, timeZoneName: "short" });

export const dateTime = (value: string) => timestamp.format(new Date(value));
export const dateTimeWithSeconds = (value: string) => secondsTimestamp.format(new Date(value));
export const fullDateTime = (value: string) => fullTimestamp.format(new Date(value));
export const zonedDateTime = (value: string) => zonedTimestamp.format(new Date(value));

export function localDateKey(value: string) {
  const date = new Date(value);
  return [String(date.getFullYear()).padStart(4, "0"), String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0")].join("-");
}

export function parseLocalDateTime(value: string) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return undefined;
  // Round-trip the wall time to catch times skipped when daylight saving starts.
  const wallTime = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return wallTime.toISOString().slice(0, -1).startsWith(value) ? date : undefined;
}

export function intervalLabel(seconds: number) {
  if (seconds % 86400 === 0) return `${seconds / 86400} d`;
  if (seconds % 3600 === 0) return `${seconds / 3600} h`;
  if (seconds % 60 === 0) return `${seconds / 60} min`;
  return `${seconds} s`;
}
