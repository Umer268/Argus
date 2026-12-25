import winston from "winston";

const secretFields = /password|passphrase|otp|token|authorization|cookie|credential|secret|api[_-]?key|connection[_-]?string|database[_-]?url|redis[_-]?url|request[_-]?body|response[_-]?body|^body$|^headers$|^stack$/i;

function redact(value: unknown, depth = 0): unknown {
  if (value instanceof Error) return { errorCategory: "unexpected_error" };
  if (typeof value !== "object" || value === null) return value;
  if (depth >= 5) return "[omitted]";
  if (Array.isArray(value)) return value.map((item) => redact(item, depth + 1));
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [
    key, secretFields.test(key) ? "[redacted]" : redact(item, depth + 1),
  ]));
}

const protectLog = winston.format((info) => {
  if (info instanceof Error || info.message instanceof Error) info.message = "Unexpected error";
  for (const key of Object.keys(info)) {
    info[key] = secretFields.test(key) ? "[redacted]" : redact(info[key]);
  }
  return info;
});

export function createLogger(service: string) {
  const level = process.env.LOG_LEVEL?.trim() || "info";
  if (!Object.hasOwn(winston.config.npm.levels, level)) throw new Error("Invalid LOG_LEVEL.");

  return winston.createLogger({
    level,
    defaultMeta: { service },
    format: winston.format.combine(protectLog(), winston.format.timestamp(), winston.format.json()),
    transports: [new winston.transports.Console()],
  });
}
