export type OutboxPayload = string | number | boolean | null
  | readonly OutboxPayload[] | { readonly [key: string]: OutboxPayload };

export interface InsertOutboxEventInput<Payload extends OutboxPayload = OutboxPayload> {
  event_type: string;
  deduplication_key: string;
  payload: Payload;
}

export interface OutboxEvent<Payload extends OutboxPayload = OutboxPayload> extends InsertOutboxEventInput<Payload> {
  id: string;
  created_at: Date;
  next_attempt_at: Date;
  attempts: number;
  claim_token: string | null;
  claim_expires_at: Date | null;
  published_at: Date | null;
  failed_at: Date | null;
  last_error: string | null;
}

export interface ClaimedOutboxEvent extends OutboxEvent {
  claim_token: string;
  claim_expires_at: Date;
  published_at: null;
  failed_at: null;
}

export interface FailExhaustedEventsOptions {
  batchSize: number;
  maxAttempts: number;
}

export interface ClaimOutboxEventsOptions extends FailExhaustedEventsOptions {
  leaseDurationMs: number;
}

export interface RecordOutboxFailureOptions {
  /** Safe diagnostic text supplied by the caller, with sensitive details already removed. */
  errorMessage: string;
  retryDelayMs: number;
  maxAttempts: number;
  permanentFailure: boolean;
}
