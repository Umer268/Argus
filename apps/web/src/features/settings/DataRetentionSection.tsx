import { Link } from "react-router";

export function DataRetentionSection() {
  return (
    <section className="dashboard-panel settings-panel" aria-labelledby="settings-retention">
      <h2 id="settings-retention">Data retention</h2>
      <p className="settings-note">Deployment defaults</p>
      <dl className="settings-details settings-retention">
        <div><dt>Raw check history</dt><dd>7 days</dd><dd className="settings-note">Review individual results, response times, and HTTP statuses.</dd></div>
        <div><dt>Daily aggregates</dt><dd>90 days</dd><dd className="settings-note">Daily totals preserve uptime and average latency after individual checks are archived.</dd></div>
      </dl>
      <p className="settings-note">Analytics supports ranges up to 30 days and uses daily summaries for archived periods.</p>
      <div className="settings-actions"><Link to="/app/analytics" className="btn secondary small">View analytics</Link></div>
    </section>
  );
}
