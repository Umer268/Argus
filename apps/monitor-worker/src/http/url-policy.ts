import { isIP } from "node:net";
import { parsePublicAddress, type PublicAddress } from "./ip-policy.js";

export interface HttpTarget {
  protocol: "http:" | "https:";
  hostname: string;
  hostHeader: string;
  port: 80 | 443;
  path: string;
  literalAddress: PublicAddress | null;
}

type UrlDecision = { target: HttpTarget } | { reason: "INVALID_URL" | "FORBIDDEN_DESTINATION" };

const localSuffixes = [
  "localhost", "local", "localdomain", "internal", "intranet", "lan", "home", "corp", "home.arpa",
  "test", "invalid", "example", "onion", "alt",
];
const dnsLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export function validateHttpUrl(input: string): UrlDecision {
  if (typeof input !== "string" || input.length > 2048 || /[\s\p{Cc}\p{Cf}\\#]|%(?![0-9a-f]{2})/iu.test(input)) {
    return { reason: "INVALID_URL" };
  }
  const authority = /^https?:\/\/([^/?]+)/i.exec(input)?.[1];
  if (!authority || /[@%]/.test(authority) || !URL.canParse(input)) return { reason: "INVALID_URL" };

  const url = new URL(input);
  if (url.protocol !== "http:" && url.protocol !== "https:") return { reason: "INVALID_URL" };
  const port = url.protocol === "https:" ? 443 : 80;
  const originalHost = authority.startsWith("[") ? authority.slice(0, authority.indexOf("]") + 1) : authority.split(":", 1)[0];
  const explicitPort = authority.slice(originalHost.length);
  if (url.port || (explicitPort && explicitPort !== `:${port}`)) return { reason: "INVALID_URL" };

  const hostname = url.hostname.startsWith("[") ? url.hostname.slice(1, -1) : url.hostname.replace(/\.$/, "");
  const family = isIP(hostname);
  let literalAddress: PublicAddress | null = null;
  if (family) {
    // The URL parser normalizes legacy IPv4 formats. Accept only the original dotted-decimal form.
    if (family === 4 && originalHost !== hostname) return { reason: "INVALID_URL" };
    literalAddress = parsePublicAddress(hostname);
    if (!literalAddress) return { reason: "FORBIDDEN_DESTINATION" };
  } else {
    const labels = hostname.split(".");
    if (hostname.length > 253 || !labels.every((label) => dnsLabel.test(label))) return { reason: "INVALID_URL" };
    if (labels.length < 2 || localSuffixes.some((suffix) => hostname === suffix || hostname.endsWith(`.${suffix}`))) {
      return { reason: "FORBIDDEN_DESTINATION" };
    }
  }

  return { target: { protocol: url.protocol, hostname, hostHeader: url.host, port, path: url.pathname + url.search, literalAddress } };
}
