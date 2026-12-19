import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { localProviderPlugins } from './local.js';
import { marineProxy } from './marine.js';
import { marineDatasets } from './marine/datasets/index.js';
import { queryError } from './marine/store.js';

const NOW = Date.parse('2026-12-18T12:00:00Z');
const MINUTE = 60_000;

const buoy = (id, lon, lat) => ({
  id,
  kind: 'buoy',
  name: id,
  lat,
  lon,
  props: {},
});

/** One whole-world dataset and one that answers for a box, with load counts. */
function fixtures() {
  const loads = { buoys: 0, pipes: [] };
  const datasets = [
    {
      id: 'buoys',
      label: 'Test buoys',
      attribution: 'Test Buoy Office',
      refreshMs: 10 * MINUTE,
      async load() {
        loads.buoys += 1;
        return [buoy('b1', 3, 55), buoy('b2', -90, 28)];
      },
    },
    {
      id: 'pipes',
      label: 'Test pipelines',
      attribution: 'Test Seabed Office',
      refreshMs: 10 * MINUTE,
      query(params) {
        const bbox = params.get('bbox');
        if (!bbox) throw queryError('bbox_required', 'Name a bounding box');
        return { key: bbox, bbox };
      },
      async load({ args }) {
        loads.pipes.push(args);
        return [buoy(`pipe:${args.bbox}`, 2, 56)];
      },
    },
  ];
  return { datasets, loads };
}

function mount(options = {}) {
  const mounted = [];
  const plugin = marineProxy({
    warn: () => {},
    persist: false,
    env: {},
    now: () => NOW,
    ...options,
  });
  const returned = plugin.configureServer({
    middlewares: {
      use: (route, handler) => mounted.push({ route, handler }),
    },
  });
  return { plugin, returned, ...mounted[0] };
}

function request(
  url,
  {
    method = 'GET',
    headers = {},
    remoteAddress = '127.0.0.1',
    encrypted = false,
  } = {},
) {
  const req = new EventEmitter();
  Object.assign(req, {
    method,
    url,
    headers: { host: 'localhost:4173', ...headers },
    socket: { remoteAddress, encrypted },
  });
  const res = new EventEmitter();
  const out = { status: null, headers: {}, body: '', ended: 0 };
  Object.assign(res, {
    destroyed: false,
    writableEnded: false,
    statusCode: 200,
    setHeader(name, value) {
      out.headers[name] = value;
    },
    writeHead(status, values = {}) {
      out.status = status;
      Object.assign(out.headers, values);
    },
    end(body) {
      out.status ??= res.statusCode;
      out.body = body || '';
      out.ended += 1;
      res.writableEnded = true;
    },
  });
  /** The client goes away, as a closed tab or an aborted fetch does. */
  const hangUp = () => {
    res.destroyed = true;
    res.emit('close');
  };
  return { req, res, out, hangUp, json: () => JSON.parse(out.body) };
}

async function call(handler, url, options) {
  const exchange = request(url, options);
  await handler(exchange.req, exchange.res);
  return exchange;
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

// ── Mounting ──────────────────────────────────────────────────────────────

test('the plugin mounts one route on the dev and preview servers', () => {
  const { datasets } = fixtures();
  const plugin = marineProxy({ datasets, persist: false, warn: () => {} });
  assert.equal(plugin.name, 'marine-proxy');

  for (const hook of ['configureServer', 'configurePreviewServer']) {
    const mounted = [];
    const returned = plugin[hook]({
      // connect's use() returns the app: a hook that passed that on would be
      // run by Vite as a second, post-middleware hook.
      middlewares: {
        use(route, handler) {
          mounted.push({ route, handler });
          return () => assert.fail('the app function must not reach Vite');
        },
      },
    });

    assert.equal(returned, undefined, hook);
    assert.equal(mounted.length, 1);
    assert.equal(mounted[0].route, '/api/marine');
    assert.equal(typeof mounted[0].handler, 'function');
  }
});

test('only the sea edition serves the sea datasets', (t) => {
  const named = process.env.GEV_EDITION;
  t.after(() => {
    if (named === undefined) delete process.env.GEV_EDITION;
    else process.env.GEV_EDITION = named;
  });
  const names = () => localProviderPlugins().map((plugin) => plugin.name);

  delete process.env.GEV_EDITION;
  const osiris = names();
  assert.equal(osiris.includes('marine-proxy'), false);

  process.env.GEV_EDITION = 'poseidon';
  const poseidon = names();
  // The same providers in the same order, and this one.
  assert.deepEqual(
    poseidon.filter((name) => name !== 'marine-proxy'),
    osiris,
  );
  assert.equal(poseidon.length, osiris.length + 1);
});

test('with no datasets of its own the plugin serves the registry', () => {
  const plugin = marineProxy({ persist: false, warn: () => {} });

  assert.deepEqual(
    plugin.describe().map((entry) => entry.id),
    marineDatasets().map((dataset) => dataset.id),
  );
});

// ── Answers ───────────────────────────────────────────────────────────────

test('the route itself lists every dataset and loads none', async () => {
  const { datasets, loads } = fixtures();
  const { handler } = mount({ datasets });

  for (const url of ['/', '', '/?verbose=1', undefined]) {
    const { out, json } = await call(handler, url);

    assert.equal(out.status, 200, String(url));
    assert.deepEqual(out.headers, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    });
    assert.deepEqual(json(), {
      datasets: [
        {
          id: 'buoys',
          label: 'Test buoys',
          attribution: 'Test Buoy Office',
          scope: 'world',
          enabled: true,
          refreshMs: 10 * MINUTE,
          fetchedAt: null,
          count: 0,
          ok: null,
          error: null,
        },
        {
          id: 'pipes',
          label: 'Test pipelines',
          attribution: 'Test Seabed Office',
          scope: 'query',
          enabled: true,
          refreshMs: 10 * MINUTE,
          fetchedAt: null,
          count: 0,
          ok: null,
          error: null,
        },
      ],
    });
  }
  assert.equal(loads.buoys, 0);
});

test("a dataset's answer is served as JSON that is never cached", async () => {
  const { datasets, loads } = fixtures();
  const { handler } = mount({ datasets });

  const { out, json } = await call(handler, '/buoys');

  assert.equal(out.status, 200);
  assert.equal(out.ended, 1);
  assert.deepEqual(out.headers, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
  });
  assert.deepEqual(json(), {
    dataset: 'buoys',
    label: 'Test buoys',
    attribution: 'Test Buoy Office',
    refreshMs: 10 * MINUTE,
    fetchedAt: NOW,
    stale: false,
    ok: true,
    error: null,
    meta: null,
    features: [buoy('b1', 3, 55), buoy('b2', -90, 28)],
  });
  assert.equal(loads.buoys, 1);
});

test('a trailing slash and a box in the query still reach the dataset', async () => {
  const { datasets, loads } = fixtures();
  const { handler } = mount({ datasets });

  const slashed = await call(handler, '/buoys/');
  assert.equal(slashed.out.status, 200);
  assert.equal(slashed.json().features.length, 2);

  const unreadable = await call(handler, '/buoys?bbox=north-sea');
  assert.equal(unreadable.out.status, 400);
  assert.deepEqual(unreadable.json(), {
    error: 'bbox_invalid',
    detail: 'bbox is west,south,east,north',
  });

  const narrowed = await call(handler, '/buoys?bbox=0,50,10,60');
  assert.deepEqual(
    narrowed.json().features.map((feature) => feature.id),
    ['b1'],
  );
  assert.equal(loads.buoys, 1);
});

test("a dataset that takes a query is handed the request's parameters", async () => {
  const { datasets, loads } = fixtures();
  const { handler } = mount({ datasets });

  const { out, json } = await call(handler, '/pipes?bbox=-4%2C55%2C4%2C61');

  assert.equal(out.status, 200);
  assert.deepEqual(loads.pipes, [{ key: '-4,55,4,61', bbox: '-4,55,4,61' }]);
  assert.equal(json().features[0].id, 'pipe:-4,55,4,61');
});

test('a request the dataset refuses answers 400 with the reason', async () => {
  const { datasets, loads } = fixtures();
  datasets.push({
    id: 'keyless',
    label: 'Test keyless',
    refreshMs: MINUTE,
    query: () => ({}),
    load: async () => [],
  });
  const { handler } = mount({ datasets });

  const refused = await call(handler, '/pipes');
  assert.equal(refused.out.status, 400);
  assert.deepEqual(refused.out.headers, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
  });
  assert.deepEqual(refused.json(), {
    error: 'bbox_required',
    detail: 'Name a bounding box',
  });
  assert.deepEqual(loads.pipes, []);

  const invalid = await call(handler, '/keyless');
  assert.equal(invalid.out.status, 400);
  assert.deepEqual(invalid.json(), {
    error: 'invalid_query',
    detail: 'invalid_query',
  });
});

test('an unknown or malformed dataset name answers 404', async () => {
  const { datasets, loads } = fixtures();
  const { handler } = mount({ datasets });

  for (const url of [
    '/nonesuch',
    '/BUOYS',
    '/Buoys',
    '/buoys/extra',
    '/buoys.json',
    '/buoys%20',
    '/-buoys',
    '/9buoys',
    '/b',
    `/${'a'.repeat(42)}`,
    '/__proto__',
    '/constructor',
  ]) {
    const { out, json } = await call(handler, url);

    assert.equal(out.status, 404, url);
    assert.deepEqual(json(), { error: 'unknown_dataset' });
  }
  assert.equal(loads.buoys, 0);
});

test('only GET is accepted', async () => {
  const { datasets, loads } = fixtures();
  const { handler } = mount({ datasets });

  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']) {
    const { out, json } = await call(handler, '/buoys', { method });

    assert.equal(out.status, 405, method);
    assert.deepEqual(out.headers, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      Allow: 'GET',
    });
    assert.deepEqual(json(), { error: 'method_not_allowed' });
  }
  assert.equal(loads.buoys, 0);
});

test('a feed that is down answers 200 with what is known, flagged when it is old data', async () => {
  let current = NOW;
  let healthy = true;
  const dataset = {
    id: 'buoys',
    label: 'Test buoys',
    refreshMs: 10 * MINUTE,
    async load() {
      if (!healthy) throw new Error('HTTP 503');
      return [buoy('b1', 3, 55)];
    },
  };
  const { handler } = mount({ datasets: [dataset], now: () => current });

  const fresh = await call(handler, '/buoys');
  assert.equal(fresh.out.status, 200);
  assert.equal('X-Data-Stale' in fresh.out.headers, false);

  healthy = false;
  current += 10 * MINUTE;
  const stale = await call(handler, '/buoys');

  assert.equal(stale.out.status, 200);
  assert.equal(stale.out.headers['X-Data-Stale'], 'true');
  assert.equal(stale.out.headers['Cache-Control'], 'no-store');
  const body = stale.json();
  assert.equal(body.stale, true);
  assert.equal(body.ok, false);
  assert.equal(body.error, 'HTTP 503');
  assert.equal(body.fetchedAt, NOW);
  assert.deepEqual(body.features, [buoy('b1', 3, 55)]);
});

test('a feed that has never answered is a 200 with the error, not stale', async () => {
  const dataset = {
    id: 'buoys',
    label: 'Test buoys',
    refreshMs: 10 * MINUTE,
    async load() {
      throw new Error('HTTP 502');
    },
  };
  const { handler } = mount({ datasets: [dataset] });

  const { out, json } = await call(handler, '/buoys');

  assert.equal(out.status, 200);
  assert.equal('X-Data-Stale' in out.headers, false);
  assert.deepEqual(
    { ok: json().ok, error: json().error, features: json().features },
    { ok: false, error: 'HTTP 502', features: [] },
  );
});

test('an unexpected failure answers 503 with a short reason', async () => {
  const datasets = [
    {
      id: 'broken',
      label: 'Broken',
      refreshMs: MINUTE,
      query() {
        throw new Error('x'.repeat(400));
      },
      load: async () => [],
    },
    {
      id: 'odd',
      label: 'Odd',
      refreshMs: MINUTE,
      query() {
        throw 'not an error object';
      },
      load: async () => [],
    },
  ];
  const { handler } = mount({ datasets });

  const broken = await call(handler, '/broken');
  assert.equal(broken.out.status, 503);
  assert.equal(broken.json().error, 'marine_unavailable');
  assert.equal(broken.json().detail, 'x'.repeat(160));

  const odd = await call(handler, '/odd');
  assert.equal(odd.out.status, 503);
  assert.deepEqual(odd.json(), {
    error: 'marine_unavailable',
    detail: 'not an error object',
  });
});

test('doubled slashes in the path are read as a path, never as a host name', async () => {
  const { datasets, loads } = fixtures();
  const { handler } = mount({ datasets });

  // connect hands `GET /api/marine//` to the route as `//`.
  for (const url of ['//', '///', '//?bbox=0,50,10,60']) {
    const { out, json } = await call(handler, url);

    assert.equal(out.status, 200, url);
    assert.deepEqual(
      json().datasets.map((entry) => entry.id),
      ['buoys', 'pipes'],
    );
  }
  assert.equal(loads.buoys, 0);

  // Resolved against an origin, `//buoys` would name a host and lose the
  // dataset; joined to one, it is still the dataset.
  for (const url of ['//buoys', '///buoys//', 'buoys']) {
    const { out, json } = await call(handler, url);

    assert.equal(out.status, 200, url);
    assert.equal(json().dataset, 'buoys', url);
    assert.equal(json().features.length, 2, url);
  }
  const narrowed = await call(handler, '//buoys?bbox=0,50,10,60');
  assert.deepEqual(
    narrowed.json().features.map((feature) => feature.id),
    ['b1'],
  );

  // A host-shaped target is only an unknown name.
  for (const url of [
    '//attacker.example/buoys',
    '//nonesuch',
    'http://attacker.example/buoys',
    '//user@buoys',
    '//buoys:4173',
  ]) {
    const { out, json } = await call(handler, url);

    assert.equal(out.status, 404, url);
    assert.deepEqual(json(), { error: 'unknown_dataset' });
  }
});

test('a target the URL parser refuses answers 404 instead of throwing', async (t) => {
  const { datasets } = fixtures();
  const { handler } = mount({ datasets });
  // No request target makes the parser refuse a path joined to an origin, so
  // the refusal is staged: the route must still answer.
  const RealURL = globalThis.URL;
  t.mock.method(globalThis, 'URL', function URL(input, base) {
    if (String(input).includes('/unreadable'))
      throw new TypeError('Invalid URL');
    return new RealURL(input, base);
  });

  const { out, json } = await call(handler, '/unreadable');

  assert.equal(out.status, 404);
  assert.equal(out.ended, 1);
  assert.deepEqual(json(), { error: 'unknown_dataset' });
  assert.equal((await call(handler, '/buoys')).out.status, 200);
});

// ── Option plumbing ───────────────────────────────────────────────────────

test('the plugin passes its fetch, clock and environment to the datasets', async () => {
  const requests = [];
  const env = { SEA_FEED: 'on' };
  const seen = {};
  const dataset = {
    id: 'ports',
    label: 'Test ports',
    refreshMs: MINUTE,
    enabled(value) {
      seen.enabledEnv = value;
      return true;
    },
    async load({ fetchUpstream, env: loadEnv, now }) {
      seen.loadEnv = loadEnv;
      seen.now = now();
      const rows = await fetchUpstream('https://feeds.example.test/ports');
      return rows.map((port) => buoy(port.id, port.lon, port.lat));
    },
  };
  const { handler } = mount({
    datasets: [dataset],
    env,
    now: () => NOW + 5,
    fetchImpl: async (url) => {
      requests.push(url);
      return new Response(
        JSON.stringify([{ id: 'port:1', lon: 103.8, lat: 1.26 }]),
      );
    },
  });

  const { json } = await call(handler, '/ports');

  assert.deepEqual(requests, ['https://feeds.example.test/ports']);
  assert.equal(json().fetchedAt, NOW + 5);
  assert.deepEqual(json().features, [buoy('port:1', 103.8, 1.26)]);
  assert.equal(seen.enabledEnv, env);
  assert.equal(seen.loadEnv, env);
  assert.equal(seen.now, NOW + 5);
});

test('the plugin keeps whole-world answers in the cache folder it is given', async (t) => {
  const cacheDir = await mkdtemp(path.join(os.tmpdir(), 'marine-proxy-'));
  t.after(() => rm(cacheDir, { recursive: true, force: true }));
  const dataset = {
    id: 'ports',
    label: 'Test ports',
    refreshMs: MINUTE,
    persist: true,
    load: async () => [buoy('port:1', 103.8, 1.26)],
  };

  const kept = mount({ datasets: [dataset], cacheDir, persist: true });
  await call(kept.handler, '/ports');
  assert.deepEqual(await readdir(cacheDir), ['ports.json']);

  await rm(path.join(cacheDir, 'ports.json'));
  const memoryOnly = mount({ datasets: [dataset], cacheDir, persist: false });
  await call(memoryOnly.handler, '/ports');
  assert.deepEqual(await readdir(cacheDir), []);
});

test('tools can read a dataset and the listing without the route', async () => {
  const { datasets, loads } = fixtures();
  const { plugin } = mount({ datasets });

  const answer = await plugin.get(
    'buoys',
    new URLSearchParams({ bbox: '-100,20,-80,30' }),
  );
  assert.deepEqual(
    answer.features.map((feature) => feature.id),
    ['b2'],
  );
  assert.equal(await plugin.get('nonesuch'), null);
  await assert.rejects(plugin.get('pipes'), { code: 'bbox_required' });

  const [listed] = plugin.describe();
  assert.equal(listed.id, 'buoys');
  assert.equal(listed.count, 2);
  assert.equal(listed.fetchedAt, NOW);
  assert.equal(loads.buoys, 1);
});

// ── Same-site gate ────────────────────────────────────────────────────────

test('requests from the app itself and from local tools are admitted', async () => {
  const { datasets } = fixtures();
  const { handler } = mount({ datasets });

  for (const options of [
    // curl, the MCP server, a test: no browser headers at all.
    {},
    { headers: { 'sec-fetch-site': 'same-origin' } },
    // A typed URL or a bookmark.
    { headers: { 'sec-fetch-site': 'none' } },
    {
      headers: {
        origin: 'http://localhost:4173',
        'sec-fetch-site': 'same-origin',
      },
    },
    // The LAN opt-in serves a non-loopback Host to browsers on the network.
    {
      headers: {
        host: '192.168.1.20:4173',
        origin: 'http://192.168.1.20:4173',
      },
    },
    {
      encrypted: true,
      headers: { origin: 'https://localhost:4173' },
    },
    // A keyless route keeps working behind the documented reverse proxy.
    {
      headers: {
        host: 'sea.example.test',
        origin: 'https://sea.example.test',
        'x-forwarded-proto': 'https',
        'x-forwarded-for': '203.0.113.7',
      },
    },
  ]) {
    const { out } = await call(handler, '/buoys', options);
    assert.equal(out.status, 200, JSON.stringify(options));
  }
});

test('cross-site browser requests are refused before anything loads', async () => {
  const { datasets, loads } = fixtures();
  const { handler } = mount({ datasets });

  for (const [headers, error, encrypted] of [
    [
      { 'sec-fetch-site': 'cross-site' },
      'Cross-site requests are not accepted',
    ],
    [{ 'sec-fetch-site': 'same-site' }, 'Cross-site requests are not accepted'],
    [
      { origin: 'https://attacker.example' },
      'Cross-origin requests are not accepted',
    ],
    [
      { origin: 'http://localhost:9999' },
      'Cross-origin requests are not accepted',
    ],
    [
      { origin: 'https://localhost:4173' },
      'Cross-origin requests are not accepted',
    ],
    [
      { origin: 'http://localhost:4173' },
      'Cross-origin requests are not accepted',
      true,
    ],
    [{ origin: 'null' }, 'Opaque origins are not accepted'],
    [{ origin: 'not a url' }, 'Unrecognized Origin refused'],
  ]) {
    for (const url of ['/buoys', '/', '/pipes?bbox=0,0,1,1']) {
      const { out, json } = await call(handler, url, { headers, encrypted });

      assert.equal(out.status, 403, JSON.stringify(headers));
      assert.deepEqual(json(), { error });
      assert.equal(out.headers['Content-Type'], 'application/json');
      assert.equal(out.headers['Cache-Control'], 'no-store');
      assert.equal(out.ended, 1);
    }
  }
  assert.equal(loads.buoys, 0);
  assert.deepEqual(loads.pipes, []);
});

// ── Rate limit ────────────────────────────────────────────────────────────

test('one client is held to 240 requests a minute', async (t) => {
  let current = NOW;
  t.mock.method(Date, 'now', () => current);
  const { datasets } = fixtures();
  const { handler } = mount({ datasets });

  for (let index = 0; index < 240; index += 1) {
    const { out } = await call(handler, '/');
    assert.equal(out.status, 200, `request ${index + 1}`);
  }

  const limited = await call(handler, '/buoys');
  assert.equal(limited.out.status, 429);
  assert.deepEqual(limited.out.headers, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'Retry-After': '10',
  });
  assert.deepEqual(limited.json(), { error: 'rate_limited' });

  // Another client has its own allowance.
  const other = await call(handler, '/', { remoteAddress: '192.168.1.30' });
  assert.equal(other.out.status, 200);

  current += MINUTE - 1;
  assert.equal((await call(handler, '/')).out.status, 429);
  current += 1;
  assert.equal((await call(handler, '/')).out.status, 200);
});

test('refused requests do not spend the allowance of the app beside them', async (t) => {
  t.mock.method(Date, 'now', () => NOW);
  const { datasets } = fixtures();
  const { handler } = mount({ datasets });

  // A hostile page in the same browser shares the app's loopback address.
  for (let index = 0; index < 300; index += 1) {
    await call(handler, '/buoys', {
      headers: { 'sec-fetch-site': 'cross-site' },
    });
    await call(handler, '/buoys', { method: 'POST' });
  }

  const { out } = await call(handler, '/buoys', {
    headers: { 'sec-fetch-site': 'same-origin' },
  });
  assert.equal(out.status, 200);
});

// ── Connection lifetime ───────────────────────────────────────────────────

test('nothing is written to a response that is already gone', async () => {
  const { datasets } = fixtures();
  const { handler } = mount({ datasets });

  for (const [url, method] of [
    ['/buoys', 'GET'],
    ['/', 'GET'],
    ['/nonesuch', 'GET'],
    ['/buoys', 'POST'],
  ]) {
    const exchange = request(url, { method });
    exchange.res.destroyed = true;
    await handler(exchange.req, exchange.res);

    assert.equal(exchange.out.status, null, `${method} ${url}`);
    assert.equal(exchange.out.ended, 0);
  }
});

/**
 * A feed whose loads stay open until the test finishes them, and fail the
 * moment their signal aborts. Pass `query` to make it answer by area.
 */
function slowFeed(overrides = {}) {
  const loads = [];
  const dataset = {
    id: 'slow',
    label: 'Slow feed',
    refreshMs: MINUTE,
    load: ({ signal }) =>
      new Promise((resolve, reject) => {
        loads.push({ signal, finish: () => resolve([buoy('b1', 3, 55)]) });
        signal.addEventListener('abort', () => reject(signal.reason), {
          once: true,
        });
      }),
    ...overrides,
  };
  return { dataset, loads };
}

const byBox = (params) => ({ key: params.get('bbox') ?? 'everywhere' });

test('the only client waiting on an area leaves: its load is given up, not remembered as a failure', async () => {
  const { dataset, loads } = slowFeed({ query: byBox });
  const { handler } = mount({ datasets: [dataset] });

  const exchange = request('/slow?bbox=0,50,10,60');
  const pending = handler(exchange.req, exchange.res);
  await settle();
  assert.equal(loads.length, 1);
  assert.ok(loads[0].signal instanceof AbortSignal);
  assert.equal(loads[0].signal.aborted, false);

  exchange.hangUp();

  assert.equal(loads[0].signal.aborted, true);
  await pending;
  assert.equal(
    exchange.out.ended,
    0,
    'nothing is written to a client that left',
  );

  // The same area loads again at once, and answers.
  const again = request('/slow?bbox=0,50,10,60');
  const answered = handler(again.req, again.res);
  await settle();
  assert.equal(loads.length, 2);
  loads[1].finish();
  await answered;

  assert.equal(again.out.status, 200);
  assert.equal(again.json().ok, true);
  assert.equal(again.json().error, null);
  assert.deepEqual(again.json().features, [buoy('b1', 3, 55)]);
});

test('one of two clients waiting on an area leaves: the other is still answered', async () => {
  const { dataset, loads } = slowFeed({ query: byBox });
  const { handler } = mount({ datasets: [dataset] });
  const leaving = request('/slow?bbox=0,50,10,60');
  const staying = request('/slow?bbox=0,50,10,60');

  const pending = [leaving, staying].map(({ req, res }) => handler(req, res));
  await settle();
  assert.equal(loads.length, 1);

  leaving.hangUp();
  assert.equal(loads[0].signal.aborted, false);
  loads[0].finish();
  await Promise.all(pending);

  assert.equal(leaving.out.ended, 0);
  assert.equal(staying.out.status, 200);
  assert.deepEqual(staying.json().features, [buoy('b1', 3, 55)]);
});

test('a client leaving does not stop a whole-world download: the next request joins it', async () => {
  const { dataset, loads } = slowFeed();
  const { handler } = mount({ datasets: [dataset] });

  const exchange = request('/slow');
  const pending = handler(exchange.req, exchange.res);
  await settle();
  assert.equal(loads.length, 1);

  exchange.hangUp();
  // The request that left is over; the download it started is not.
  await pending;
  assert.equal(exchange.out.ended, 0);
  assert.equal(loads[0].signal.aborted, false);

  const reloaded = request('/slow');
  const answered = handler(reloaded.req, reloaded.res);
  await settle();
  assert.equal(loads.length, 1, 'the reloaded page does not download again');
  assert.equal(reloaded.out.ended, 0);

  loads[0].finish();
  await answered;
  assert.equal(reloaded.out.status, 200);
  assert.equal(reloaded.json().ok, true);
  assert.deepEqual(reloaded.json().features, [buoy('b1', 3, 55)]);
});

test('a connection that closes after its answer aborts nothing', async () => {
  let seen = null;
  const dataset = {
    id: 'quick',
    label: 'Quick feed',
    refreshMs: MINUTE,
    load: async ({ signal }) => {
      seen = signal;
      return [buoy('b1', 3, 55)];
    },
  };
  const { handler } = mount({ datasets: [dataset] });

  const exchange = await call(handler, '/quick');
  assert.equal(exchange.out.status, 200);
  exchange.res.emit('close');

  assert.equal(seen.aborted, false);
});
