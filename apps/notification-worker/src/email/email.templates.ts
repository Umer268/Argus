import { z } from "zod";
import type { RenderedEmail } from "./email.types.js";

/** Use the incident ID and the fields captured in the notification snapshot. */
export interface IncidentEmailTemplateData {
  readonly incidentId: string;
  readonly monitorId?: string;
  readonly monitorName?: string | null;
  readonly failureReason?: string | null;
  readonly startedAt?: string | null;
  readonly detectedAt?: string | null;
  readonly resolvedAt?: string | null;
}

const uuid = z.uuid();
const timestamp = z.iso.datetime();
const failureLabels = new Map([
  ["TIMEOUT", "Request timed out"],
  ["DNS_ERROR", "DNS lookup failed"],
  ["CONNECTION_ERROR", "Connection failed"],
  ["TLS_ERROR", "TLS connection failed"],
  ["UNEXPECTED_STATUS", "Unexpected HTTP status"],
  ["RESPONSE_TOO_LARGE", "Response exceeded the size limit"],
  ["NETWORK_ERROR", "Network request failed"],
]);
const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => entities[character]);
}

function cleanMonitorName(value: string): string {
  // A label can contain a pasted URL. Remove the URL or a bare query-bearing token before rendering.
  return value.replace(/(?:\b[a-z][\w+.-]*:)?\/\/[^\s<>"']+|[^\s<>"']*\?[^\s?&=<>"']+=[^\s<>"']+/giu, " ")
    .replace(/[\s\p{Cc}\p{Cf}]+/gu, " ").trim();
}

function formatTimestamp(value: string | null | undefined): string | undefined {
  if (timestamp.safeParse(value).success && value) return new Date(value).toISOString();
}

function formatDuration(durationMs: number): string {
  const totalSeconds = Math.floor(durationMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor(totalSeconds / 60) % 60;
  const seconds = totalSeconds % 60;
  return [hours && `${hours}h`, minutes && `${minutes}m`, `${seconds}s`].filter(Boolean).join(" ");
}

function renderIncidentEmail(data: IncidentEmailTemplateData, recovered: boolean): RenderedEmail {
  if (!uuid.safeParse(data.incidentId).success) throw new Error("Expected an incident UUID.");
  const heading = recovered ? "Incident resolved" : "Incident opened";
  const monitorName = cleanMonitorName(data.monitorName ?? "");
  const subject = `Argus: ${heading}${monitorName ? ` | ${monitorName}` : ""}`;

  const details = [["Incident ID", data.incidentId]];
  if (monitorName) details.push(["Monitor", monitorName]);
  else if (data.monitorId && uuid.safeParse(data.monitorId).success) details.push(["Monitor ID", data.monitorId]);

  const reason = failureLabels.get(data.failureReason ?? "");
  if (reason) details.push(["Failure reason", reason]);
  const detectedAt = formatTimestamp(data.detectedAt);
  if (detectedAt) details.push(["Detected at", detectedAt]);
  const resolvedAt = recovered ? formatTimestamp(data.resolvedAt) : undefined;
  if (resolvedAt) {
    details.push(["Recovered at", resolvedAt]);
    const startedAt = formatTimestamp(data.startedAt);
    if (startedAt) {
      const durationMs = Date.parse(resolvedAt) - Date.parse(startedAt);
      if (durationMs >= 0) details.push(["Incident duration", formatDuration(durationMs)]);
    }
  }

  const htmlDetails = details.map(([label, value]) => `<dt>${label}</dt><dd>${escapeHtml(value)}</dd>`).join("");
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><h1>${heading}</h1><dl>${htmlDetails}</dl></body></html>`;
  const text = [heading, "", ...details.map(([label, value]) => `${label}: ${value}`)].join("\n");
  return { subject, html, text };
}

export function renderIncidentOpenedEmail(data: IncidentEmailTemplateData): RenderedEmail {
  return renderIncidentEmail(data, false);
}

export function renderIncidentResolvedEmail(data: IncidentEmailTemplateData): RenderedEmail {
  return renderIncidentEmail(data, true);
}
