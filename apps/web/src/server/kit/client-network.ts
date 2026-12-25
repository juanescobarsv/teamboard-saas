import { isIPv6 } from "node:net";

/**
 * The part of an address that identifies one client: an IPv6 connection usually owns a whole /64,
 * so only that prefix counts. IPv4, and anything that is not an address, is used as it is.
 */
export function clientNetwork(ip: string): string {
  if (!isIPv6(ip) || ip.includes("%")) return ip;
  // The URL parser gives one canonical spelling: lower case, no leading zeros, "::" for the gap.
  const [head = "", tail] = new URL(`http://[${ip}]`).hostname.slice(1, -1).split("::");
  const left = head.split(":").filter(Boolean);
  const right = (tail ?? "").split(":").filter(Boolean);
  const groups = [...left, ...Array<string>(8 - left.length - right.length).fill("0"), ...right];
  if (groups.slice(0, 5).every((g) => g === "0") && groups[5] === "ffff") {
    const bytes = groups.slice(6).flatMap((g) => [parseInt(g, 16) >> 8, parseInt(g, 16) & 255]);
    return bytes.join(".");
  }
  return `${groups.slice(0, 4).join(":")}::/64`;
}
