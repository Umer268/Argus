import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import {
  renderIncidentOpenedEmail, renderIncidentResolvedEmail, renderPasswordChangedEmail, renderPasswordResetEmail, renderSignupOtpEmail,
} from "../dist/templates/index.js";

if (process.env.NODE_ENV === "production") throw new Error("Email previews are available only in development.");

const directory = new URL("../dist/previews/", import.meta.url);
const frontend = "https://app.example.test";
const incident = {
  incidentId: "923e0857-ed95-48b0-bd41-85e11abafa53",
  monitorName: "Example Checkout API",
  endpointOrigin: "https://checkout.example.test",
  failureReason: "UNEXPECTED_STATUS",
  httpStatus: 503,
  startedAt: "2026-03-12T10:12:00.000Z",
  detectedAt: "2026-03-12T10:14:00.000Z",
};

const messages = {
  "signup-otp": renderSignupOtpEmail("000042", 600),
  "password-reset": renderPasswordResetEmail("000043", 600),
  "incident-opened": renderIncidentOpenedEmail(incident, frontend),
  "incident-recovered": renderIncidentResolvedEmail({ ...incident, resolvedAt: "2026-03-12T10:23:06.000Z" }, frontend),
  "password-changed": renderPasswordChangedEmail(),
};

await mkdir(directory, { recursive: true });
await Promise.all(Object.entries(messages).flatMap(([name, email]) => [
  writeFile(new URL(`${name}.html`, directory), email.html),
  writeFile(new URL(`${name}.txt`, directory), `Subject: ${email.subject}\n\n${email.text}\n`),
]));
await writeFile(new URL("index.html", directory), `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Argus email previews</title><body style="max-width:38rem;margin:2rem auto;padding:0 1rem;font:16px/1.65 system-ui,sans-serif">
<h1>Argus email previews</h1><p>Fictional data for local development.</p><ul>
${Object.entries(messages).map(([name, email]) => `<li><a href="${name}.html">${email.subject}</a> · <a href="${name}.txt">Plain text</a></li>`).join("\n")}
</ul></body></html>`);
console.log(`Open ${fileURLToPath(new URL("index.html", directory))}`);
