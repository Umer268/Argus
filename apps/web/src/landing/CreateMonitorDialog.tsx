import type { FormEvent } from "react";
import { Button, Dialog, Input, Select } from "../ui";
import { intervals, type DemoMonitor } from "./demo-data";

export function CreateMonitorDialog({ open, onClose, onCreate }: {
  open: boolean;
  onClose: () => void;
  onCreate: (monitor: Omit<DemoMonitor, "id" | "typicalLatency">) => void;
}) {
  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    onCreate({
      name: String(values.get("name")).trim(),
      url: String(values.get("url")).trim(),
      method: values.get("method") === "HEAD" ? "HEAD" : "GET",
      expectedStatus: Number(values.get("status")),
      interval: Number(values.get("interval")),
    });
    event.currentTarget.reset();
  }

  return (
    <Dialog open={open} title="New monitor" onClose={onClose}>
      <p id="demo-create-description" className="demo-muted mb-5 text-sm">
        This demo generates sample checks locally. No requests are sent. Refresh to reset.
      </p>
      <form className="demo-create" aria-describedby="demo-create-description" onSubmit={handleSubmit}>
        <Input
          label="Monitor name" name="name" placeholder="Inventory API"
          maxLength={28} pattern={".*\\S.*"} required autoFocus
        />
        <Input
          label="Endpoint URL" name="url" type="url" placeholder="https://example.com/health"
          pattern="https?://.+" maxLength={180} required
        />
        <div className="demo-fields">
          <Select label="Method" name="method" defaultValue="GET">
            <option>GET</option>
            <option>HEAD</option>
          </Select>
          <Input label="Expected status" name="status" type="number" min={100} max={599} defaultValue={200} required />
        </div>
        <Select label="Check interval" name="interval" defaultValue={60}>
          {intervals.map(({ seconds, label }) => <option key={seconds} value={seconds}>{label}</option>)}
        </Select>
        <div className="dialog-actions">
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit">Create monitor</Button>
        </div>
      </form>
    </Dialog>
  );
}
