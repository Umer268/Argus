import { expect, test } from "vitest";
import {
  renderIncidentOpenedEmail,
  renderIncidentResolvedEmail,
  type IncidentEmailTemplateData,
} from "../src/templates/index.js";

const incident = Object.freeze({
  incidentId: "34c9f02e-abd9-4f57-93da-3b39f60823bc",
  monitorId: "8356ee43-9161-4a57-9268-5db0bf6bffb8",
  monitorName: "Payments API",
  failureReason: "UNEXPECTED_STATUS",
  startedAt: "2026-12-24T10:00:00.000Z",
  detectedAt: "2026-12-24T10:05:00.000Z",
  resolvedAt: "2026-12-24T11:02:03.000Z",
  endpointOrigin: "https://checkout.example.test",
  httpStatus: 503,
} satisfies IncidentEmailTemplateData);
const frontend = "https://app.example.test";

test("renders the opened incident as HTML and plain text using the captured fields", () => {
  const email = renderIncidentOpenedEmail(incident, frontend);
  expect(email.subject).toBe("Argus: Incident opened | Payments API");
  expect(email.html).toContain('max-width:600px');
  expect(email.html).toContain('>Argus</span>');
  expect(email.html).toContain('#872f24');
  expect(email.text).toContain("Incident opened");
  for (const part of [email.html, email.text]) {
    expect(part).toContain(incident.incidentId);
    expect(part).toContain(incident.monitorName);
    expect(part).toContain("Unexpected HTTP status");
    expect(part).toContain("24 Dec 2026, 10:05:00 UTC");
    expect(part).toContain("24 Dec 2026, 10:00:00 UTC");
    expect(part).toContain("First observed failure");
    expect(part).toContain("Down");
    expect(part).toContain(incident.endpointOrigin);
    expect(part).toContain("503");
    expect(part).toContain(`${frontend}/app/incidents/${incident.incidentId}`);
    expect(part).not.toContain("Recovered at");
    expect(part).not.toContain("Incident duration");
  }
});

test("renders the recovery timestamp and duration from the incident start time", () => {
  const email = renderIncidentResolvedEmail(incident, frontend);
  expect(email.subject).toBe("Argus: Incident resolved | Payments API");
  expect(email.html).toContain('#21634b');
  expect(email.html).toContain("24 Dec 2026, 11:02:03 UTC");
  expect(email.html).toContain('1h 2m 3s');
  expect(email.html).toContain(`${frontend}/app/incidents/${incident.incidentId}`);
  expect(email.text).toContain('Up · Recovered');
  expect(email.text).toContain("Recovered at: 24 Dec 2026, 11:02:03 UTC");
  expect(email.text).toContain("Incident duration: 1h 2m 3s");
});

test("escapes HTML and sanitizes subjects while keeping readable plain text", () => {
  const email = renderIncidentOpenedEmail({
    ...incident, monitorName: `API <img src=x> & "quoted" 'name'\r\nBcc: evil\u2028line\u0000`,
  });
  expect(email.subject).toBe(`Argus: Incident opened | API <img src=x> & "quoted" 'name' Bcc: evil line`);
  expect(email.html).toContain("API &lt;img src=x&gt; &amp; &quot;quoted&quot; &#39;name&#39; Bcc: evil line");
  expect(email.html).not.toContain("<img src=x>");
  expect(email.subject).not.toMatch(/[\p{Cc}\p{Cf}\u2028\u2029]/u);
  expect(email.text).toContain(`API <img src=x> & "quoted" 'name' Bcc: evil line`);
});

test("excludes URLs pasted into names and ignores raw check details", () => {
  const data = {
    ...incident,
    monitorName: "API https://user:password@example.test/private?token=sensitive example.test?key=another-secret",
    endpointOrigin: "https://user:password@example.test/private?token=sensitive#fragment",
    responseBody: "very private raw body",
    failureReason: "unexpected provider response: very private raw body",
  };
  const email = renderIncidentOpenedEmail(data);
  expect(email.subject).toBe("Argus: Incident opened | API");
  for (const part of [email.html, email.text, email.subject]) {
    expect(part).not.toMatch(/password|sensitive|another-secret|private\?|fragment|very private raw body/);
  }
  expect(email.text).toContain("Endpoint: https://example.test");
  expect(email.html).not.toContain('href="https://example.test');
});

test("renders older snapshots with missing fields and omits duration when it cannot be calculated", () => {
  const data = { incidentId: incident.incidentId, monitorId: incident.monitorId, detectedAt: incident.detectedAt };
  const email = renderIncidentResolvedEmail({ ...data, resolvedAt: incident.resolvedAt });
  expect(email.text).toContain(`Monitor ID: ${incident.monitorId}`);
  expect(email.text).toContain("Recovered at: 24 Dec 2026, 11:02:03 UTC");
  expect(email.text).not.toMatch(/Failure category|Incident duration/);

  const incomplete = renderIncidentResolvedEmail({ ...data, startedAt: incident.resolvedAt, resolvedAt: null });
  expect(incomplete.text).not.toMatch(/Recovered at|Incident duration/);
  const reversed = renderIncidentResolvedEmail({ ...data, startedAt: incident.resolvedAt, resolvedAt: incident.detectedAt });
  expect(reversed.text).not.toContain("Incident duration");
});

test.each(["javascript:alert(1)", "data:text/html,%3Cscript%3E", "https://trusted.test@other.test/",
  "https://app.example.test/path", "https://app.example.test/?", "http://public.example.test", "https://app.example.test\\@other.test"])(
  "omits a link when the configured origin is unsafe (%s)", origin => {
    const email = renderIncidentOpenedEmail({ ...incident, endpointOrigin: "javascript:alert(1)" }, origin);
    expect(email.html).not.toContain("href=");
    expect(email.text).not.toContain("View incident:");
    expect(email.text).not.toContain("javascript:");
  },
);

test("normalizes a trusted local development origin and rejects a non-UUID path", () => {
  const email = renderIncidentOpenedEmail(incident, "http://127.0.0.1:5173/");
  expect(email.text).toContain(`http://127.0.0.1:5173/app/incidents/${incident.incidentId}`);
  expect(() => renderIncidentOpenedEmail({ ...incident, incidentId: "../../other" }, frontend)).toThrow("Expected an incident UUID");
});

test.each([renderIncidentOpenedEmail, renderIncidentResolvedEmail])("%s renders the same snapshot deterministically", (render) => {
  expect(render({ ...incident })).toEqual(render(incident));
});
