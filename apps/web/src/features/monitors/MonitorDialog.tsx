import { useEffect, useRef, useState } from "react";
import type { Monitor, MonitorConfig } from "../../api/monitors";
import { Button, Dialog } from "../../ui";
import { MonitorForm } from "./MonitorForm";
import { changedMonitorFields } from "./monitorValidation";
import { monitorError, useMonitorConfig, useMonitorMutation } from "./useMonitors";

type DialogProps = {
  userId: string;
  monitorId?: string;
  onClose: () => void;
  onSaved?: (monitor: Monitor) => void;
};

export function MonitorDialog({ userId, monitorId, onClose, onSaved }: DialogProps) {
  const mutation = useMonitorMutation(userId);
  const config = useMonitorConfig(userId, monitorId);
  const editing = monitorId !== undefined;
  const waitingForConfig = editing && (!config.data || (config.isFetching && !config.isFetchedAfterMount));
  const [created, setCreated] = useState<Monitor>();
  const done = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (created) done.current?.focus();
  }, [created]);

  function submit(values: MonitorConfig, original?: Monitor) {
    function finish(monitor: Monitor | void) {
      if (!monitor) return;
      if (onSaved) onSaved(monitor);
      else setCreated(monitor);
    }

    if (!original) {
      mutation.submit({ kind: "create", values }, finish);
      return;
    }

    const changes = changedMonitorFields(original, values);
    if (Object.keys(changes).length === 0) return "Change a setting before saving.";
    mutation.submit({ kind: "edit", id: original.id, changes }, finish);
  }

  return (
    <Dialog open busy={mutation.busy} className="monitor-dialog"
      title={created ? "Monitor created" : editing ? "Edit monitor" : "New monitor"} onClose={onClose}>
      {created ? (
        <>
          <p role="status" className="mb-5 wrap-anywhere">{created.name} was added to your account.</p>
          <div className="monitor-dialog-actions">
            <Button ref={done} variant="primary" onClick={onClose}>Done</Button>
          </div>
        </>
      ) : config.isError ? (
        <>
          <p className="text-down" role="alert">{monitorError(config.error, "Could not load monitor configuration.")}</p>
          <div className="monitor-dialog-actions mt-4">
            <Button onClick={onClose}>Cancel</Button>
            <Button variant="primary" disabled={config.isFetching} onClick={() => void config.refetch()}>Try again</Button>
          </div>
        </>
      ) : waitingForConfig ? <p role="status">Loading monitor configuration…</p> :
        <MonitorForm initial={config.data} busy={mutation.busy} error={mutation.error}
          onSubmit={submit} onChange={mutation.reset} onCancel={onClose} />}
    </Dialog>
  );
}
