import { performance } from "node:perf_hooks";

function histogram() {
  const bins = new Uint32Array(3201);
  let count = 0;
  let totalMs = 0;
  let maxMs = 0;
  return {
    add(ms) {
      count++;
      totalMs += ms;
      maxMs = Math.max(maxMs, ms);
      const bucket = ms < 200 ? Math.floor(ms * 10) : 2000 + Math.floor((ms - 200) / 50);
      bins[Math.min(bucket, bins.length - 1)]++;
    },
    read() {
      function percentile(fraction) {
        if (!count) return null;
        let running = 0;
        for (let i = 0; i < bins.length; i++) {
          running += bins[i];
          if (running >= Math.ceil(count * fraction)) return i < 2000 ? (i + 1) / 10 : 200 + (i - 1999) * 50;
        }
      }
      return { count, totalMs, mean: count ? totalMs / count : null, max: count ? maxMs : null,
        p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99) };
    },
  };
}

function category(sql) {
  if (/^(?:BEGIN|COMMIT|ROLLBACK)$/.test(sql)) return sql;
  if (sql.includes("AS monitor_summary") && sql.includes("AS recent_incidents")) return "dashboard";
  if (sql.startsWith("SELECT auth_version FROM users")) return "auth_version";
  if (sql.includes("FOR UPDATE OF m SKIP LOCKED")) return "due_selection";
  if (sql.startsWith("INSERT INTO outbox_events")) return "outbox_insert";
  if (sql.startsWith("SELECT") && sql.includes("deduplication_key") && sql.includes("FROM outbox_events")) return "outbox_conflict_check";
  if (sql.startsWith("UPDATE monitors") && sql.includes("next_check_at")) return "schedule_advance";
  if (sql.startsWith("INSERT INTO monitor_checks")) return "check_insert";
  if (sql.includes("WHERE relation_name")) return "storage_probe";
  return "other";
}

export function poolTelemetry() {
  const pools = new Map();
  let enabled = false;
  function track(pool, name) {
    const measurements = {
      checkout: histogram(), hold: histogram(), query: histogram(), transaction: histogram(), queries: new Map(),
    };
    pools.set(name, measurements);
    const owned = new WeakMap();
    const decorated = new WeakSet();
    const categorized = new Map();
    const originalConnect = pool.connect.bind(pool);

    function checkedOut(start, client) {
      const tracked = enabled;
      const state = { start: performance.now(), tracked, transaction: undefined };
      owned.set(client, state);
      if (tracked) measurements.checkout.add(state.start - start);
      if (decorated.has(client)) return;
      decorated.add(client);
      const query = client.query.bind(client);
      client.query = function (...args) {
        const state = owned.get(client);
        if (!state?.tracked) return query(...args);
        const start = performance.now();
        const sql = typeof args[0] === "string" ? args[0] : args[0]?.text ?? "";
        if (!categorized.has(sql)) categorized.set(sql, category(sql.trim()));
        const kind = categorized.get(sql);
        if (kind === "BEGIN") state.transaction = start;
        const completed = () => {
          const now = performance.now();
          measurements.query.add(now - start);
          if (!measurements.queries.has(kind)) measurements.queries.set(kind, histogram());
          measurements.queries.get(kind).add(now - start);
          if ((kind === "COMMIT" || kind === "ROLLBACK") && state.transaction !== undefined) {
            measurements.transaction.add(now - state.transaction);
            state.transaction = undefined;
          }
        };
        const last = args.length - 1;
        const callback = args[last];
        if (typeof callback === "function") {
          args[last] = function (...result) { completed(); return callback.apply(this, result); };
          return query(...args);
        }
        const result = query(...args);
        return result?.finally ? result.finally(completed) : result;
      };
    }

    pool.connect = function (callback) {
      const start = performance.now();
      if (typeof callback === "function") {
        return originalConnect((error, client, release) => {
          if (!error) checkedOut(start, client);
          callback(error, client, release);
        });
      }
      return originalConnect().then((client) => { checkedOut(start, client); return client; });
    };
    pool.on("release", (_error, client) => {
      const state = owned.get(client);
      if (state?.tracked) measurements.hold.add(performance.now() - state.start);
      owned.delete(client);
    });
    return pool;
  }
  return {
    track,
    start() { enabled = true; },
    stop() { enabled = false; },
    read() {
      return Object.fromEntries([...pools].map(([name, data]) => [name, {
        checkout: data.checkout.read(), hold: data.hold.read(), query: data.query.read(), transaction: data.transaction.read(),
        queries: Object.fromEntries([...data.queries].map(([kind, times]) => [kind, times.read()])),
      }]));
    },
  };
}
