'use strict';
// Tests for the web image download (webImageFetch.ts), ported from MDZip
// Studio's electron/lib/web-image-fetch.test.js. No real network: a stand-in
// for https.request and dns.lookup. Built by: npm run bundle:test-web-images

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const { fetchWebImage, isBlockedAddress, webImageFetcher } = require('../dist/test/webImageFetch.cjs');

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

// `routes` maps a URL to a response ({ status, headers, body, chunks, hang })
// and `dnsTable` maps host names to addresses. The request calls the lookup it
// was given, as Node does on connect.
function fakeNetwork(routes, dnsTable = {}) {
  const seen = [];
  const lookup = (hostname, options, callback) => {
    const address = dnsTable[hostname] ?? '93.184.216.34';
    const list = (Array.isArray(address) ? address : [address]).map((a) => ({ address: a, family: a.includes(':') ? 6 : 4 }));
    callback(null, options.all ? list : list[0].address, list[0]?.family);
  };
  const request = (url, options, onResponse) => {
    const req = new EventEmitter();
    seen.push({ url: url.toString(), headers: options.headers });
    req.destroy = (error) => {
      req.destroyed = true;
      setImmediate(() => { req.emit('error', error ?? new Error('destroyed')); req.emit('close'); });
    };
    req.end = () => {
      options.lookup(url.hostname, {}, (error) => {
        if (error) { req.emit('error', error); req.emit('close'); return; }
        const route = typeof routes[url.toString()] === 'function' ? routes[url.toString()]() : routes[url.toString()];
        if (!route || route.hang) return;
        const res = new EventEmitter();
        res.statusCode = route.status ?? 200;
        res.headers = route.headers ?? {};
        res.resume = () => {};
        res.destroy = () => { res.destroyed = true; };
        onResponse(res);
        setImmediate(() => {
          for (const chunk of route.chunks ?? [route.body ?? Buffer.alloc(0)]) {
            if (res.destroyed) return;
            res.emit('data', chunk);
          }
          if (!res.destroyed) res.emit('end');
          req.emit('close');
        });
      });
    };
    return req;
  };
  return { request, lookup, seen };
}

describe('isBlockedAddress', () => {
  for (const address of [
    '127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.10', '169.254.169.254', '100.64.0.1', '0.0.0.0',
    '::1', '::', 'fe80::1', 'fd12:3456::1', '::ffff:127.0.0.1', '::ffff:c0a8:0101', 'not an ip',
  ]) {
    test(`blocks ${address}`, () => assert.equal(isBlockedAddress(address), true));
  }
  for (const address of ['93.184.216.34', '8.8.8.8', '2606:4700::1111', '::ffff:8.8.8.8']) {
    test(`allows ${address}`, () => assert.equal(isBlockedAddress(address), false));
  }
});

describe('fetchWebImage', () => {
  test('downloads an https image with no cookies or referrer', async () => {
    const net = fakeNetwork({ 'https://cdn.example/a.png': { body: PNG } });
    const result = await fetchWebImage('https://cdn.example/a.png', net);
    assert.deepEqual(result, { ok: true, bytes: new Uint8Array(PNG) });
    const keys = Object.keys(net.seen[0].headers).map((key) => key.toLowerCase());
    assert.ok(!keys.includes('cookie'));
    assert.ok(!keys.includes('referer'));
    assert.match(net.seen[0].headers['User-Agent'], /^MDZip-VSCode/);
  });

  test('refuses http, and an https page that redirects to http', async () => {
    const net = fakeNetwork({ 'https://cdn.example/r.png': { status: 302, headers: { location: 'http://cdn.example/a.png' } } });
    assert.deepEqual(await fetchWebImage('http://cdn.example/a.png', net), { ok: false, reason: 'not-https' });
    assert.deepEqual(await fetchWebImage('https://cdn.example/r.png', net), { ok: false, reason: 'not-https' });
  });

  test('follows https redirects, up to a limit', async () => {
    const net = fakeNetwork({
      'https://cdn.example/r.png': { status: 301, headers: { location: '/final.png' } },
      'https://cdn.example/final.png': { body: PNG },
      'https://loop.example/x': { status: 302, headers: { location: 'https://loop.example/x' } },
    });
    assert.equal((await fetchWebImage('https://cdn.example/r.png', net)).ok, true);
    assert.deepEqual(await fetchWebImage('https://loop.example/x', { ...net, maxRedirects: 3 }), { ok: false, reason: 'refused' });
  });

  test('refuses local addresses: literal, by name, and after a redirect', async () => {
    const net = fakeNetwork(
      {
        'https://evil.example/a.png': { body: PNG },
        'https://cdn.example/r.png': { status: 302, headers: { location: 'https://evil.example/a.png' } },
      },
      { 'evil.example': ['93.184.216.34', '192.168.0.5'] },
    );
    const local = { ok: false, reason: 'local-address' };
    assert.deepEqual(await fetchWebImage('https://127.0.0.1/a.png', net), local);
    assert.deepEqual(await fetchWebImage('https://[::1]/a.png', net), local);
    assert.deepEqual(await fetchWebImage('https://localhost/a.png', net), local);
    assert.deepEqual(await fetchWebImage('https://evil.example/a.png', net), local);
    assert.deepEqual(await fetchWebImage('https://cdn.example/r.png', net), local);
  });

  test('reports HTTP errors in plain categories', async () => {
    const net = fakeNetwork({
      'https://e.example/404': { status: 404 },
      'https://e.example/403': { status: 403 },
      'https://e.example/500': { status: 503 },
    });
    assert.deepEqual(await fetchWebImage('https://e.example/404', net), { ok: false, reason: 'not-found', status: 404 });
    assert.deepEqual(await fetchWebImage('https://e.example/403', net), { ok: false, reason: 'refused', status: 403 });
    assert.deepEqual(await fetchWebImage('https://e.example/500', net), { ok: false, reason: 'server-error', status: 503 });
  });

  test('retries once after a 429, then reports it', async () => {
    let calls = 0;
    const net = fakeNetwork({
      'https://busy.example/a.png': () => (++calls === 1 ? { status: 429, headers: { 'retry-after': '0' } } : { body: PNG }),
      'https://busy.example/b.png': { status: 429 },
    });
    assert.equal((await fetchWebImage('https://busy.example/a.png', net)).ok, true);
    assert.equal(calls, 2);
    assert.deepEqual(
      await fetchWebImage('https://busy.example/b.png', { ...net, defaultRetryWaitMs: 1 }),
      { ok: false, reason: 'refused', status: 429 }
    );
  });

  test('stops reading at the size limit, by header or by bytes', async () => {
    const net = fakeNetwork({
      'https://e.example/declared': { headers: { 'content-length': '999999' }, body: PNG },
      'https://e.example/streamed': { chunks: [Buffer.alloc(8), Buffer.alloc(8), Buffer.alloc(8)] },
    });
    assert.deepEqual(await fetchWebImage('https://e.example/declared', { ...net, maxBytes: 100 }), { ok: false, reason: 'too-large' });
    assert.deepEqual(await fetchWebImage('https://e.example/streamed', { ...net, maxBytes: 20 }), { ok: false, reason: 'too-large' });
  });

  test('times out, and can be canceled', async () => {
    const net = fakeNetwork({ 'https://slow.example/a.png': { hang: true } });
    assert.deepEqual(await fetchWebImage('https://slow.example/a.png', { ...net, timeoutMs: 20 }), { ok: false, reason: 'timeout' });
    const controller = new AbortController();
    const pending = fetchWebImage('https://slow.example/a.png', { ...net, signal: controller.signal });
    controller.abort();
    assert.deepEqual(await pending, { ok: false, reason: 'canceled' });
  });

  test('refuses URLs with credentials and unparseable URLs', async () => {
    const net = fakeNetwork({});
    assert.deepEqual(await fetchWebImage('https://user:pw@e.example/a.png', net), { ok: false, reason: 'refused' });
    assert.deepEqual(await fetchWebImage('nonsense', net), { ok: false, reason: 'network' });
  });

  test('webImageFetcher passes the signal through', async () => {
    const net = fakeNetwork({ 'https://slow.example/a.png': { hang: true } });
    const fetcher = webImageFetcher({ request: net.request, lookup: net.lookup });
    const controller = new AbortController();
    const pending = fetcher('https://slow.example/a.png', { signal: controller.signal });
    controller.abort();
    assert.deepEqual(await pending, { ok: false, reason: 'canceled' });
  });
});
