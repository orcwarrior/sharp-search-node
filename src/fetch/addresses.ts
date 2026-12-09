/**
 * addresses.ts — SSRF guard: is a resolved IP reachable from the public internet?
 *
 * Exact port of fetch.py's `public()` plus the DNS lookup and CONNECT_TO value that `pin()` needs.
 * The special-use networks below are copied from CPython's `ipaddress` module (verified against
 * python:3.13-slim) so `is_global`/`is_private`/`is_multicast` agree with the Python implementation.
 */
import ipaddr from "ipaddr.js";
import { promises as dns } from "node:dns";

type Addr = ipaddr.IPv4 | ipaddr.IPv6;

// CPython ipaddress special-use networks (IPv4Address._constants / IPv6Address._constants).
const V4_PRIVATE = [
  "0.0.0.0/8", "10.0.0.0/8", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.0.0.0/24",
  "192.0.0.170/31", "192.0.2.0/24", "192.168.0.0/16", "198.18.0.0/15", "198.51.100.0/24",
  "203.0.113.0/24", "240.0.0.0/4", "255.255.255.255/32",
];
const V4_PRIVATE_EXCEPTIONS = ["192.0.0.9/32", "192.0.0.10/32"];
const V4_PUBLIC = "100.64.0.0/10"; // CGNAT: neither global nor private.
const V4_MULTICAST = "224.0.0.0/4";
const V6_PRIVATE = [
  "::1/128", "::/128", "::ffff:0.0.0.0/96", "64:ff9b:1::/48", "100::/64", "2001::/23",
  "2001:db8::/32", "2002::/16", "3fff::/20", "fc00::/7", "fe80::/10",
];
const V6_PRIVATE_EXCEPTIONS = ["2001:1::1/128", "2001:1::2/128", "2001:3::/32", "2001:4:112::/48", "2001:20::/28", "2001:30::/28"];
const V6_MULTICAST = "ff00::/8";
const NAT64 = "64:ff9b::/96";

function inCidr(address: Addr, cidr: string): boolean {
  const [network, bits] = ipaddr.parseCIDR(cidr);
  return address.match(network, bits);
}

function v4IsPrivate(a: ipaddr.IPv4): boolean {
  return V4_PRIVATE.some((c) => inCidr(a, c)) && !V4_PRIVATE_EXCEPTIONS.some((c) => inCidr(a, c));
}
function v4IsGlobal(a: ipaddr.IPv4): boolean {
  return !inCidr(a, V4_PUBLIC) && !v4IsPrivate(a);
}
function v4IsMulticast(a: ipaddr.IPv4): boolean {
  return inCidr(a, V4_MULTICAST);
}
function v6IsPrivate(a: ipaddr.IPv6): boolean {
  return V6_PRIVATE.some((c) => inCidr(a, c)) && !V6_PRIVATE_EXCEPTIONS.some((c) => inCidr(a, c));
}
function v6IsGlobal(a: ipaddr.IPv6): boolean {
  return !v6IsPrivate(a);
}
function v6IsMulticast(a: ipaddr.IPv6): boolean {
  return inCidr(a, V6_MULTICAST);
}

/** fetch.py `public(ip)`: strip zone, unwrap IPv4-mapped, fold NAT64 to its lower 32 bits. */
export function isPublic(address: string): boolean {
  let addr: Addr = ipaddr.parse(address.split("%")[0]);
  if (addr.kind() === "ipv6") {
    const v6 = addr as ipaddr.IPv6;
    if (v6.isIPv4MappedAddress()) {
      addr = v6.toIPv4Address();
    } else if (inCidr(v6, NAT64)) {
      addr = ipaddr.fromByteArray(v6.toByteArray().slice(12));
    }
  }
  if (addr.kind() === "ipv4") {
    const v4 = addr as ipaddr.IPv4;
    return v4IsGlobal(v4) && !v4IsMulticast(v4);
  }
  const v6 = addr as ipaddr.IPv6;
  return v6IsGlobal(v6) && !v6IsMulticast(v6);
}

/** fetch.py `pin`'s IP choice: prefer an IPv4 (no ":") address, else the first result. */
export function pickAddress(ips: string[]): string {
  let best: string | undefined;
  for (const ip of ips) {
    if (best === undefined || (ip.includes(":") ? 1 : 0) < (best.includes(":") ? 1 : 0)) best = ip;
  }
  if (best === undefined) throw new Error("no addresses resolved");
  return best;
}

/** The CONNECT_TO slist entry fetch.py builds: `::[ip]:port` for IPv6, `::ip:port` for IPv4. */
export function connectToValue(ip: string, port: number): string {
  return `::${ip.includes(":") ? `[${ip}]` : ip}:${port}`;
}

/** Default DNS: every A/AAAA record for the host, as bare IP strings. Throws on failure. */
export async function resolveHost(hostname: string, port: number): Promise<string[]> {
  const records = await dns.lookup(hostname, { all: true, verbatim: true });
  return records.map((r) => r.address);
}

export type Resolver = (hostname: string, port: number) => Promise<string[]>;
