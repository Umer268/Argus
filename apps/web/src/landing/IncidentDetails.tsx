import { Play, Square } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "../ui";
import type { DemoMonitor } from "./demo-data";
import { MonitorHeading } from "./MonitorDetails";

const timeline = [
  { at: "14:02:00", event: "Last successful check" },
  { at: "14:03:00", event: "First 503 response", failed: true },
  { at: "14:04:00", event: "Second failed check", failed: true },
  { at: "14:05:00", event: "Incident opened after 3 failures", failed: true },
  { at: "14:05:02", event: "Email alert sent" },
];

export function IncidentDetails({ monitor, onViewMonitor }: {
  monitor: DemoMonitor;
  onViewMonitor: () => void;
}) {
  const [step, setStep] = useState<number | null>(null);

  useEffect(() => {
    if (step === null) return;
    const timer = window.setTimeout(() => {
      setStep(step < timeline.length - 1 ? step + 1 : null);
    }, 1050);
    return () => window.clearTimeout(timer);
  }, [step]);

  return (
    <>
      <MonitorHeading monitor={monitor} />
      <div className="incident-summary demo-between">
        <span>503 Service Unavailable</span>
        <button type="button" className="landing-link" onClick={onViewMonitor}>View monitor</button>
      </div>
      <div className="demo-chart-heading demo-between">
        <h4>Incident timeline · UTC</h4>
        <Button size="small" onClick={() => setStep(step === null ? 0 : null)}>
          {step === null ? <><Play aria-hidden size={12} />Replay</> : <><Square aria-hidden size={12} />Stop</>}
        </Button>
      </div>
      <ol className="demo-timeline">
        {timeline.map(({ at, event, failed }, i) => (
          <li
            key={at}
            data-failed={failed}
            data-current={step === i}
            data-pending={step !== null && i > step}
            style={{ animationDelay: `${i * 70}ms` }}
          >
            <time className="demo-mono">{at}</time>
            <span>{event}</span>
          </li>
        ))}
      </ol>
      <p className="demo-mono mt-3">Demo data · Expected HTTP 200 · Recovery after 2 successful checks</p>
    </>
  );
}
