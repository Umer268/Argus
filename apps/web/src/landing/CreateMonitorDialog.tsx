import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, type FormEvent } from "react";
import { ApiError } from "../api/client";
import { useAuth } from "../auth/AuthProvider";
import { Button, Dialog, Input, Select } from "../ui";
import { intervals } from "./demo-data";

interface MonitorInput {
  name: string;
  url: string;
  method: "HEAD" | "GET";
  expected_status: number;
  interval_seconds: number;
}

function creationError(error: Error) {
  if (error instanceof ApiError) {
    if (error.code === "monitor_limit_reached") return "Your account has reached its monitor limit.";
    if (error.status === 400) return "Check the monitor name, URL, and settings.";
    if (error.status === 0) return "Connection lost. Check your monitors before trying again.";
  }
  return "Could not create the monitor. Try again.";
}

export function CreateMonitorDialog({ onClose }: { onClose: () => void }) {
  const { request } = useAuth();
  const cache = useQueryClient();
  const done = useRef<HTMLButtonElement>(null);
  const create = useMutation({
    mutationFn: (body: MonitorInput) => request<{ id: string; name: string }>("/monitors", { method: "POST", body }),
    onSuccess: () => { void cache.invalidateQueries({ queryKey: ["monitors"] }); },
    retry: false,
  });

  useEffect(() => {
    if (create.isSuccess) done.current?.focus();
  }, [create.isSuccess]);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (create.isPending) return;
    const values = new FormData(event.currentTarget);
    create.mutate({
      name: String(values.get("name")).trim(),
      url: String(values.get("url")).trim(),
      method: values.get("method") === "HEAD" ? "HEAD" : "GET",
      expected_status: Number(values.get("status")),
      interval_seconds: Number(values.get("interval")),
    });
  }

  if (create.isSuccess) {
    return (
      <Dialog open title="Monitor created" onClose={onClose}>
        <p role="status" className="mb-5 wrap-anywhere">{create.data.name} was added to your account.</p>
        <div className="dialog-actions">
          <Button ref={done} variant="primary" onClick={onClose}>Done</Button>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog open busy={create.isPending} title="New monitor" onClose={onClose}>
      <p id="demo-create-description" className="demo-muted mb-5 text-sm">
        Argus will check this public endpoint and save the monitor to your account.
      </p>
      <form className="demo-create" aria-describedby="demo-create-description" onSubmit={handleSubmit}>
        <Input
          label="Monitor name" name="name" placeholder="Inventory API"
          maxLength={100} pattern={".*\\S.*"} required autoFocus disabled={create.isPending}
        />
        <Input
          label="Endpoint URL" name="url" type="url" placeholder="https://example.com/health"
          pattern="https?://[^/?#@]+[^#]*" maxLength={2048} required disabled={create.isPending}
          title="Enter an HTTP or HTTPS URL without credentials or a fragment."
        />
        <div className="demo-fields">
          <Select label="Method" name="method" defaultValue="GET" disabled={create.isPending}>
            <option>GET</option>
            <option>HEAD</option>
          </Select>
          <Input label="Expected status" name="status" type="number" min={100} max={599}
            defaultValue={200} required disabled={create.isPending} />
        </div>
        <Select label="Check interval" name="interval" defaultValue={60} disabled={create.isPending}>
          {intervals.map(({ seconds, label }) => <option key={seconds} value={seconds}>{label}</option>)}
        </Select>
        {create.error && <p className="text-down text-sm" role="alert">{creationError(create.error)}</p>}
        <div className="dialog-actions">
          <Button disabled={create.isPending} onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" disabled={create.isPending}>
            {create.isPending ? "Creating…" : "Create monitor"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
