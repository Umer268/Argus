export interface RenderedEmail {
  readonly subject: string;
  readonly html: string;
  readonly text: string;
}

/** Persist these exact fields for retries, including the sender and rendered bodies. */
export interface SendEmailInput extends RenderedEmail {
  readonly sender: string;
  readonly recipient: string;
  readonly idempotencyKey: string;
}

type Failure<Kind, Code> = { kind: Kind; code: Code; retryAfterMs?: number };

export type EmailFailure =
  | Failure<"retryable_failure", "rate_limit_exceeded" | "concurrent_idempotent_requests" | "temporary_provider_failure">
  | Failure<"permanent_failure", "delivery_disabled" | "test_recipient_mismatch" | "sender_mismatch"
    | "authentication_error" | "validation_error" | "invalid_idempotency_key" | "provider_rejected">
  | Failure<"quota_exhausted", "daily_quota_exceeded" | "monthly_quota_exceeded" | "incident_budget_exhausted">
  | Failure<"uncertain", "network_error" | "request_timeout" | "invalid_provider_response"
    | "invalid_idempotent_request" | "idempotency_window_expired">;

export type SendEmailResult = { kind: "accepted"; providerMessageId: string } | EmailFailure;
