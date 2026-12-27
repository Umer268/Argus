import { useState, type FormEvent } from "react";
import { ApiError } from "../../api/client";
import { monitorMethods, type Monitor, type MonitorConfig } from "../../api/monitors";
import { Button, Input, Select } from "../../ui";
import { defaultMonitorConfig, numericFields, validateMonitorForm, type MonitorFieldErrors } from "./monitorValidation";
import { monitorError } from "./useMonitors";

const [intervalField, timeoutField, expectedField, failureField, recoveryField] = numericFields;

export function MonitorForm({ initial, busy, error, onSubmit, onChange, onCancel }: {
  initial?: Monitor;
  busy: boolean;
  error: Error | null;
  onSubmit: (values: MonitorConfig, original?: Monitor) => string | void;
  onChange: () => void;
  onCancel: () => void;
}) {
  const [fieldErrors, setFieldErrors] = useState<MonitorFieldErrors>({});
  const [message, setMessage] = useState("");
  const [original] = useState(initial);
  const values = original ?? defaultMonitorConfig;
  const submittedError = error && monitorError(error, initial ? "Could not update the monitor." : "Could not create the monitor.");

  function fieldError(field: keyof MonitorConfig) {
    if (fieldErrors[field]) return fieldErrors[field];
    if (error instanceof ApiError && Array.isArray(error.details) && error.details.some(detail => detail.field === field)) {
      return "The server rejected this value. Check it and try again.";
    }
    return undefined;
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const { errors, values } = validateMonitorForm(new FormData(event.currentTarget));
    setFieldErrors(errors);
    const first = Object.keys(errors)[0];
    if (first) {
      const field = event.currentTarget.elements.namedItem(first);
      if (field instanceof HTMLElement) field.focus();
      setMessage("Check the highlighted fields.");
      return;
    }
    setMessage(onSubmit(values, original) ?? "");
  }

  function numericInput({ name, label, min, max }: typeof numericFields[number]) {
    return <Input label={label} name={name} type="number" step={1} min={min} max={max}
      defaultValue={values[name]} required disabled={busy} error={fieldError(name)} />;
  }

  return (
    <form noValidate className="monitor-form" onSubmit={handleSubmit} onChange={event => {
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement) {
        const field = event.target.name;
        setFieldErrors(current => ({ ...current, [field]: undefined }));
      }
      if (message) setMessage("");
      if (error) onChange();
    }}>
      <Input label="Monitor name" name="name" placeholder="Inventory API" defaultValue={values.name}
        required autoFocus disabled={busy} error={fieldError("name")} />
      <Input label="Endpoint URL" name="url" type="url" placeholder="https://api.example.com/health"
        defaultValue={values.url} required disabled={busy} error={fieldError("url")} />
      <div className="monitor-fields">
        <Select label="Method" name="method" defaultValue={values.method} disabled={busy} error={fieldError("method")}>
          {monitorMethods.map(method => <option key={method}>{method}</option>)}
        </Select>
        {numericInput(expectedField)}
      </div>
      {numericInput(intervalField)}
      <div className="monitor-fields">
        {numericInput(failureField)}
        {numericInput(recoveryField)}
      </div>
      {numericInput(timeoutField)}
      {!original && <p className="monitor-dialog-description">Enter a publicly reachable endpoint to schedule checks.</p>}
      {(message || submittedError) && <p className="text-down" role="alert">{message || submittedError}</p>}
      <div className="monitor-dialog-actions">
        <Button disabled={busy} onClick={onCancel}>Cancel</Button>
        <Button variant="primary" type="submit" disabled={busy}>
          {initial ? (busy ? "Saving…" : "Save changes") : (busy ? "Creating…" : "Create monitor")}
        </Button>
      </div>
    </form>
  );
}
