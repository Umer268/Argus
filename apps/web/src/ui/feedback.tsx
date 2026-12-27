import { CircleAlert, Inbox } from "lucide-react";
import type { ComponentPropsWithRef, ReactNode } from "react";

export function Badge({ className = "", ...props }: ComponentPropsWithRef<"span">) {
  return <span {...props} className={`badge ${className}`} />;
}

export function Card({ className = "", ...props }: ComponentPropsWithRef<"div">) {
  return <div {...props} className={`card ${className}`} />;
}

export function Skeleton({ className = "", ...props }: ComponentPropsWithRef<"span">) {
  return <span {...props} aria-hidden className={`skeleton ${className}`} />;
}

const statusLabels = {
  UP: "Operational",
  SUSPECT: "Suspect",
  DOWN: "Down",
  UNKNOWN: "Unknown",
  PAUSED: "Paused",
};

type StatusProps = {
  status: Exclude<keyof typeof statusLabels, "PAUSED"> | null;
  paused?: boolean;
  compact?: boolean;
  upLabel?: string;
};

export function StatusIndicator({ status, paused = false, compact = false, upLabel = statusLabels.UP }: StatusProps) {
  const state = paused ? "PAUSED" : status ?? "UNKNOWN";
  return (
    <span className="status" data-status={state}>
      <span aria-hidden className="dot" />
      <span className={compact ? "sr-only" : undefined}>{state === "UP" ? upLabel : statusLabels[state]}</span>
    </span>
  );
}

type StateProps = {
  title: string;
  description?: ReactNode;
  action?: ReactNode;
};

export function EmptyState({ title, description, action }: StateProps) {
  return (
    <div className="message">
      <Inbox aria-hidden size={24} />
      <h2>{title}</h2>
      {description && <p>{description}</p>}
      {action}
    </div>
  );
}

export function ErrorState({ title, description, action }: StateProps) {
  return (
    <div className="message">
      <div role="alert">
        <CircleAlert aria-hidden size={24} className="text-down" />
        <h2>{title}</h2>
        {description && <p>{description}</p>}
      </div>
      {action}
    </div>
  );
}
