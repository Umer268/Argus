import { parseArgs } from "node:util";
import { createRetentionTask, logRetentionFailure } from "./retention.task.js";

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { "dry-run": { type: "boolean", default: false } } });
  const retention = createRetentionTask();
  const shutdown = new AbortController();
  const requestShutdown = () => shutdown.abort();
  process.on("SIGINT", requestShutdown);
  process.on("SIGTERM", requestShutdown);

  try {
    await retention.run({ dryRun: values["dry-run"], signal: shutdown.signal });
  } finally {
    process.removeListener("SIGINT", requestShutdown);
    process.removeListener("SIGTERM", requestShutdown);
    await retention.close();
  }
}

try {
  await main();
} catch (error) {
  logRetentionFailure(error);
  process.exitCode = 1;
}
