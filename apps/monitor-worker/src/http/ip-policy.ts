import { isIP } from "node:net";
import ipaddr from "ipaddr.js";

export interface PublicAddress {
  address: string;
  family: 4 | 6;
}

// IANA IPv4 special-purpose allocations, multicast, and Azure's platform virtual address.
const blockedIpv4 = [
  "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12",
  "192.0.0.0/24", "192.0.2.0/24", "192.31.196.0/24", "192.52.193.0/24", "192.88.99.0/24", "192.168.0.0/16",
  "192.175.48.0/24", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "224.0.0.0/4", "240.0.0.0/4",
  "168.63.129.16/32",
].map((range) => ipaddr.IPv4.parseCIDR(range));

// Public RIR allocations from the IANA IPv6 Global Unicast registry (2025-10-10).
const globalIpv6 = [
  "2001:200::/23", "2001:400::/23", "2001:600::/23", "2001:800::/22", "2001:c00::/23", "2001:e00::/23",
  "2001:1200::/23", "2001:1400::/22", "2001:1800::/23", "2001:1a00::/23", "2001:1c00::/22", "2001:2000::/19",
  "2001:4000::/23", "2001:4200::/23", "2001:4400::/23", "2001:4600::/23", "2001:4800::/23", "2001:4a00::/23",
  "2001:4c00::/23", "2001:5000::/20", "2001:8000::/19", "2001:a000::/20", "2001:b000::/20", "2003::/18",
  "2400::/12", "2410::/12", "2600::/12", "2610::/23", "2620::/23", "2630::/12", "2800::/12", "2a00::/12",
  "2a10::/12", "2c00::/12",
].map((range) => ipaddr.IPv6.parseCIDR(range));
const blockedIpv6 = ["2001:db8::/32", "2620:4f:8000::/48"]
  .map((range) => ipaddr.IPv6.parseCIDR(range));

export function parsePublicAddress(address: string): PublicAddress | null {
  const family = isIP(address);
  if (family === 4) {
    const ip = ipaddr.IPv4.parse(address);
    if (!blockedIpv4.some((range) => ip.match(range))) return { address, family };
  } else if (family === 6 && !address.includes("%")) {
    const ip = ipaddr.IPv6.parse(address);
    // ISATAP transition addresses can use an otherwise public-looking IPv6 prefix.
    const isIsatap = (ip.parts[4] === 0 || ip.parts[4] === 0x0200) && ip.parts[5] === 0x5efe;
    if (!isIsatap && globalIpv6.some((range) => ip.match(range)) && !blockedIpv6.some((range) => ip.match(range))) {
      return { address, family };
    }
  }
  return null;
}
