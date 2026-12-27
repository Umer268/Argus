import { useMemo, type CSSProperties } from "react";
import { day, hour } from "../dashboard/format";
import { StatusIndicator } from "../ui";
import { LatencyChart } from "../ui/LatencyChart";
import {
  demoEnd,
  demoHistory,
  demoStatus,
  intervals,
  rangeOptions,
  ranges,
  type DemoMonitor,
  type DemoRange,
} from "./demo-data";

export function MonitorHeading({ monitor }: { monitor: DemoMonitor }) {
  return (
    <>
      <div className="demo-between">
        <h3>{monitor.name}</h3>
        <span aria-live="polite">
          <StatusIndicator key={monitor.paused ? "paused" : "active"} status={demoStatus(monitor)} paused={monitor.paused} />
        </span>
      </div>
      <code className="demo-endpoint demo-mono">{monitor.method} {monitor.url}</code>
    </>
  );
}

export function MonitorDetails({ monitor, range, onRange, onTogglePause, onViewIncident }: {
  monitor: DemoMonitor;
  range: DemoRange;
  onRange: (range: DemoRange) => void;
  onTogglePause: () => void;
  onViewIncident: () => void;
}) {
  const history = useMemo(() => demoHistory(monitor, range), [monitor, range]);
  const showHours = range === "1h" || range === "24h";
  const steps = showHours ? 4 : 3;
  const labels = Array.from({ length: steps + 1 }, (_, index) =>
    (showHours ? hour : day).format(demoEnd - (steps - index) / steps * ranges[range] * 1000));
  const interval = intervals.find(({ seconds }) => monitor.interval === seconds)?.label.toLowerCase();
  const historyKey = `${range}-${monitor.paused ? "paused" : "active"}`;

  return (
    <>
      <MonitorHeading monitor={monitor} />
      <dl className="demo-stats" key={`stats-${historyKey}`}>
        <div><dt>Uptime</dt><dd>{history.uptime}%</dd></div>
        <div><dt>Avg. latency</dt><dd>{history.average === null ? "—" : `${history.average} ms`}</dd></div>
        <div><dt>P95 latency</dt><dd>{history.p95 === null ? "—" : `${history.p95} ms`}</dd></div>
      </dl>
      <div className="uptime-strip" key={`uptime-${historyKey}`} role="img" aria-label={`Demo uptime history: ${history.count - history.failed} successful and ${history.failed} failed checks in ${range}`}>
        {history.bars.map((failed, index) => (
          <span
            key={index}
            className="uptime-candle"
            data-status={failed ? "failed" : "healthy"}
            title={failed ? "Failed checks" : "Successful checks"}
            style={{ "--uptime-candle-index": index } as CSSProperties}
          />
        ))}
      </div>
      <div className="demo-axis demo-mono" aria-hidden>
        <span>{range} ago</span><span>{monitor.paused ? "Paused" : "Now"}</span>
      </div>
      <div className="demo-chart-heading demo-between">
        <h4>Response time</h4>
        <div className="demo-ranges" role="group" aria-label="Response time range">
          {rangeOptions.map((value) => (
            <button type="button" key={value} onClick={() => onRange(value)} aria-pressed={value === range}>{value}</button>
          ))}
        </div>
      </div>
      <LatencyChart key={`latency-${historyKey}`} points={history.points} labels={labels} />
      <div className="demo-bottom demo-between">
        <span>Demo data · Every {interval} · HTTP {monitor.down ? 503 : monitor.expectedStatus}</span>
        <div>
          {monitor.down && <button type="button" className="landing-link" onClick={onViewIncident}>View incident</button>}
          <button type="button" className="landing-link" onClick={onTogglePause}>{monitor.paused ? "Resume checks" : "Pause checks"}</button>
        </div>
      </div>
    </>
  );
}
