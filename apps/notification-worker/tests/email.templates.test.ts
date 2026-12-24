import { expect, test } from "vitest";
import {
  renderIncidentOpenedEmail,
  renderIncidentResolvedEmail,
  type IncidentEmailTemplateData,
} from "../src/email/email.templates.js";

const incident = Object.freeze({
  incidentId: "34c9f02e-abd9-4f57-93da-3b39f60823bc",
  monitorId: "8356ee43-9161-4a57-9268-5db0bf6bffb8",
  monitorName: "Payments API",
  failureReason: "UNEXPECTED_STATUS",
  startedAt: "2026-12-24T10:00:00.000Z",
  detectedAt: "2026-12-24T10:05:00.000Z",
  resolvedAt: "2026-12-24T11:02:03.000Z",
} satisfies IncidentEmailTemplateData);

test("renders the opened incident as HTML and plain text using the captured fields", () => {
  const email = renderIncidentOpenedEmail(incident);
  expect(email.subject).toBe("Argus: Incident opened | Payments API");
  expect(email.html).toContain("<h1>Incident opened</h1>");
  expect(email.text).toContain("Incident opened");
  for (const part of [email.html, email.text]) {
    expect(part).toContain(incident.incidentId);
    expect(part).toContain(incident.monitorName);
    expect(part).toContain("Unexpected HTTP status");
    expect(part).toContain(incident.detectedAt);
    expect(part).not.toContain("Recovered at");
    expect(part).not.toContain("Incident duration");
  }
});

test("renders the recovery timestamp and duration from the incident start time", () => {
  const email = renderIncidentResolvedEmail(incident);
  expect(email.subject).toBe("Argus: Incident resolved | Payments API");
  expect(email.html).toContain(`<dt>Recovered at</dt><dd>${incident.resolvedAt}</dd>`);
  expect(email.html).toContain("<dt>Incident duration</dt><dd>1h 2m 3s</dd>");
  expect(email.text).toContain(`Recovered at: ${incident.resolvedAt}`);
  expect(email.text).toContain("Incident duration: 1h 2m 3s");
});

test("escapes HTML and sanitizes subjects while keeping readable plain text", () => {
  const email = renderIncidentOpenedEmail({
    ...incident, monitorName: `API <img src=x> & "quoted" 'name'\r\nBcc: evil\u2028line\u0000`,
  });
  expect(email.subject).toBe(`Argus: Incident opened | API <img src=x> & "quoted" 'name' Bcc: evil line`);
  expect(email.html).toContain("API &lt;img src=x&gt; &amp; &quot;quoted&quot; &#39;name&#39; Bcc: evil line");
  expect(email.html).not.toContain("<img");
  expect(email.text).toContain(`API <img src=x> & "quoted" 'name' Bcc: evil line`);
});

test("excludes URLs pasted into names and ignores raw check details", () => {
  const data = {
    ...incident,
    monitorName: "API https://user:password@example.test/private?token=sensitive example.test?key=another-secret",
    url: "https://example.test/private?token=sensitive",
    responseBody: "very private raw body",
    failureReason: "unexpected provider response: very private raw body",
  };
  const email = renderIncidentOpenedEmail(data);
  expect(email.subject).toBe("Argus: Incident opened | API");
  for (const part of [email.html, email.text, email.subject]) {
    expect(part).not.toMatch(/https:|password|sensitive|another-secret|very private raw body/);
  }
});

test("renders Step 43 snapshots with absent data and omits duration when it cannot be calculated", () => {
  const data = { incidentId: incident.incidentId, monitorId: incident.monitorId, detectedAt: incident.detectedAt };
  const email = renderIncidentResolvedEmail({ ...data, resolvedAt: incident.resolvedAt });
  expect(email.text).toContain(`Monitor ID: ${incident.monitorId}`);
  expect(email.text).toContain(`Recovered at: ${incident.resolvedAt}`);
  expect(email.text).not.toMatch(/Failure reason|Incident duration/);

  const incomplete = renderIncidentResolvedEmail({ ...data, startedAt: incident.resolvedAt, resolvedAt: null });
  expect(incomplete.text).not.toMatch(/Recovered at|Incident duration/);
  const reversed = renderIncidentResolvedEmail({ ...data, startedAt: incident.resolvedAt, resolvedAt: incident.detectedAt });
  expect(reversed.text).not.toContain("Incident duration");
});

test.each([renderIncidentOpenedEmail, renderIncidentResolvedEmail])("%s renders the same snapshot deterministically", (render) => {
  expect(render({ ...incident })).toEqual(render(incident));
});
