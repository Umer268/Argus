import type { NotificationChannel, NotificationEvent, NotificationReason, NotificationStatus } from "../../api/notifications";

export const deliveryLabels: Record<NotificationStatus, string> = {
  PENDING: "Pending",
  SENT: "Accepted by provider",
  FAILED: "Delivery failed",
  SUPPRESSED: "Suppressed",
  UNKNOWN: "Delivery outcome unknown",
};

export const notificationEventLabels: Record<NotificationEvent, string> = {
  OPENED: "Incident opened",
  RESOLVED: "Incident resolved",
};

export const notificationChannelLabels: Record<NotificationChannel, string> = { EMAIL: "Email" };

export const notificationReasonLabels: Record<NotificationReason, string> = {
  rate_limit_exceeded: "The email provider’s rate limit was reached.",
  concurrent_idempotent_requests: "The provider reported another attempt in progress.",
  temporary_provider_failure: "The email provider reported a temporary problem.",
  delivery_disabled: "Email delivery was turned off.",
  test_recipient_mismatch: "Test delivery is limited to the configured test recipient.",
  sender_mismatch: "The configured sender was unavailable for this message.",
  authentication_error: "The email provider rejected the delivery credentials.",
  validation_error: "The email provider could not validate the message.",
  invalid_idempotency_key: "The email provider rejected the request identifier.",
  provider_rejected: "The email provider rejected the message.",
  daily_quota_exceeded: "The provider’s daily email quota was reached.",
  monthly_quota_exceeded: "The provider’s monthly email quota was reached.",
  incident_budget_exhausted: "The incident email budget was reached.",
  network_error: "A network connection problem interrupted the delivery attempt.",
  request_timeout: "The email provider did not respond in time.",
  invalid_provider_response: "The provider returned an unexpected response.",
  invalid_idempotent_request: "The provider could not process the repeated request.",
  idempotency_window_expired: "The time limit for safely retrying delivery expired.",
  recipient_ineligible: "The recipient was ineligible for delivery.",
  delivery_attempts_exhausted: "The allowed delivery attempts were used.",
  delivery_failed: "Further details about the delivery issue are unavailable.",
};
