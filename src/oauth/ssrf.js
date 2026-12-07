import { lookup as dnsLookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

/**
 * Addresses AgentCraft must never fetch from on a client's behalf: loopback, private,
 * link-local, CGNAT, multicast, unspecified, reserved and documentation ranges, IPv6 ULA,
 * and IPv6 forms that embed IPv4 (mapped addresses are checked against the IPv4 rules).
 */
const BLOCKED = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
]) {
  BLOCKED.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of [
  ['::', 96],
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['2001::', 32],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
]) {
  BLOCKED.addSubnet(network, prefix, 'ipv6');
}
BLOCKED.addAddress('::1', 'ipv6');

/**
 * Whether an IP address is off limits.
 * @param {string} address
 * @returns {boolean} true when blocked (unparseable input is blocked too)
 */
export function isBlockedAddress(address) {
  const family = isIP(address);
  if (family === 0) return true;
  return BLOCKED.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

/** The default resolver: every address the system resolver returns for a host name. */
export const systemResolveDns = (hostname) => dnsLookup(hostname, { all: true, verbatim: true });

/**
 * Checks a URL before fetching it: https on port 443, no credentials, and every address the
 * host resolves to must be public.
 * @param {string} value
 * @param {(hostname: string) => Promise<{ address: string }[]>} resolveDns
 * @returns {Promise<string | null>} why the URL is refused, or null
 */
export async function urlProblem(value, resolveDns) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return 'is not a URL';
  }
  if (url.protocol !== 'https:') return 'must use https';
  if (url.port && url.port !== '443') return 'must use port 443';
  if (url.username || url.password) return 'must not contain credentials';
  const host = url.hostname.replace(/^\[|\]$/g, '');
  let addresses;
  try {
    addresses = isIP(host) ? [{ address: host }] : await resolveDns(host);
  } catch {
    return 'host could not be resolved';
  }
  if (addresses.length === 0) return 'host could not be resolved';
  return addresses.some((a) => isBlockedAddress(a.address))
    ? 'host resolves to a private or reserved address'
    : null;
}

/**
 * A `lookup` for `node:https` that re-checks the addresses at connect time, so a host can't
 * resolve to a public address for the check and a private one for the connection.
 * @param {(hostname: string) => Promise<{ address: string, family: number }[]>} resolveDns
 * @returns {Function}
 */
export function guardedLookup(resolveDns) {
  return (hostname, options, callback) => {
    resolveDns(hostname)
      .then((addresses) => {
        const blocked =
          addresses.length === 0 || addresses.some((a) => isBlockedAddress(a.address));
        if (blocked) throw new Error('Refusing to connect to a private or reserved address');
        if (options?.all) return callback(null, addresses);
        return callback(null, addresses[0].address, addresses[0].family);
      })
      .catch((error) => callback(error));
  };
}
