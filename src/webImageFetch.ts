import * as dns from 'dns';
import * as https from 'https';
import * as net from 'net';
import type { MdzipWebImageFailureReason, MdzipWebImageFetchResult, MdzipWebImageFetcher } from '@mdzip/editor';

// Downloads one image from the web for MDZip: Download Web Images... (the
// extension's side of MDZip Studio 1.10.0's feature, studio#45), only after the
// user says yes. Same rules as Studio's electron/lib/web-image-fetch.js:
// - https: only, checked again after each redirect;
// - no address on this computer or the local network, checked when the
//   connection is made (so a public name that resolves to one is refused too);
// - no cookies, credentials or referrer: plain Node https;
// - a time limit and a size limit, and it can be canceled.
// Node's https rather than fetch(): fetch has no hook to check the address it
// connects to. Free of vscode so it's unit-testable.

export const WEB_IMAGE_FETCH_DEFAULTS = Object.freeze({
  timeoutMs: 20_000,
  maxBytes: 20 * 1024 * 1024,
  maxRedirects: 5,
  // A 429 (too many requests) is retried once, after Retry-After seconds
  // (at most this long) or a short pause.
  maxRetryWaitMs: 5_000,
  defaultRetryWaitMs: 1_500,
});

type LookupCallback = (error: NodeJS.ErrnoException | null, address?: unknown, family?: number) => void;
type LookupFunction = (hostname: string, options: dns.LookupOptions, callback: LookupCallback) => void;
type RequestFunction = typeof https.request;

export interface FetchWebImageOptions {
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  /** For tests. */
  request?: RequestFunction;
  /** For tests. */
  lookup?: LookupFunction;
  signal?: AbortSignal;
  userAgent?: string;
  maxRetryWaitMs?: number;
  defaultRetryWaitMs?: number;
}

class FetchFailure extends Error {
  public retryAfter?: string | string[];
  constructor(public readonly reason: MdzipWebImageFailureReason, public readonly status?: number) {
    super(reason);
  }
}

function retryWaitMs(retryAfter: unknown, maxRetryWaitMs: number, defaultRetryWaitMs: number): number {
  const text = Array.isArray(retryAfter) ? retryAfter[0] : retryAfter;
  if (typeof text === 'string' && text.trim() !== '') {
    const seconds = Number(text);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, maxRetryWaitMs);
    const date = Date.parse(text);
    if (Number.isFinite(date)) return Math.min(Math.max(0, date - Date.now()), maxRetryWaitMs);
  }
  return defaultRetryWaitMs;
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new FetchFailure('canceled'));
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => { clearTimeout(timer); reject(new FetchFailure('canceled')); }, { once: true });
  });
}

const blocked = new net.BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) blocked.addSubnet(address, prefix, 'ipv4');
for (const [address, prefix] of [
  ['::', 128], ['::1', 128], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64],
  ['2001:db8::', 32], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
] as const) blocked.addSubnet(address, prefix, 'ipv6');

/** Whether an IP address is on this computer, the local network, or otherwise not a public address. */
export function isBlockedAddress(address: string): boolean {
  const family = net.isIP(address);
  if (family === 4) return blocked.check(address, 'ipv4');
  if (family !== 6) return true;
  const lower = address.toLowerCase();
  // IPv4-mapped (::ffff:a.b.c.d) and IPv4-compatible forms: judge the IPv4 part.
  const mapped = /^(?:::ffff:|::)(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (mapped) return isBlockedAddress(mapped[1]);
  const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
  if (mappedHex) {
    const high = parseInt(mappedHex[1], 16);
    const low = parseInt(mappedHex[2], 16);
    return isBlockedAddress(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
  }
  return blocked.check(address, 'ipv6');
}

// A dns.lookup replacement for https.request: resolves, then refuses the
// connection if any address is a local one. Checking here, at connect time,
// means the address checked is the one connected to.
function guardedLookup(lookup: LookupFunction): LookupFunction {
  return (hostname, options, callback) => {
    lookup(hostname, { ...options, all: true }, (error, addresses) => {
      if (error) return callback(error);
      const list = Array.isArray(addresses)
        ? (addresses as dns.LookupAddress[])
        : [{ address: String(addresses), family: (options?.family as number) || 4 }];
      if (!list.length) return callback(new FetchFailure('network') as unknown as NodeJS.ErrnoException);
      if (list.some((entry) => isBlockedAddress(entry.address))) {
        return callback(new FetchFailure('local-address') as unknown as NodeJS.ErrnoException);
      }
      if (options?.all) return callback(null, list);
      return callback(null, list[0].address, list[0].family);
    });
  };
}

function statusReason(status: number): MdzipWebImageFailureReason {
  if (status === 404 || status === 410) return 'not-found';
  if (status >= 500) return 'server-error';
  return 'refused';
}

function checkUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new FetchFailure('network');
  }
  if (url.protocol !== 'https:') throw new FetchFailure('not-https');
  if (url.username || url.password) throw new FetchFailure('refused');
  // A literal address is checked here too (lookup isn't called for one).
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) && isBlockedAddress(host)) throw new FetchFailure('local-address');
  if (/^localhost$|\.localhost$|\.local$/i.test(host)) throw new FetchFailure('local-address');
  return url;
}

interface RequestContext {
  request: RequestFunction;
  lookup: LookupFunction;
  maxBytes: number;
  signal: AbortSignal;
  userAgent: string;
}

function requestOnce(url: URL, context: RequestContext): Promise<{ redirect: URL } | { bytes: Uint8Array }> {
  const { request, lookup, maxBytes, signal, userAgent } = context;
  return new Promise((resolve, reject) => {
    const req = request(url, {
      method: 'GET',
      lookup: guardedLookup(lookup) as unknown as https.RequestOptions['lookup'],
      headers: {
        'User-Agent': userAgent,
        Accept: 'image/avif,image/webp,image/png,image/svg+xml,image/*;q=0.8',
        'Accept-Encoding': 'identity',
      },
      agent: false,
    }, (res) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        try {
          resolve({ redirect: new URL(res.headers.location, url) });
        } catch {
          reject(new FetchFailure('network'));
        }
        return;
      }
      if (status < 200 || status >= 300) {
        res.resume();
        const failure = new FetchFailure(statusReason(status), status);
        failure.retryAfter = res.headers['retry-after'];
        reject(failure);
        return;
      }
      const length = Number(res.headers['content-length']);
      if (Number.isFinite(length) && length > maxBytes) {
        res.destroy();
        reject(new FetchFailure('too-large'));
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxBytes) {
          res.destroy();
          reject(new FetchFailure('too-large'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => resolve({ bytes: new Uint8Array(Buffer.concat(chunks)) }));
      res.on('error', () => reject(new FetchFailure('network')));
    });
    const onAbort = () => req.destroy(new FetchFailure('canceled'));
    signal.addEventListener('abort', onAbort, { once: true });
    req.on('error', (error: unknown) => reject(error instanceof FetchFailure ? error : new FetchFailure('network')));
    req.on('close', () => signal.removeEventListener('abort', onAbort));
    req.end();
  });
}

/**
 * Fetches one image. Resolves `{ ok: true, bytes }` or `{ ok: false, reason, status? }`
 * (reasons as in @mdzip/editor's MdzipWebImageFailureReason); never throws.
 */
export async function fetchWebImage(rawUrl: string, options: FetchWebImageOptions = {}): Promise<MdzipWebImageFetchResult> {
  const {
    timeoutMs = WEB_IMAGE_FETCH_DEFAULTS.timeoutMs,
    maxBytes = WEB_IMAGE_FETCH_DEFAULTS.maxBytes,
    maxRedirects = WEB_IMAGE_FETCH_DEFAULTS.maxRedirects,
    request = https.request,
    lookup = dns.lookup as unknown as LookupFunction,
    signal,
    userAgent = 'MDZip-VSCode',
    maxRetryWaitMs = WEB_IMAGE_FETCH_DEFAULTS.maxRetryWaitMs,
    defaultRetryWaitMs = WEB_IMAGE_FETCH_DEFAULTS.defaultRetryWaitMs,
  } = options;
  const controller = new AbortController();
  const onOuterAbort = () => controller.abort();
  if (signal?.aborted) return { ok: false, reason: 'canceled' };
  signal?.addEventListener('abort', onOuterAbort, { once: true });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  try {
    let url = checkUrl(rawUrl);
    let retried = false;
    for (let hop = 0; ; hop++) {
      let result: { redirect: URL } | { bytes: Uint8Array };
      try {
        result = await requestOnce(url, { request, lookup, maxBytes, signal: controller.signal, userAgent });
      } catch (error) {
        if (!(error instanceof FetchFailure) || error.status !== 429 || retried) throw error;
        retried = true;
        await wait(retryWaitMs(error.retryAfter, maxRetryWaitMs, defaultRetryWaitMs), controller.signal);
        hop -= 1;
        continue;
      }
      if ('bytes' in result) return { ok: true, bytes: result.bytes };
      if (hop >= maxRedirects) throw new FetchFailure('refused');
      url = checkUrl(result.redirect.toString());
    }
  } catch (error) {
    if (timedOut) return { ok: false, reason: 'timeout' };
    if (error instanceof FetchFailure) {
      return { ok: false, reason: error.reason, ...(error.status ? { status: error.status } : {}) };
    }
    return { ok: false, reason: 'network' };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onOuterAbort);
  }
}

/** The download function @mdzip/editor's downloadWebImagesIntoArchive calls. */
export function webImageFetcher(options: Omit<FetchWebImageOptions, 'signal'> = {}): MdzipWebImageFetcher {
  return (url, { signal } = {}) => fetchWebImage(url, { ...options, signal });
}
