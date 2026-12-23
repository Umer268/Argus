import type { HttpMethod, MonitorCheckErrorType } from "@argus/database";

export interface HttpCheckConfig {
  url: string;
  method: HttpMethod;
  timeoutMs: number;
  expectedStatus: number;
  signal?: AbortSignal;
}

interface CheckTiming {
  startedAt: Date;
  completedAt: Date;
  responseTimeMs: number;
}

export type HttpCheckResult =
  | (CheckTiming & {
    kind: "success";
    statusCode: number;
    responseSizeBytes: number;
    isSuccess: true;
    errorType: null;
    errorMessage: null;
  })
  | (CheckTiming & {
    kind: "failed";
    statusCode: number | null;
    responseSizeBytes: number | null;
    isSuccess: false;
    errorType: MonitorCheckErrorType;
    errorMessage: string;
  })
  | { kind: "rejected"; reason: "INVALID_URL" | "FORBIDDEN_DESTINATION" | "INVALID_CONFIG" }
  | { kind: "cancelled" };
