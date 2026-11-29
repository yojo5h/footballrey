// Run with: node --test test/worker.test.mjs
// Exercises the proxy Worker with a fake API and an in-memory cache. No network, no real key.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/worker.js';

const SECRET = 'test-secret-not-real';

function makeCache() {
  const store = new Map();
  return {
    async match(req) { const v = store.get(req.url); return v ? v.clone() : undefined; },
    async put(req, res) { store.set(req.url, res.clone()); },
    store
  };
}

function setup(upstream) {
  const cache = makeCache();
  const calls = [];
  globalThis.caches = { default: cache };
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), headers: init && init.headers });
    return upstream(String(url));
  };
  const ctx = { waitUntil(p) { ctx.pending.push(p); }, pending: [] };
  const env = { API_FOOTBALL_KEY: SECRET, ASSETS: { fetch: async () => new Response('asset') } };
  const call = async (path, headers) => {
    const res = await worker.fetch(new Request('https://footballrey.com' + path, { headers: headers || { 'Sec-Fetch-Site': 'same-origin' } }), env, ctx);
    await Promise.all(ctx.pending);
    return res;
  };
  return { call, calls, cache, env };
}

const ok = (body) => new Response(JSON.stringify(body), { status: 200 });
const GOOD = { errors: [], response: [{ x: 1 }] };

test('adds the key server-side and returns upstream data', async () => {
  const t = setup(() => ok(GOOD));
  const res = await t.call('/api/standings?league=39&season=2026');
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), GOOD);
  assert.equal(t.calls.length, 1);
  assert.equal(t.calls[0].url, 'https://v3.football.api-sports.io/standings?league=39&season=2026');
  assert.equal(t.calls[0].headers['x-apisports-key'], SECRET);
});

test('never leaks the key to the client', async () => {
  const t = setup(() => ok(GOOD));
  const res = await t.call('/api/fixtures?id=12345');
  const everything = JSON.stringify([...res.headers]) + (await res.text());
  assert.ok(!everything.includes(SECRET));
});

test('fixtures by match id and by league build the right upstream URLs', async () => {
  const t = setup(() => ok(GOOD));
  await t.call('/api/fixtures?id=1557477');
  await t.call('/api/fixtures?league=140&season=2026');
  assert.equal(t.calls[0].url, 'https://v3.football.api-sports.io/fixtures?id=1557477');
  assert.equal(t.calls[1].url, 'https://v3.football.api-sports.io/fixtures?league=140&season=2026');
});

test('rejects bad or extra parameters and unknown paths', async () => {
  const t = setup(() => ok(GOOD));
  for (const p of [
    '/api/fixtures?id=abc',
    '/api/fixtures?id=1%26live%3Dall',
    '/api/fixtures?league=39',
    '/api/fixtures?league=39&season=26',
    '/api/standings?league=39',
    '/api/players?id=1',
    '/api/'
  ]) {
    const res = await t.call(p);
    assert.equal(res.status, 404, p);
  }
  assert.equal(t.calls.length, 0);
});

test('extra query params are dropped, not forwarded', async () => {
  const t = setup(() => ok(GOOD));
  await t.call('/api/standings?league=39&season=2026&team=33&live=all');
  assert.equal(t.calls[0].url, 'https://v3.football.api-sports.io/standings?league=39&season=2026');
});

test('refuses cross-site and header-less requests, allows same-origin and direct visits', async () => {
  const t = setup(() => ok(GOOD));
  assert.equal((await t.call('/api/standings?league=39&season=2026', { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await t.call('/api/standings?league=39&season=2026', {})).status, 403);
  assert.equal((await t.call('/api/standings?league=39&season=2026', { Referer: 'https://evil.example/' })).status, 403);
  assert.equal((await t.call('/api/standings?league=39&season=2026', { Referer: 'https://www.footballrey.com/la-liga' })).status, 200);
  assert.equal((await t.call('/api/standings?league=39&season=2026', { 'Sec-Fetch-Site': 'same-site' })).status, 200);
  assert.equal((await t.call('/api/standings?league=39&season=2026', { 'Sec-Fetch-Site': 'none' })).status, 200);
});

test('only GET and HEAD are allowed', async () => {
  const t = setup(() => ok(GOOD));
  const res = await worker.fetch(new Request('https://footballrey.com/api/standings?league=39&season=2026', { method: 'POST', headers: { 'Sec-Fetch-Site': 'same-origin' } }), t.env, { waitUntil() {} });
  assert.equal(res.status, 405);
});

test('second identical request is served from cache without calling the API', async () => {
  const t = setup(() => ok(GOOD));
  const a = await t.call('/api/standings?league=39&season=2026');
  const b = await t.call('/api/standings?league=39&season=2026');
  assert.equal(a.headers.get('X-Cache'), 'MISS');
  assert.equal(b.headers.get('X-Cache'), 'HIT');
  assert.equal(t.calls.length, 1);
});

test('API errors (e.g. rate limit) are not cached and fall back to the last good copy', async () => {
  let mode = 'good';
  const t = setup(() => mode === 'good' ? ok(GOOD) : ok({ errors: { rateLimit: 'Too many requests' }, response: [] }));
  await t.call('/api/fixtures?league=39&season=2026');
  t.cache.store.delete('https://footballrey.com/__cache/fresh/fixtures?league=39&season=2026'); // fresh copy expires
  mode = 'bad';
  const res = await t.call('/api/fixtures?league=39&season=2026');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('X-Cache'), 'STALE');
  assert.deepEqual(await res.json(), GOOD);
});

test('API error with nothing cached returns a clean 502 the site can show', async () => {
  const t = setup(() => ok({ errors: { rateLimit: 'Too many requests' }, response: [] }));
  const res = await t.call('/api/standings?league=2&season=2026');
  assert.equal(res.status, 502);
  const body = await res.json();
  assert.ok(body.errors && body.response.length === 0);
  assert.equal(t.cache.store.size, 0);
});

test('upstream network failure is handled', async () => {
  const t = setup(() => { throw new Error('network down'); });
  const res = await t.call('/api/standings?league=2&season=2026');
  assert.equal(res.status, 502);
});

test('missing secret gives a clear 503 and no upstream call', async () => {
  const t = setup(() => ok(GOOD));
  delete t.env.API_FOOTBALL_KEY;
  const res = await t.call('/api/standings?league=39&season=2026');
  assert.equal(res.status, 503);
  assert.equal(t.calls.length, 0);
});

test('non-API paths fall through to static assets', async () => {
  const t = setup(() => ok(GOOD));
  const res = await t.call('/index.html');
  assert.equal(await res.text(), 'asset');
});
