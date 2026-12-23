import { Resolver } from "node:dns/promises";
import { parsePublicAddress, type PublicAddress } from "./ip-policy.js";

type DnsError = "DNS_ERROR" | "TIMEOUT";
type DnsResolution =
  | { kind: "resolved"; address: PublicAddress }
  | { kind: "failed"; errorType: DnsError }
  | { kind: "rejected" | "aborted" };

const dnsTimeoutMs = 5_000;

async function resolveFamily(resolver: Resolver, name: string, family: 4 | 6): Promise<PublicAddress[] | DnsError> {
  let records: string[];
  try {
    records = await (family === 4 ? resolver.resolve4(name) : resolver.resolve6(name));
  } catch (error) {
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    if (code === "ENODATA") return [];
    return code === "ETIMEOUT" ? "TIMEOUT" : "DNS_ERROR";
  }

  return records.map((record) => {
    const address = parsePublicAddress(record);
    if (address?.family !== family) throw new Error("Destination is forbidden");
    return address;
  });
}

export async function resolvePublicAddress(hostname: string, signal: AbortSignal): Promise<DnsResolution> {
  if (signal.aborted) return { kind: "aborted" };

  const resolver = new Resolver({ tries: 1 });
  const name = `${hostname}.`;
  const resolution = Promise.all([resolveFamily(resolver, name, 4), resolveFamily(resolver, name, 6)])
    .then<DnsResolution, DnsResolution>(([ipv4, ipv6]) => {
      if (ipv4 === "TIMEOUT" || ipv6 === "TIMEOUT") return { kind: "failed", errorType: "TIMEOUT" };
      if (ipv4 === "DNS_ERROR" || ipv6 === "DNS_ERROR") return { kind: "failed", errorType: "DNS_ERROR" };
      const address = ipv4[0] ?? ipv6[0];
      return address ? { kind: "resolved", address } : { kind: "failed", errorType: "DNS_ERROR" };
    }, () => ({ kind: "rejected" }));

  let stop!: (resolution: DnsResolution) => void;
  const interruption = new Promise<DnsResolution>((resolve) => { stop = resolve; });
  const onAbort = () => stop({ kind: "aborted" });
  const timer = setTimeout(() => stop({ kind: "failed", errorType: "TIMEOUT" }), dnsTimeoutMs);
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    return await Promise.race([resolution, interruption]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
    resolver.cancel();
  }
}
