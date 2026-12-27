import { renderEmail } from "./base.template.js";
import { durationLabel, endpointOrigin, incidentLink, isUuid, monitorLabel, utcLabel, utcTimestamp } from "./template.utils.js";

/** Captured event data. Older notifications can omit the display fields. */
export interface IncidentEmailTemplateData {
  readonly incidentId: string;
  readonly monitorId?: string;
  readonly monitorName?: string | null;
  readonly endpointOrigin?: string | null;
  readonly httpStatus?: number | null;
  readonly failureReason?: string | null;
  readonly startedAt?: string | null;
  readonly detectedAt?: string | null;
  readonly resolvedAt?: string | null;
}

const failureLabels = new Map([
  ["TIMEOUT", "Request timed out"],
  ["DNS_ERROR", "DNS lookup failed"],
  ["CONNECTION_ERROR", "Connection failed"],
  ["TLS_ERROR", "TLS connection failed"],
  ["UNEXPECTED_STATUS", "Unexpected HTTP status"],
  ["RESPONSE_TOO_LARGE", "Response exceeded the size limit"],
  ["NETWORK_ERROR", "Network request failed"],
  ["UNKNOWN", "Check failed"],
]);

function renderIncidentEmail(data: IncidentEmailTemplateData, frontendOrigin: string | undefined, recovered: boolean) {
  if (!isUuid(data.incidentId)) throw new Error("Expected an incident UUID.");
  const title = recovered ? "Incident resolved" : "Incident opened";
  const name = monitorLabel(data.monitorName);
  const facts: [string, string][] = [];
  if (name) facts.push(["Monitor", name]);
  else if (isUuid(data.monitorId)) facts.push(["Monitor ID", data.monitorId]);
  facts.push(["Monitor status", recovered ? "Up · Recovered" : "Down"]);
  const endpoint = endpointOrigin(data.endpointOrigin);
  const startedAt = utcTimestamp(data.startedAt);
  if (recovered) {
    const recoveredAt = utcTimestamp(data.resolvedAt);
    if (recoveredAt) {
      facts.push(["Recovered at", utcLabel(recoveredAt)]);
      if (startedAt) {
        const duration = Date.parse(recoveredAt) - Date.parse(startedAt);
        if (duration >= 0) facts.push(["Incident duration", durationLabel(duration)]);
      }
    }
  } else {
    if (endpoint) facts.push(["Endpoint", endpoint]);
    const detectedAt = utcTimestamp(data.detectedAt);
    if (detectedAt) facts.push(["Detected at", utcLabel(detectedAt)]);
    if (startedAt) facts.push(["First observed failure", utcLabel(startedAt)]);
    const reason = failureLabels.get(data.failureReason ?? "");
    if (reason) facts.push(["Failure category", reason]);
    if (typeof data.httpStatus === "number" && Number.isInteger(data.httpStatus) && data.httpStatus >= 100 && data.httpStatus <= 599) {
      facts.push(["HTTP status", String(data.httpStatus)]);
    }
  }
  facts.push(["Incident ID", data.incidentId]);

  const url = incidentLink(data.incidentId, frontendOrigin);
  return renderEmail({
    title,
    subject: `Argus: ${title}${name ? ` | ${name}` : ""}`,
    tone: recovered ? "recovery" : "incident",
    description: recovered ? "Argus confirmed the monitor is responding again." : "Argus detected an outage after the monitor reached its failure threshold.",
    facts,
    action: url ? { label: "View incident", url } : undefined,
    note: url ? undefined : "Open Incidents in Argus to review this incident.",
  });
}

export function renderIncidentOpenedEmail(data: IncidentEmailTemplateData, frontendOrigin?: string) {
  return renderIncidentEmail(data, frontendOrigin, false);
}

export function renderIncidentResolvedEmail(data: IncidentEmailTemplateData, frontendOrigin?: string) {
  return renderIncidentEmail(data, frontendOrigin, true);
}
