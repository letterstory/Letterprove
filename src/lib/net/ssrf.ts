import {
  lookup as lookupCallback,
  type LookupAddress,
  type LookupOptions,
} from "node:dns";
import { isIP } from "node:net";
import type { Agent } from "undici";

/**
 * Outbound requests to a host a vendor chose (a self-hosted PostHog). The
 * hostname check in normalizeApiHost is a string check: a public name can
 * still resolve to a private, loopback or cloud-metadata address. `safeFetch`
 * connects only to addresses it has checked (the socket gets the same answer
 * the check saw, so DNS rebinding can't slip through) and refuses redirects.
 */

/** True for private, loopback, link-local, CGNAT, multicast and reserved addresses, and IPv6 forms that wrap one. */
export function isBlockedIp(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) {
    const p = ip.split(".").map(Number);
    const [a, b] = p;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // link-local, cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a === 192 && b === 0 && p[2] === 0) return true; // IETF protocol assignments
    if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
    if (a >= 224) return true; // multicast, reserved
    return false;
  }
  if (v === 6) {
    const lower = ip.toLowerCase();
    if (lower === "::" || lower === "::1") return true;
    if (/^fe[89ab][0-9a-f]:/.test(lower)) return true; // link-local fe80::/10
    if (lower.startsWith("fc") || lower.startsWith("fd")) return true; // unique local
    if (lower.startsWith("ff")) return true; // multicast
    if (lower.startsWith("64:ff9b:")) return true; // NAT64
    const dotted = lower.match(/^::(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/);
    if (dotted && isIP(dotted[1]) === 4) return isBlockedIp(dotted[1]);
    const wrapped =
      lower.match(/^::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/) ??
      lower.match(/^2002:([0-9a-f]{1,4}):([0-9a-f]{1,4})(?::|$)/);
    if (wrapped) {
      const hi = parseInt(wrapped[1], 16);
      const lo = parseInt(wrapped[2], 16);
      return isBlockedIp(`${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`);
    }
    return false;
  }
  return true; // not an IP: callers resolve first
}

class BlockedAddressError extends Error {
  code = "ESSRF";
  constructor(hostname: string) {
    super(`${hostname} resolves to a private or reserved address`);
  }
}

type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | LookupAddress[],
  family?: number,
) => void;

/** The resolver safeFetch's sockets use: it hands over only addresses it checked. */
export function lookupPublic(
  hostname: string,
  options: LookupOptions,
  callback: LookupCallback,
): void {
  lookupCallback(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, []);
    if (!addresses.length || addresses.some((a) => isBlockedIp(a.address)))
      return callback(new BlockedAddressError(hostname), []);
    if (options.all) return callback(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });
}

let publicOnly: Promise<Agent> | undefined;
function publicOnlyAgent(): Promise<Agent> {
  publicOnly ??= import("undici").then(
    ({ Agent }) => new Agent({ connect: { lookup: lookupPublic } }),
  );
  return publicOnly;
}

/** fetch() for a vendor-chosen URL: public addresses only, and no redirects (a redirect would carry the key elsewhere). */
export async function safeFetch(
  input: string | URL,
  init: RequestInit = {},
): Promise<Response> {
  const url = new URL(String(input));
  if (url.protocol !== "https:") throw new TypeError("https only");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && isBlockedIp(host)) throw new BlockedAddressError(host);
  return fetch(url, {
    ...init,
    redirect: "error",
    dispatcher: await publicOnlyAgent(),
  } as RequestInit);
}
