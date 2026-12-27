import { X } from "lucide-react";
import {
  cloneElement,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";

type DialogProps = {
  open: boolean;
  busy?: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  className?: string;
};

export function Dialog({ open, busy = false, onClose, title, children, className }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current!;
    if (open) dialog.showModal();
    return () => dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      className={className}
      aria-labelledby={titleId}
      onCancel={(event) => {
        if (busy) event.preventDefault();
      }}
      onClose={(event) => {
        if (open && !event.currentTarget.open) onClose();
      }}
    >
      <div className="mb-4 flex items-center justify-between gap-3">
        <h2 id={titleId}>{title}</h2>
        <button type="button" aria-label="Close" disabled={busy} onClick={onClose}>
          <X size={20} aria-hidden />
        </button>
      </div>
      {children}
    </dialog>
  );
}

type TooltipProps = {
  content: string;
  children: ReactElement<{ "aria-describedby"?: string }>;
};

export function Tooltip({ content, children }: TooltipProps) {
  const ref = useRef<HTMLSpanElement>(null);
  const id = useId();
  const [dismissed, setDismissed] = useState(false);
  const description = [children.props["aria-describedby"], id].filter(Boolean).join(" ");

  useEffect(() => {
    function dismiss(event: KeyboardEvent) {
      if (event.key === "Escape" && ref.current?.matches(":hover, :focus-within")) {
        setDismissed(true);
      }
    }
    document.addEventListener("keydown", dismiss);
    return () => document.removeEventListener("keydown", dismiss);
  }, []);

  return (
    <span
      ref={ref}
      className="tooltip"
      onPointerEnter={() => setDismissed(false)}
      onFocus={() => setDismissed(false)}
    >
      {cloneElement(children, { "aria-describedby": description })}
      <span id={id} role="tooltip" hidden={dismissed}>{content}</span>
    </span>
  );
}
