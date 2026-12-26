export type DemoMonitor = {
  id: number;
  name: string;
  url: string;
  method: "GET" | "HEAD";
  interval: number;
  expectedStatus: number;
  typicalLatency: number;
  down?: boolean;
  paused?: boolean;
};

export const initialMonitors: DemoMonitor[] = [
  { id: 1, name: "Auth API", url: "api.example.com/v1/auth", method: "GET", interval: 60, expectedStatus: 200, typicalLatency: 124 },
  { id: 2, name: "Payments API", url: "api.example.com/payments", method: "GET", interval: 60, expectedStatus: 200, typicalLatency: 82, down: true },
  { id: 3, name: "Search API", url: "api.example.com/search", method: "GET", interval: 60, expectedStatus: 200, typicalLatency: 196 },
  { id: 4, name: "Webhooks", url: "hooks.example.com/events", method: "GET", interval: 60, expectedStatus: 200, typicalLatency: 72 },
  { id: 5, name: "Orders API", url: "api.example.com/orders", method: "GET", interval: 60, expectedStatus: 200, typicalLatency: 148 },
  { id: 6, name: "Public site", url: "www.example.com", method: "HEAD", interval: 60, expectedStatus: 200, typicalLatency: 98 },
];

export const intervals = [
  { seconds: 30, label: "30 seconds" },
  { seconds: 60, label: "1 minute" },
  { seconds: 300, label: "5 minutes" },
  { seconds: 3600, label: "1 hour" },
  { seconds: 86400, label: "1 day" },
];

export const ranges = {
  "1h": { seconds: 3600, labels: ["13:05", "13:20", "13:35", "13:50", "14:05"] },
  "24h": { seconds: 86400, labels: ["14:05", "20:05", "02:05", "08:05", "14:05"] },
  "7d": { seconds: 604800, labels: ["Dec 19", "Dec 21", "Dec 23", "Dec 26"] },
  "30d": { seconds: 2592000, labels: ["Nov 26", "Dec 06", "Dec 16", "Dec 26"] },
};

export type DemoRange = keyof typeof ranges;
export const rangeOptions = Object.keys(ranges) as DemoRange[];

export function demoStatus(monitor: DemoMonitor) {
  return monitor.down ? "DOWN" : "UP";
}

export function demoHistory(monitor: DemoMonitor, range: DemoRange) {
  const count = Math.max(1, Math.floor(ranges[range].seconds / monitor.interval));
  const failed = monitor.down ? Math.min(count, 3) : 0;
  const samples = count - failed;
  const bucketCount = Math.max(2, Math.min(160, count));
  const buckets = Array.from({ length: bucketCount }, () => ({ total: 0, samples: 0 }));
  const checks: number[] = [];
  let total = 0;
  let seed = 113 + monitor.id * 37 + ranges[range].seconds;
  let bucketNoise = 0;
  let previousBucket = -1;

  for (let i = 0; i < samples; i++) {
    // Samples and chart buckets are deterministic, including across pause and resume.
    const bucketIndex = Math.floor(i * bucketCount / count);
    seed = seed * 16807 % 2147483647;
    if (bucketIndex !== previousBucket) {
      bucketNoise = seed / 2147483647;
      previousBucket = bucketIndex;
    }
    const x = i / Math.max(1, count - 1) * 159;
    const spike = .42 * Math.exp(-((x - 32) ** 2) / 3)
      + 1.06 * Math.exp(-((x - 91) ** 2) / 3)
      + .62 * Math.exp(-((x - 128) ** 2) / 3);
    const value = Math.round(monitor.typicalLatency * (
      .79 + .32 * bucketNoise + .09 * seed / 2147483647
      + .055 * Math.sin(x / 5) + .055 * Math.cos(x / 3) + spike
    ));
    const bucket = buckets[bucketIndex];
    bucket.total += value;
    bucket.samples++;
    checks.push(value);
    total += value;
  }

  const points = buckets.map(({ total, samples }) => samples ? Math.round(total / samples) : null);
  const barCount = Math.min(count, 60);
  const bars = Array.from({ length: barCount }, (_, i) => {
    const end = Math.floor((i + 1) * count / barCount);
    return end > samples;
  });
  checks.sort((a, b) => a - b);
  const rank = (samples - 1) * .95;
  const lower = Math.floor(rank);
  const p95 = samples ? checks[lower] + (checks[Math.ceil(rank)] - checks[lower]) * (rank - lower) : null;

  return {
    points,
    bars,
    failed,
    count,
    uptime: Number((samples / count * 100).toFixed(3)),
    average: samples ? Math.round(total / samples) : null,
    p95: p95 === null ? null : Math.round(p95),
  };
}
