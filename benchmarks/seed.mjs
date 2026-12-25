
export function writerCount(config) {
  if (config.mix === "read" || config.mode === "pipeline") return 0;
  const arrivals = config.rate * (config.warmup + config.seconds);
  return Math.ceil((Math.ceil(arrivals / (config.mix === "write" ? 2 : 8)) + 2) / 19);
}

export async function seed(db, config) {
  const writerTotal = writerCount(config);
  const { rows: readers } = await db.query(`
    INSERT INTO users (name, email, email_verified_at)
    SELECT 'Benchmark reader ' || n, 'reader-' || n || '@example.test', now()
    FROM generate_series(1, $1::integer) AS n
    RETURNING id, email`, [Math.ceil(config.monitors / 10)]);
  const { rows: monitors } = await db.query(`
    INSERT INTO monitors (user_id, name, url, interval_seconds, next_check_at)
    SELECT owners[((n - 1) / 10) + 1], 'Benchmark monitor ' || n,
      'https://monitor.example.test/' || n, 60, now() + interval '1 day'
    FROM (SELECT $1::uuid[] AS owners) AS x, generate_series(1, $2::integer) AS n
    RETURNING id, user_id, name`, [readers.map((row) => row.id), config.monitors]);
  monitors.sort((a, b) => Number(a.name.split(" ").at(-1)) - Number(b.name.split(" ").at(-1)));

  const writers = writerTotal ? (await db.query(`
    INSERT INTO users (name, email, email_verified_at)
    SELECT 'Benchmark writer ' || n, 'writer-' || n || '@example.test', now()
    FROM generate_series(1, $1::integer) AS n RETURNING id`, [writerTotal])).rows : [];
  const writeIds = writers.length ? (await db.query(`
    INSERT INTO monitors (user_id, name, url, is_active, next_check_at)
    SELECT id, 'Benchmark patch target', 'https://monitor.example.test/patch', false, now() + interval '1 day'
    FROM unnest($1::uuid[]) AS t(id) RETURNING id, user_id`, [writers.map((row) => row.id)])).rows : [];

  await db.query("INSERT INTO monitor_states (monitor_id) SELECT id FROM monitors");
  await db.query("CREATE TABLE benchmark_slots (monitor_id uuid PRIMARY KEY, ordinal integer NOT NULL, first_at timestamptz)");
  await db.query(`INSERT INTO benchmark_slots (monitor_id, ordinal)
    SELECT id, n FROM unnest($1::uuid[]) WITH ORDINALITY AS t(id, n)`, [monitors.map((row) => row.id)]);

  let historicalChecks = 0;
  if (config.mode !== "pipeline") {
    for (let offset = 0; offset < monitors.length; offset += 40) {
      const result = await db.query(`
        INSERT INTO monitor_checks (monitor_id, outbox_event_id, config_version, worker_id, scheduled_at,
          started_at, completed_at, response_time_ms, status_code, response_size_bytes, is_success, error_type)
        SELECT m.monitor_id, gen_random_uuid(), 1, 'historical-benchmark', ts, ts,
          ts + latency * interval '1 millisecond', latency, CASE WHEN ok THEN 200 ELSE 503 END,
          1500 + (sample.n * m.ordinal) % 3000, ok, CASE WHEN NOT ok THEN 'UNEXPECTED_STATUS' END
        FROM benchmark_slots m
        CROSS JOIN generate_series(1, $3::integer * 60) AS sample(n)
        CROSS JOIN LATERAL (
          SELECT date_trunc('minute', statement_timestamp()) - sample.n * interval '1 minute'
              + (m.ordinal % 60) * interval '1 second' AS ts,
            25 + ((sample.n * 37 + m.ordinal * 13) % 475) AS latency,
            (sample.n + m.ordinal * 3) % 100 NOT BETWEEN 0 AND 2 AS ok
        ) AS sample_data
        WHERE m.ordinal > $1 AND m.ordinal <= $2`, [offset, offset + 40, config["history-hours"]]);
      historicalChecks += result.rowCount;
    }
    await db.query(`
      INSERT INTO incidents (monitor_id, config_version, started_at, detected_at, resolved_at, failure_reason, resolution_reason, created_at)
      SELECT monitor_id, 1, start_at, start_at + interval '2 minutes', start_at + interval '8 minutes',
        'UNEXPECTED_STATUS', 'RECOVERED', start_at + interval '2 minutes'
      FROM benchmark_slots m CROSS JOIN LATERAL (
        SELECT statement_timestamp() - (20 + m.ordinal % 300) * interval '1 minute' AS start_at
      ) t`);
    await db.query(`
      INSERT INTO notifications (incident_id, event_type, recipient, template_data, status, created_at, completed_at, last_error)
      SELECT i.id, t.event, u.email, '{}'::jsonb, 'SUPPRESSED',
        CASE WHEN t.event = 'OPENED' THEN i.detected_at ELSE i.resolved_at END, i.resolved_at, 'delivery_disabled'
      FROM incidents i JOIN monitors m ON m.id = i.monitor_id JOIN users u ON u.id = m.user_id
      CROSS JOIN (VALUES ('OPENED'), ('RESOLVED')) AS t(event)`);
  }
  for (const table of ["users", "monitors", "monitor_states", "monitor_checks", "incidents", "notifications", "benchmark_slots"]) {
    await db.query("ANALYZE " + table);
  }
  const byUser = new Map();
  for (const row of monitors) {
    if (!byUser.has(row.user_id)) byUser.set(row.user_id, []);
    byUser.get(row.user_id).push(row.id);
  }
  const patchTargets = new Map(writeIds.map((row) => [row.user_id, row.id]));
  return {
    readers: readers.map((row) => ({ userId: row.id, monitors: byUser.get(row.id) })),
    writers: writers.map((row) => ({ userId: row.id, monitor: patchTargets.get(row.id) })),
    historicalChecks,
  };
}
