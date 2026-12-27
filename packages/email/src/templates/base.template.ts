import type { RenderedEmail } from "../email.types.js";
import { argusLogo } from "./brand-logo.js";
import { escapeHtml, oneLine } from "./template.utils.js";

type Tone = "neutral" | "incident" | "recovery";

interface EmailLayout {
  subject: string;
  title: string;
  description: string;
  tone?: Tone;
  code?: string;
  facts?: ReadonlyArray<readonly [label: string, value: string]>;
  action?: { label: string; url: string };
  note?: string;
}

const palette = {
  neutral: { accent: "#30302b", pale: "#f3f3ef" },
  incident: { accent: "#872f24", pale: "#faeeea" },
  recovery: { accent: "#21634b", pale: "#e9f5ee" },
} satisfies Record<Tone, { accent: string; pale: string }>;

export function renderEmail({ subject, title, description, tone = "neutral", code, facts = [], action, note }: EmailLayout): RenderedEmail {
  const safeSubject = oneLine(subject);
  const { accent, pale } = palette[tone];
  const lines = ["Argus", title, description];
  if (code) lines.push(`Code: ${code}`);
  if (facts.length) lines.push(facts.map(([label, value]) => `${label}: ${value}`).join("\n"));
  if (action) lines.push(`${action.label}: ${action.url}`);
  if (note) lines.push(note);

  const codeBlock = code ? `<table role="presentation" border="0" cellpadding="0" cellspacing="0" style="margin:22px 0 0"><tr>
    <td bgcolor="${pale}" style="padding:12px 18px;border:1px solid #deded7;border-radius:8px">
      <span style="display:block;color:#52534c;font-size:13px;font-weight:bold;letter-spacing:.3px">One-time code</span>
      <strong style="display:block;margin-top:3px;color:#171815;font-family:Consolas,'Courier New',monospace;font-size:32px;line-height:1.2;letter-spacing:6px">${escapeHtml(code)}</strong>
    </td></tr></table>` : "";
  const factsBlock = facts.length ? `<table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0" style="margin-top:20px">
    ${facts.map(([label, value]) => `<tr><td style="padding:9px 12px;border-top:1px solid #e5e5dc;background:#f8f8f5;overflow-wrap:anywhere;word-break:break-word">
      <span style="display:block;margin-bottom:3px;color:#50514a;font-size:13px">${escapeHtml(label)}</span>
      <strong style="display:block;color:#1b1c18;font-size:15px;font-weight:600">${escapeHtml(value)}</strong>
    </td></tr>`).join("")}</table>` : "";
  const actionBlock = action ? `<table role="presentation" border="0" cellpadding="0" cellspacing="0" style="margin-top:22px"><tr>
    <td bgcolor="#262622" style="border-radius:7px"><a href="${escapeHtml(action.url)}"
      style="display:inline-block;border:1px solid #262622;border-radius:7px;padding:10px 16px;color:#fff;font-size:15px;font-weight:bold;line-height:1.4;text-decoration:none">${escapeHtml(action.label)}</a></td>
    </tr></table>` : "";
  const noteBlock = note ? `<p style="margin:22px 0 0;padding:12px 14px;border-left:3px solid ${accent};background:${pale};color:#353630;font-size:14px;line-height:1.55">${escapeHtml(note)}</p>` : "";

  return {
    subject: safeSubject,
    text: lines.join("\n\n"),
    html: `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(safeSubject)}</title></head>
<body style="margin:0;padding:0;background:#efefeb;color:#1b1c18;font-family:Arial,Helvetica,sans-serif">
<table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0" bgcolor="#efefeb"><tr><td align="center" style="padding:20px 12px">
<!--[if mso]><table role="presentation" width="600" align="center" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" style="width:100%;max-width:600px;border:1px solid #deded6;border-radius:12px;border-spacing:0">
  <tr><td bgcolor="#171815" style="padding:14px 24px;border-radius:11px 11px 0 0">
    ${argusLogo}
  </td></tr>
  <tr><td style="border-top:4px solid ${accent};padding:24px;color:#1b1c18">
    <h1 style="margin:0 0 10px;color:#171815;font-size:27px;line-height:1.2;letter-spacing:-.4px">${escapeHtml(title)}</h1>
    <p style="margin:0;color:#373832;font-size:16px;line-height:1.55">${escapeHtml(description)}</p>
    ${codeBlock}${factsBlock}${actionBlock}${noteBlock}
  </td></tr>
  <tr><td bgcolor="#f8f8f5" style="padding:13px 24px;border-top:1px solid #e5e5dc;border-radius:0 0 11px 11px;color:#50514a;font-size:13px;line-height:1.4">Argus · Monitoring and account alerts</td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table></body></html>`,
  };
}
