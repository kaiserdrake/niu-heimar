// Which addresses the hub may download from, and which hosts a plugin may declare.

import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import os from 'node:os';

const reserved4 = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) reserved4.addSubnet(net, prefix, 'ipv4');

// IPv6 is an allow list: global unicast, without the ranges that embed or document other addresses.
// Loopback, link-local, unique-local, multicast, IPv4-mapped and NAT64 all fall outside it.
const global6 = new BlockList();
global6.addSubnet('2000::', 3, 'ipv6');
const reserved6 = new BlockList();
for (const [net, prefix] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const)
  reserved6.addSubnet(net, prefix, 'ipv6');

const ownAddresses = () =>
  Object.values(os.networkInterfaces()).flatMap(list => list ?? []).map(entry => entry.address.split('%')[0]);

export function isPublicAddress(address: string, own: readonly string[] = ownAddresses()): boolean {
  const family = isIP(address);
  if (!family || own.includes(address)) return false;
  return family === 4
    ? !reserved4.check(address, 'ipv4')
    : global6.check(address, 'ipv6') && !reserved6.check(address, 'ipv6');
}

export type Resolve = (hostname: string) => Promise<string[]>;
export const resolveHost: Resolve = async hostname =>
  (await lookup(hostname, { all: true })).map(entry => entry.address);

/** A URL hostname without the brackets of an IPv6 literal. */
export const bareHost = (hostname: string) => hostname.replace(/^\[|\]$/g, '').toLowerCase();

/** Names this hub is reached by. A plugin must not declare any of them as a network host. */
export function isOwnHostName(hostname: string, requestHost?: string): boolean {
  const name = bareHost(hostname).replace(/\.$/, '');
  const machine = os.hostname().toLowerCase();
  const names = ['localhost', machine, process.env.WEB_HOST, process.env.HUB_HOST,
    // A leading dot means "any subdomain" to Vite; that is not a name of this machine.
    ...(process.env.VITE_ALLOWED_HOSTS ?? '').split(',').filter(entry => !entry.trim().startsWith('.'))];
  for (const value of [process.env.NIU_PUBLIC_URL, requestHost && 'http://' + requestHost]) {
    try { if (value) names.push(new URL(value).hostname); } catch { /* Ignore an invalid address. */ }
  }
  if (names.some(entry => entry && bareHost(entry.trim()) === name)) return true;
  // MagicDNS name of this machine on any tailnet.
  return name.endsWith('.ts.net') && name.startsWith(machine.split('.')[0] + '.');
}

/**
 * Declared hosts that lead back to this machine. Other private addresses stay allowed: a plugin may
 * use a server of the user's own, and the review screen shows it. A name that does not resolve now
 * is accepted.
 */
export async function ownNetworkOrigins(
  origins: readonly string[],
  requestHost?: string,
  resolve: Resolve = resolveHost,
): Promise<string[]> {
  const own = new Set(ownAddresses());
  const local = (address: string) => own.has(address) || /^(127\.|0\.|::1$|::$|::ffff:127\.)/.test(address);
  const found: string[] = [];
  for (const origin of origins) {
    const { hostname } = new URL(origin);
    if (isOwnHostName(hostname, requestHost)
      || (await resolve(hostname).catch(() => [] as string[])).some(local)) found.push(origin);
  }
  return found;
}
