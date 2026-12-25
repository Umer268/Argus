import { describe, expect, test } from "vitest";
import { parsePublicAddress } from "../src/http/ip-policy.js";
import { validateHttpUrl } from "../src/http/url-policy.js";

describe("HTTP URL policy", () => {
  test("accepts only the default port for each scheme and retains the host and path", () => {
    expect(validateHttpUrl("https://EXAMPLE.com:443/status?check=health")).toEqual({
      target: {
        hostname: "example.com", hostHeader: "example.com", protocol: "https:", port: 443,
        literalAddress: null, path: "/status?check=health",
      },
    });
    expect(validateHttpUrl("http://[2606:4700:4700::1111]:80/")).toMatchObject({
      target: { hostHeader: "[2606:4700:4700::1111]", port: 80, literalAddress: { family: 6 } },
    });
    expect(validateHttpUrl("https://bücher.de./")).toMatchObject({
      target: { hostname: "xn--bcher-kva.de", hostHeader: "xn--bcher-kva.de." },
    });
  });

  test.each([
    "/status", "//example.com/status", "ftp://example.com", "file:///status", "http:example.com", "https:////example.com",
    "http://example.com:443", "https://example.com:80", "https://example.com:8443", "https://example.com:",
    "https://user:password@example.com/", "https://@example.com/", "https://example.com/#", "https://example.com/#fragment",
    "https://example.com\n/", "https://example.com/\u0085", "https://example.com\\status", "https://example.com/%zz",
    "http://example..com", "https://bad_name.com", "http://[fe80::1%25interface]", "http://127.1",
    "http://2130706433", "http://0x7f000001", "http://%31%32%37.0.0.1",
  ])("rejects unsupported or malformed URLs %j", (url) => {
    expect(validateHttpUrl(url)).toEqual({ reason: "INVALID_URL" });
  });

  test.each([
    "http://localhost", "http://localhost.", "http://sub.localhost", "http://service", "http://service.local",
    "http://metadata.google.internal", "http://device.home.arpa", "http://service.onion", "http://service.test",
    "http://127.0.0.1", "http://[::1]/", "http://[::ffff:8.8.8.8]", "http://[fc00::1]/", "http://169.254.169.254",
    "http://168.63.129.16", "http://100.100.100.200", "http://[fd00:ec2::254]/",
  ])("rejects local or non-public destinations %j", (url) => {
    expect(validateHttpUrl(url)).toEqual({ reason: "FORBIDDEN_DESTINATION" });
  });
});

describe("IP destination policy", () => {
  test.each([
    "0.0.0.0", "10.3.4.5", "100.100.100.200", "127.0.0.2", "168.63.129.16", "169.254.169.254", "172.31.1.1",
    "192.0.0.9", "192.0.2.1", "192.31.196.1", "192.52.193.1", "192.88.99.1", "192.168.2.1", "192.175.48.1",
    "198.19.1.1", "198.51.100.1", "203.0.113.1", "224.0.0.1", "240.1.2.3", "255.255.255.255",
    "::", "::1", "::ffff:8.8.8.8", "::192.168.0.1", "64:ff9b::808:808", "64:ff9b:1::1", "100::1",
    "2001::1", "2001:3::1", "2001:db8::1", "2002:0808:0808::1", "2620:4f:8000::1", "3000::1", "3ffe::1", "3fff::1", "5f00::1",
    "2606:4700:4700:1:0:5efe:808:808", "2606:4700:4700:1:200:5efe:808:808",
    "fd00:ec2::254", "fe80::1", "fe80::1%eth0", "fec0::1", "ff02::1", "127.1", "010.0.0.1",
  ])("blocks special-purpose and unsupported addresses %s", (address) => {
    expect(parsePublicAddress(address)).toBeNull();
  });

  test("accepts public IPv4 and global unicast IPv6 addresses", () => {
    expect(parsePublicAddress("8.8.8.8")).toEqual({ address: "8.8.8.8", family: 4 });
    expect(parsePublicAddress("2606:4700:4700::1111")).toEqual({ address: "2606:4700:4700::1111", family: 6 });
  });
});
