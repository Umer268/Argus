import { expect, test } from "vitest";
import { renderPasswordChangedEmail, renderPasswordResetEmail, renderSignupOtpEmail } from "../src/templates/index.js";

test.each([renderSignupOtpEmail, renderPasswordResetEmail])("renders a leading-zero code and the configured expiry in both bodies", render => {
  const email = render("000042", 180);
  expect(email.subject).toContain("Argus");
  expect(email.subject).not.toContain("000042");
  for (const body of [email.html, email.text]) {
    expect(body).toContain("000042");
    expect(body).toContain("3 minutes");
    expect(body).toContain("ignore this email");
  }
  expect(render("000042", 61).text).toContain("61 seconds");
  expect(() => render("000042\n", 600)).toThrow("Invalid email verification template input");
  expect(() => render("<img/>", 600)).toThrow("Invalid email verification template input");
  expect(() => render("000042", 0)).toThrow("Invalid email verification template input");
});

test("tells password-reset recipients to keep the code private and brands the existing confirmation", () => {
  const reset = renderPasswordResetEmail("000042", 600);
  expect(reset.text).toContain("Keep this code private.");
  expect(reset.html).toContain("password recovery screen");
  const changed = renderPasswordChangedEmail();
  expect(changed.subject).toBe("Your Argus password was changed");
  expect(changed.html).toContain('>Argus</span>');
  expect(changed.text).toContain("contact support");
  expect(changed.html).not.toContain("One-time code");
});

test.each([
  renderSignupOtpEmail("000042", 600),
  renderPasswordResetEmail("000042", 600),
  renderPasswordChangedEmail(),
])("renders the reference mark inline with a live wordmark in $subject", email => {
  expect(email.html).toContain('width="32" height="32" viewBox="0 0 36 36" aria-hidden="true"');
  expect(email.html).toContain('stroke="#efeee9" stroke-width="5" stroke-linecap="round"');
  expect(email.html).toContain('<path d="M4 29 16 6M14 29 23 12M24 29 30 18"/>');
  expect(email.html.replace(/<svg\b[\s\S]+?<\/svg>/, "")).toContain('>Argus</span>');
  expect(email.html).not.toMatch(/<img\b|data:image|cid:/i);
});
