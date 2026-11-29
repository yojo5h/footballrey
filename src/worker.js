/* footballrey API proxy.
 *
 * The browser calls /api/fixtures and /api/standings on footballrey.com. This Worker adds the
 * API-Football key (the API_FOOTBALL_KEY secret, set in the Cloudflare dashboard) on the server
 * side, so the key is never sent to the browser or stored in the repo.
 *
 * - Only the two read-only calls the site needs are allowed; everything else is a 404.
 * - Query parameters are validated (numbers only) and rebuilt, never passed through as-is.
 * - Responses are cached at Cloudflare's edge, which also saves API quota. If the API errors or
 *   hits its rate limit, the last good copy (up to a day old) is served instead.
 * - Requests from other websites (cross-site) are refused.
 */

const UPSTREAM = 'https://v3.football.api-sports.io';

const FRESH_TTL = { standings: 600, fixturesLeague: 600, fixturesMatch: 60 }; // seconds
const STALE_TTL = 24 * 60 * 60; // last-good copy kept for a day

const ALLOWED_HOSTS = ['footballrey.com', 'www.footballrey.com'];

const NUM = /^\d{1,7}$/;
const SEASON = /^\d{4}$/;

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'X-Content-Type-Options': 'nosniff'
};

function json(body, status, extra) {
  return new Response(JSON.stringify(body), {
    status: status,
    headers: Object.assign({}, JSON_HEADERS, { 'Cache-Control': 'no-store' }, extra || {})
  });
}

function fail(status, message) {
  // Same shape the site already understands for API errors.
  return json({ errors: { proxy: message }, response: [] }, status);
}

/* Only browsers on this site (or direct navigation) may use the proxy. */
function originAllowed(request, url) {
  const site = request.headers.get('Sec-Fetch-Site');
  if (site) return site === 'same-origin' || site === 'same-site' || site === 'none';
  const ref = request.headers.get('Origin') || request.headers.get('Referer');
  if (!ref) return false;
  try {
    const host = new URL(ref).hostname;
    return ALLOWED_HOSTS.indexOf(host) !== -1 || host === url.hostname;
  } catch (e) {
    return false;
  }
}

/* Turn the incoming request into a validated upstream path + query, or null. */
function route(url) {
  const p = url.searchParams;
  if (url.pathname === '/api/standings') {
    const league = p.get('league');
    const season = p.get('season');
    if (!NUM.test(league || '') || !SEASON.test(season || '')) return null;
    return { path: '/standings', query: 'league=' + league + '&season=' + season, ttl: FRESH_TTL.standings };
  }
  if (url.pathname === '/api/fixtures') {
    const id = p.get('id');
    if (id !== null) {
      if (!NUM.test(id)) return null;
      return { path: '/fixtures', query: 'id=' + id, ttl: FRESH_TTL.fixturesMatch };
    }
    const league = p.get('league');
    const season = p.get('season');
    if (!NUM.test(league || '') || !SEASON.test(season || '')) return null;
    return { path: '/fixtures', query: 'league=' + league + '&season=' + season, ttl: FRESH_TTL.fixturesLeague };
  }
  return null;
}

function hasApiErrors(data) {
  const errs = data && data.errors;
  return Array.isArray(errs) ? errs.length > 0 : !!errs && Object.keys(errs).length > 0;
}

function cacheKey(origin, kind, r) {
  return new Request(origin + '/__cache/' + kind + r.path + '?' + r.query);
}

function reply(text, ttl, extra) {
  return new Response(text, {
    status: 200,
    headers: Object.assign({}, JSON_HEADERS, { 'Cache-Control': 'public, max-age=' + ttl }, extra || {})
  });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // Anything that is not an API call is a normal static file.
    if (!url.pathname.startsWith('/api/')) {
      return env.ASSETS ? env.ASSETS.fetch(request) : new Response('Not found', { status: 404 });
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return fail(405, 'Method not allowed');
    }
    if (!originAllowed(request, url)) return fail(403, 'Forbidden');

    const r = route(url);
    if (!r) return fail(404, 'Not found');

    const cache = caches.default;
    const freshKey = cacheKey(url.origin, 'fresh', r);
    const staleKey = cacheKey(url.origin, 'stale', r);

    const hit = await cache.match(freshKey);
    if (hit) return reply(await hit.text(), r.ttl, { 'X-Cache': 'HIT' });

    if (!env.API_FOOTBALL_KEY) return fail(503, 'API key is not configured');

    let text = null;
    try {
      const upstream = await fetch(UPSTREAM + r.path + '?' + r.query, {
        headers: { 'x-apisports-key': env.API_FOOTBALL_KEY, Accept: 'application/json' }
      });
      if (upstream.ok) {
        const body = await upstream.text();
        const data = JSON.parse(body);
        if (!hasApiErrors(data) && data.response) text = body;
      }
    } catch (e) {
      text = null;
    }

    if (text !== null) {
      ctx.waitUntil(Promise.all([
        cache.put(freshKey, reply(text, r.ttl)),
        cache.put(staleKey, reply(text, STALE_TTL))
      ]));
      return reply(text, r.ttl, { 'X-Cache': 'MISS' });
    }

    // API unavailable or rate limited: fall back to the last good copy if there is one.
    const stale = await cache.match(staleKey);
    if (stale) return reply(await stale.text(), 30, { 'X-Cache': 'STALE' });

    return fail(502, 'Football data is temporarily unavailable');
  }
};
