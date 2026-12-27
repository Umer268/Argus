import { ChevronDown } from "lucide-react";
import {
  useId,
  type ComponentPropsWithRef,
  type ReactNode,
} from "react";

type ButtonProps = ComponentPropsWithRef<"button"> & {
  variant?: "primary" | "secondary";
  size?: "default" | "small";
};

export function Button({
  variant = "secondary",
  size = "default",
  type = "button",
  className = "",
  ...props
}: ButtonProps) {
  return (
    <button
      {...props}
      type={type}
      className={`btn ${variant} ${size} ${className}`}
    />
  );
}

type FieldProps = {
  label: ReactNode;
  error?: string;
};

function Field({ label, error, id, children }: FieldProps & { id: string; children: ReactNode }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children}
      {error && <span id={`${id}-error`} className="text-down">{error}</span>}
    </div>
  );
}

export function Input({
  label,
  error,
  id,
  endAdornment,
  ...props
}: FieldProps & ComponentPropsWithRef<"input"> & { endAdornment?: ReactNode }) {
  const generatedId = useId();
  const fieldId = id ?? generatedId;
  const description = [props["aria-describedby"], error && `${fieldId}-error`].filter(Boolean);
  const input = (
    <input
      {...props}
      id={fieldId}
      aria-invalid={error ? true : props["aria-invalid"]}
      aria-describedby={description.join(" ") || undefined}
    />
  );
  return (
    <Field label={label} error={error} id={fieldId}>
      {endAdornment ? <div className="relative">{input}{endAdornment}</div> : input}
    </Field>
  );
}

export function Select({
  label,
  error,
  id,
  ...props
}: FieldProps & ComponentPropsWithRef<"select">) {
  const generatedId = useId();
  const fieldId = id ?? generatedId;
  const description = [props["aria-describedby"], error && `${fieldId}-error`].filter(Boolean);
  return (
    <Field label={label} error={error} id={fieldId}>
      <div className="relative">
        <select
          {...props}
          id={fieldId}
          aria-invalid={error ? true : props["aria-invalid"]}
          aria-describedby={description.join(" ") || undefined}
        />
        <ChevronDown aria-hidden size={16} className="select-arrow" />
      </div>
    </Field>
  );
}

export function Checkbox({
  label,
  ...props
}: { label: ReactNode } & Omit<ComponentPropsWithRef<"input">, "type">) {
  return (
    <label className="checkbox">
      <input {...props} type="checkbox" />
      {label}
    </label>
  );
}
