import { Ellipsis, Pause, Pencil, Play, Trash2 } from "lucide-react";
import { useRef } from "react";
import type { Monitor } from "../../api/monitors";
import { dateTime, intervalLabel } from "../../dashboard/format";
import { Button, Dialog } from "../../ui";
import { monitorError, useMonitorMutation } from "./useMonitors";

export type MonitorAction = "edit" | "pause" | "resume" | "delete";
type ConfirmAction = Exclude<MonitorAction, "edit">;

export function MonitorActions({ monitor, onSelect }: {
  monitor: Monitor;
  onSelect: (action: MonitorAction) => void;
}) {
  const menu = useRef<HTMLDetailsElement>(null);
  const trigger = useRef<HTMLElement>(null);

  function closeMenu() {
    if (menu.current) menu.current.open = false;
    trigger.current?.focus();
  }

  function select(action: MonitorAction) {
    closeMenu();
    onSelect(action);
  }

  return (
    <details ref={menu} className="monitor-actions" onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
    }} onKeyDown={event => {
      if (event.key === "Escape" && event.currentTarget.open) closeMenu();
    }}>
      <summary ref={trigger} className="workspace-icon monitor-actions-trigger" aria-label={`Actions for ${monitor.name}`}>
        <Ellipsis size={16} aria-hidden />
      </summary>
      <div className="monitor-action-menu">
        <dl className="monitor-observation">
          <div><dt>Method</dt><dd>{monitor.method}</dd></div>
          <div><dt>Interval</dt><dd>{intervalLabel(monitor.interval_seconds)}</dd></div>
          <div>
            <dt>Last checked</dt>
            <dd>{monitor.state?.last_checked_at
              ? <time dateTime={monitor.state.last_checked_at}>{dateTime(monitor.state.last_checked_at)}</time>
              : "Unavailable"}</dd>
          </div>
        </dl>
        <button type="button" onClick={() => select("edit")}><Pencil size={15} aria-hidden /> Edit monitor</button>
        {monitor.is_active ? (
          <button type="button" onClick={() => select("pause")}><Pause size={15} aria-hidden /> Pause monitor</button>
        ) : (
          <button type="button" onClick={() => select("resume")}><Play size={15} aria-hidden /> Resume monitor</button>
        )}
        <button type="button" className="text-down" onClick={() => select("delete")}>
          <Trash2 size={15} aria-hidden /> Delete monitor
        </button>
      </div>
    </details>
  );
}

const confirmations = {
  pause: {
    label: "Pause monitor",
    pending: "Pausing…",
    description: "Pausing stops future scheduled checks until you resume this monitor.",
  },
  resume: {
    label: "Resume monitor",
    pending: "Resuming…",
    description: "Resuming schedules the next check after one configured check interval.",
  },
  delete: {
    label: "Delete monitor",
    pending: "Deleting…",
    description: "Deleting stops monitoring and removes this monitor from active management. Historical records follow the retention policy.",
  },
} satisfies Record<ConfirmAction, { label: string; pending: string; description: string }>;

export function ConfirmMonitorAction({ userId, action, monitor, onClose, onDone }: {
  userId: string;
  action: ConfirmAction;
  monitor: Monitor;
  onClose: () => void;
  onDone: () => void;
}) {
  const mutation = useMonitorMutation(userId);
  const { label, pending, description } = confirmations[action];

  return (
    <Dialog open busy={mutation.busy} className="monitor-dialog" title={`${label}?`} onClose={onClose}>
      <p className="mb-2 wrap-anywhere font-semibold">{monitor.name}</p>
      <p className="monitor-dialog-description">{description}</p>
      {mutation.error && (
        <p role="alert" className="mb-4 text-down">{monitorError(mutation.error, `Could not ${action} the monitor.`)}</p>
      )}
      <div className="monitor-dialog-actions">
        <Button disabled={mutation.busy} onClick={onClose}>Cancel</Button>
        <Button variant="primary" className={action === "delete" ? "monitor-delete" : ""}
          disabled={mutation.busy} onClick={() => mutation.submit({ kind: action, id: monitor.id }, onDone)}>
          {mutation.busy ? pending : label}
        </Button>
      </div>
    </Dialog>
  );
}
