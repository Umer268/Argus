import { monitorMethods, type MonitorConfig } from "../../api/monitors";

export const defaultMonitorConfig: MonitorConfig = {
  name: "", url: "", method: "GET", interval_seconds: 60, timeout_ms: 5000,
  expected_status: 200, failure_threshold: 3, recovery_threshold: 2,
};

export const numericFields = [
  { name: "interval_seconds", label: "Check interval (seconds)", min: 30, max: 86400 },
  { name: "timeout_ms", label: "Request timeout (ms)", min: 100, max: 15000 },
  { name: "expected_status", label: "Expected status", min: 100, max: 599 },
  { name: "failure_threshold", label: "Failure threshold", min: 1, max: 20 },
  { name: "recovery_threshold", label: "Recovery threshold", min: 1, max: 20 },
] as const;

export type MonitorFieldErrors = Partial<Record<keyof MonitorConfig, string>>;

function validMonitorUrl(url: string) {
  const authority = /^https?:\/\/([^/?#]+)/i.exec(url)?.[1];
  return url.length <= 2048 && Boolean(authority && !authority.includes("@")) &&
    !/[\s\p{Cc}\\#]/u.test(url) && !/%(?![0-9a-f]{2})/i.test(url) && URL.canParse(url);
}

export function validateMonitorForm(data: FormData) {
  const name = String(data.get("name") ?? "").trim();
  const url = String(data.get("url") ?? "").trim();
  const method = monitorMethods.find(option => option === data.get("method"));
  const values = { ...defaultMonitorConfig, name, url, method: method ?? "GET" };
  const errors: MonitorFieldErrors = {};

  if (!name || [...name].length > 100 || name.includes("\0")) {
    errors.name = "Use 1 to 100 characters without NUL characters.";
  }
  if (!validMonitorUrl(url)) {
    errors.url = "Enter an HTTP or HTTPS URL up to 2,048 characters without credentials or a fragment.";
  }
  if (!method) errors.method = "Select GET or HEAD.";

  for (const { name, min, max } of numericFields) {
    const value = Number(data.get(name));
    if (!Number.isInteger(value) || value < min || value > max) {
      errors[name] = `Enter a whole number from ${min} to ${max}.`;
    } else {
      values[name] = value;
    }
  }
  return { values, errors };
}

export function changedMonitorFields(previous: MonitorConfig, values: MonitorConfig) {
  const keys = Object.keys(values) as (keyof MonitorConfig)[];
  return Object.fromEntries(keys.filter(key => values[key] !== previous[key]).map(key => [key, values[key]])) as Partial<MonitorConfig>;
}
