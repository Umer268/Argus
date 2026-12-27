import { Play, Square } from "lucide-react";
import { useEffect, useState } from "react";
import { clockWithSeconds } from "../dashboard/format";
import { Button } from "../ui";
import { demoEnd, type DemoMonitor } from "./demo-data";
import { MonitorHeading } from "./MonitorDetails";

const timeline = [
  { at: demoEnd - 180_000, event: "Last successful check" },
  { at: demoEnd - 120_000, event: "First 503 response", failed: true },
  { at: demoEnd - 60_000, event: "Second failed check", failed: true },
  { at: demoEnd, event: "Incident opened after 3 failures", failed: true },
  { at: demoEnd + 2_000, event: "Email alert sent" },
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
        <h4>Incident timeline · Local time</h4>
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
            <time className="demo-mono" dateTime={new Date(at).toISOString()}>{clockWithSeconds.format(at)}</time>
            <span>{event}</span>
          </li>
        ))}
      </ol>
      <p className="demo-mono mt-3">Demo data · Expected HTTP 200 · Recovery after 2 successful checks</p>
    </>
  );
}
