import { Trash2 } from "lucide-react";
import type { ReactNode } from "react";
import type { Monitor } from "../../api/monitors";
import { dateTime, intervalLabel, latency } from "../../dashboard/format";
import { Button, StatusIndicator } from "../../ui";

function Timestamp({ value }: { value?: string | null }) {
  return value ? <time dateTime={value}>{dateTime(value)}</time> : <span aria-label="Unavailable">—</span>;
}

export function MonitorConfiguration({ monitor, onDelete }: { monitor: Monitor; onDelete: () => void }) {
  const rows: [string, ReactNode][] = [
    ["Monitoring", monitor.is_active ? "Active" : "Paused"],
    ["Method", monitor.method],
    ["Interval", intervalLabel(monitor.interval_seconds)],
    ["Timeout", latency(monitor.timeout_ms)],
    ["Expected status", `HTTP ${monitor.expected_status}`],
    ["Failure threshold", monitor.failure_threshold],
    ["Recovery threshold", monitor.recovery_threshold],
    ["Last checked", <Timestamp value={monitor.state?.last_checked_at} />],
    ["Next check", <Timestamp value={monitor.is_active ? monitor.next_check_at : null} />],
  ];
  if (!monitor.is_active && monitor.state) {
    rows.splice(1, 0, ["Last known health", <StatusIndicator status={monitor.state.status} upLabel="Up" />]);
  }
  return (
    <section className="dashboard-panel analytics-configuration" aria-label="Configuration">
      <h2>Configuration</h2>
      <dl>{rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      <div className="analytics-config-actions">
        <Button size="small" className="text-down" onClick={onDelete}><Trash2 size={15} aria-hidden /> Delete</Button>
      </div>
    </section>
  );
}
