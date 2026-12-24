// Fetches a release archive over HTTPS, refusing private addresses on every hop.

import { lookup } from 'node:dns';
import https from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import { PACKAGE_LIMITS } from '@9hub/plugin-sdk/v2';
import { PluginError } from './errors.js';
import { bareHost, isPublicAddress } from './netguard.js';

export interface FetchResponse {
  status: number;
  location?: string;
  length?: number;
  body: AsyncIterable<Uint8Array>;
  close(): void;
}
export type Transport = (url: URL, signal: AbortSignal) => Promise<FetchResponse>;

const refused = (message: string) => new PluginError(400, 'url_refused', message);
const failed = (message: string) => new PluginError(502, 'download_failed', message);

export function parsePackageUrl(value: string): URL {
  let url: URL;
  try { url = new URL(value); } catch { throw refused('Not a valid address'); }
  if (url.protocol !== 'https:') throw refused('Only https links are accepted');
  if (url.username || url.password) throw refused('A link must not contain a user name or password');
  if (value.length > 2048) throw refused('Address is too long');
  const host = bareHost(url.hostname);
  if (isIP(host) && !isPublicAddress(host)) throw refused('Private network addresses are refused');
  return url;
}

// The address checked is the address connected to, so a changing DNS answer cannot slip through.
export const publicLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, '', 0);
    if (!addresses.length || !addresses.every(entry => isPublicAddress(entry.address)))
      return callback(refused(hostname + ' resolves to a private network address'), '', 0);
    if (options.all) return (callback as (e: null, a: typeof addresses) => void)(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });
};

export const httpsTransport: Transport = (url, signal) => new Promise((resolve, reject) => {
  // No shared agent: a reused connection would skip the address check.
  const request = https.request(url, {
    agent: false, lookup: publicLookup, signal,
    headers: { 'user-agent': '9hub-plugin-installer', accept: '*/*' },
  }, response => resolve({
    status: response.statusCode ?? 0,
    location: response.headers.location,
    length: Number(response.headers['content-length']) || undefined,
    body: response,
    close: () => response.destroy(),
  }));
  request.on('error', reject);
  request.end();
});

export interface DownloadOptions {
  transport?: Transport;
  maxBytes?: number;
  timeoutMs?: number;
  maxRedirects?: number;
}

export async function downloadPackage(value: string, options: DownloadOptions = {}): Promise<Buffer> {
  const {
    transport = httpsTransport, maxBytes = PACKAGE_LIMITS.compressedBytes, timeoutMs = 60_000, maxRedirects = 5,
  } = options;
  const signal = AbortSignal.timeout(timeoutMs);
  const tooLarge = () => new PluginError(400, 'too_large', 'The download is over the size limit');
  let url = parsePackageUrl(value);
  try {
    for (let hop = 0; hop <= maxRedirects; hop++) {
      const response = await transport(url, signal);
      try {
        if ([301, 302, 303, 307, 308].includes(response.status) && response.location) {
          url = parsePackageUrl(new URL(response.location, url).href);
          continue;
        }
        if (response.status !== 200) throw failed('The server answered ' + response.status);
        if ((response.length ?? 0) > maxBytes) throw tooLarge();
        const chunks: Uint8Array[] = [];
        let size = 0;
        for await (const chunk of response.body) {
          size += chunk.length;
          if (size > maxBytes) throw tooLarge();
          chunks.push(chunk);
        }
        return Buffer.concat(chunks);
      } finally { response.close(); }
    }
    throw failed('Too many redirects');
  } catch (error) {
    if (error instanceof PluginError) throw error;
    throw failed(signal.aborted ? 'The download timed out' : 'Could not download: ' + (error as Error).message);
  }
}
