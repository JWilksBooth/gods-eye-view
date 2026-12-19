import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createMarineSource,
  normalizeMarineFeature,
  normalizeMarineSnapshot,
} from './source.js';

const FETCHED_AT = Date.parse('2026-11-02T12:00:00Z');

const RAW_BUOY = Object.freeze({
  id: 'ndbc:46026',
  kind: 'buoy',
  name: 'San Francisco Bar',
  lat: 37.754,
  lon: -122.839,
  time: FETCHED_AT - 600_000,
  url: 'https://www.ndbc.noaa.gov/station_page.php?station=46026',
  props: { waveHeight: 2.1, owner: 'NDBC' },
});

const payload = (overrides = {}) => ({
  dataset: 'ndbc-buoys',
  label: 'NDBC buoys',
  attribution: 'NOAA National Data Buoy Center',
  fetchedAt: FETCHED_AT,
  features: [RAW_BUOY],
  ...overrides,
});

const json = (body, init = {}) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
    ...init,
  });

/** A fetch that records what it was asked and answers from a queue. */
function fakeFetch(...answers) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    const answer = answers.length > 1 ? answers.shift() : answers[0];
    return typeof answer === 'function' ? answer(url, options) : answer.clone();
  };
  return { calls, fetchImpl };
}

test('a feature keeps what the layers read and nothing else', () => {
  const feature = normalizeMarineFeature({
    ...RAW_BUOY,
    secret: 'ignored',
    geometry: undefined,
  });
  assert.deepEqual(feature, {
    id: 'ndbc:46026',
    kind: 'buoy',
    name: 'San Francisco Bar',
    lat: 37.754,
    lon: -122.839,
    geometry: null,
    time: FETCHED_AT - 600_000,
    url: 'https://www.ndbc.noaa.gov/station_page.php?station=46026',
    props: { waveHeight: 2.1, owner: 'NDBC' },
  });
  assert.notEqual(feature, RAW_BUOY, 'a new record, not the payload’s own');
});

test('a bare feature gets a kind, and null for everything it lacks', () => {
  assert.deepEqual(normalizeMarineFeature({ id: 'a', lat: 0, lon: 0 }), {
    id: 'a',
    kind: 'other',
    name: null,
    lat: 0,
    lon: 0,
    geometry: null,
    time: null,
    url: null,
    props: {},
  });
  const odd = normalizeMarineFeature({
    id: 'b',
    kind: 7,
    name: '',
    lat: '50.77',
    lon: '-1.3',
    time: '2026-11-02T12:00:00Z',
    url: 'ftp://example.test/file',
    props: 'none',
    geometry: 'none',
  });
  assert.deepEqual(odd, {
    id: 'b',
    kind: 'other',
    name: null,
    lat: 50.77,
    lon: -1.3,
    geometry: null,
    time: null,
    url: null,
    props: {},
  });
});

test('a feature without an id or a place on the globe is dropped', () => {
  const at = { lat: 1.25, lon: 103.8 };
  for (const raw of [
    null,
    undefined,
    'feature',
    42,
    { ...at },
    { id: '', ...at },
    { id: 7, ...at },
    { id: 'a' },
    { id: 'a', lat: 1.25 },
    { id: 'a', lon: 103.8 },
    { id: 'a', lat: 'north', lon: 103.8 },
    { id: 'a', lat: Number.NaN, lon: 103.8 },
    { id: 'a', lat: 1.25, lon: Number.POSITIVE_INFINITY },
    { id: 'a', lat: 90.01, lon: 0 },
    { id: 'a', lat: -90.01, lon: 0 },
    { id: 'a', lat: 0, lon: 180.01 },
    { id: 'a', lat: 0, lon: -180.01 },
  ])
    assert.equal(normalizeMarineFeature(raw), null, JSON.stringify(raw));
  // The poles and the antimeridian are places.
  for (const [lat, lon] of [
    [90, 0],
    [-90, 0],
    [0, 180],
    [0, -180],
  ])
    assert.ok(
      normalizeMarineFeature({ id: 'edge', lat, lon }),
      `${lat},${lon}`,
    );
});

test('a position that is null, empty or not a number is no position', () => {
  for (const [lat, lon] of [
    [null, null],
    [null, 103.8],
    [1.25, null],
    ['', ''],
    [true, false],
    [[], []],
  ])
    assert.equal(
      normalizeMarineFeature({ id: 'a', lat, lon }),
      null,
      JSON.stringify([lat, lon]),
    );
});

test('only an https link is kept: the card opens it in a new tab', () => {
  const url = (value) =>
    normalizeMarineFeature({ id: 'a', lat: 0, lon: 0, url: value }).url;
  assert.equal(url('https://example.test/a?b=1'), 'https://example.test/a?b=1');
  assert.equal(url('HTTPS://example.test/'), 'HTTPS://example.test/');
  for (const value of [
    'http://example.test/',
    'javascript:alert(1)',
    'data:text/html,hi',
    '//example.test/',
    '/relative',
    ' https://example.test/',
    '',
    null,
    undefined,
    42,
    { href: 'https://example.test/' },
  ])
    assert.equal(url(value), null, String(value));
});

test('a shape is lines with paths or areas with rings, nothing else', () => {
  const geometry = (value) =>
    normalizeMarineFeature({ id: 'a', lat: 0, lon: 0, geometry: value })
      .geometry;
  const path = [
    [1.5, 51.2],
    [2.5, 51.9],
  ];
  assert.deepEqual(geometry({ type: 'lines', paths: [path], extra: 1 }), {
    type: 'lines',
    paths: [path],
  });
  assert.deepEqual(geometry({ type: 'areas', rings: [path] }), {
    type: 'areas',
    rings: [path],
  });
  for (const value of [
    { type: 'lines' },
    { type: 'lines', rings: [path] },
    { type: 'areas', paths: [path] },
    { type: 'areas', rings: 'ring' },
    { type: 'Point', coordinates: [1.5, 51.2] },
    { paths: [path] },
    [],
    'lines',
    null,
  ])
    assert.equal(geometry(value), null, JSON.stringify(value));
});

test('only a real time is a time', () => {
  const time = (value) =>
    normalizeMarineFeature({ id: 'a', lat: 0, lon: 0, time: value }).time;
  assert.equal(time(FETCHED_AT), FETCHED_AT);
  assert.equal(time(0), 0);
  for (const value of [
    Number.NaN,
    Number.POSITIVE_INFINITY,
    '1762084800000',
    null,
    undefined,
  ])
    assert.equal(time(value), null, String(value));
});

test('a snapshot is validated and its gaps filled in', () => {
  assert.deepEqual(
    normalizeMarineSnapshot({ dataset: 'ndbc-buoys', features: [] }),
    {
      dataset: 'ndbc-buoys',
      label: 'ndbc-buoys',
      attribution: null,
      features: [],
      fetchedAt: null,
      stale: false,
      partial: false,
      refreshing: false,
      ok: true,
      error: null,
      meta: null,
    },
  );
  const full = normalizeMarineSnapshot(
    payload({
      stale: true,
      partial: true,
      refreshing: true,
      ok: false,
      error: 'upstream_timeout',
      meta: { truncated: true, total: 9000 },
    }),
  );
  assert.equal(full.label, 'NDBC buoys');
  assert.equal(full.attribution, 'NOAA National Data Buoy Center');
  assert.equal(full.fetchedAt, FETCHED_AT);
  assert.equal(full.stale, true);
  assert.equal(full.partial, true);
  assert.equal(full.refreshing, true);
  assert.equal(full.ok, false);
  assert.equal(full.error, 'upstream_timeout');
  assert.deepEqual(full.meta, { truncated: true, total: 9000 });
  assert.equal(full.features.length, 1);
  assert.equal(full.features[0].id, 'ndbc:46026');
});

test('a snapshot’s flags are exact: only true is stale, only false is not ok', () => {
  const flags = (overrides) => {
    const { dataset, label, features, ...rest } = normalizeMarineSnapshot(
      payload(overrides),
    );
    return rest;
  };
  assert.deepEqual(
    flags({
      stale: 'true',
      partial: 1,
      refreshing: 'yes',
      ok: 0,
      error: { code: 1 },
      fetchedAt: '2026-11-02',
      attribution: 7,
      meta: 'none',
    }),
    {
      stale: false,
      partial: false,
      refreshing: false,
      ok: true,
      error: null,
      fetchedAt: null,
      attribution: null,
      meta: null,
    },
  );
});

test('a snapshot keeps the features it can place and drops the rest', () => {
  const snapshot = normalizeMarineSnapshot(
    payload({
      features: [
        RAW_BUOY,
        null,
        { id: 'no-position' },
        { id: 'solent', lat: 50.77, lon: -1.3 },
        { lat: 1, lon: 2 },
      ],
    }),
  );
  assert.deepEqual(
    snapshot.features.map((feature) => feature.id),
    ['ndbc:46026', 'solent'],
  );
});

test('what is not a snapshot is null', () => {
  for (const value of [
    null,
    undefined,
    'snapshot',
    [],
    {},
    { dataset: 'ndbc-buoys' },
    { features: [] },
    { dataset: 7, features: [] },
    { dataset: 'ndbc-buoys', features: {} },
    { dataset: 'ndbc-buoys', features: 'none' },
  ])
    assert.equal(normalizeMarineSnapshot(value), null, JSON.stringify(value));
});

test('a dataset is read from the same-origin proxy, never from a cache', async () => {
  const { calls, fetchImpl } = fakeFetch(json(payload()));
  const source = createMarineSource({ fetchImpl });
  const signal = new AbortController().signal;
  const snapshot = await source.getDataset('ndbc-buoys', { signal });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/marine/ndbc-buoys');
  assert.deepEqual(calls[0].options, { cache: 'no-store', signal });
  assert.equal(snapshot.dataset, 'ndbc-buoys');
  assert.equal(snapshot.label, 'NDBC buoys');
  assert.equal(snapshot.ok, true);
  assert.deepEqual(
    snapshot.features.map((feature) => feature.id),
    ['ndbc:46026'],
  );
  // No options at all is a whole-world request.
  await source.getDataset('ndbc-buoys');
  assert.equal(calls[1].url, '/api/marine/ndbc-buoys');
  assert.deepEqual(calls[1].options, { cache: 'no-store', signal: undefined });
  assert.equal(
    calls.length,
    2,
    'every call asks again: the proxy does the caching',
  );
});

test('a dataset’s own query is sent as written, without the values it lacks', async () => {
  const { calls, fetchImpl } = fakeFetch(json(payload()));
  const source = createMarineSource({ fetchImpl });
  await source.getDataset('ukho-wrecks', {
    params: { bbox: '-2,50,0,51' },
  });
  await source.getDataset('sea-point', {
    params: { lat: 37.75, lon: -122.84 },
  });
  await source.getDataset('sea-point', { params: { lat: 0, lon: 0 } });
  await source.getDataset('coops-station', {
    params: { id: '9414290', units: null, datum: undefined, note: '' },
  });
  await source.getDataset('ndbc-buoys', { params: {} });
  await source.getDataset('ndbc-buoys', { params: null });
  assert.deepEqual(
    calls.map((call) => call.url),
    [
      '/api/marine/ukho-wrecks?bbox=-2%2C50%2C0%2C51',
      '/api/marine/sea-point?lat=37.75&lon=-122.84',
      '/api/marine/sea-point?lat=0&lon=0',
      '/api/marine/coops-station?id=9414290&note=',
      '/api/marine/ndbc-buoys',
      '/api/marine/ndbc-buoys',
    ],
  );
});

test('a dataset id cannot leave the marine route', async () => {
  const { calls, fetchImpl } = fakeFetch(json(payload()));
  const source = createMarineSource({ fetchImpl });
  await source.getDataset('../keys?x=1#frag');
  await source.getDataset('north sea/wrecks');
  assert.deepEqual(
    calls.map((call) => call.url),
    [
      '/api/marine/..%2Fkeys%3Fx%3D1%23frag',
      '/api/marine/north%20sea%2Fwrecks',
    ],
  );
});

test('getSnapshot is the features alone', async () => {
  const { calls, fetchImpl } = fakeFetch(json(payload()));
  const source = createMarineSource({ fetchImpl });
  const features = await source.getSnapshot('ndbc-buoys', {
    params: { bbox: '-124,36,-121,39' },
  });
  assert.ok(Array.isArray(features));
  assert.deepEqual(
    features.map((feature) => feature.id),
    ['ndbc:46026'],
  );
  assert.equal(
    calls[0].url,
    '/api/marine/ndbc-buoys?bbox=-124%2C36%2C-121%2C39',
  );
  assert.deepEqual(await source.getSnapshot('ndbc-buoys'), features);
});

test('a refused request says why and whether asking again can help', async () => {
  const failure = async (status) => {
    const { fetchImpl } = fakeFetch(json({ error: 'nope' }, { status }));
    return createMarineSource({ fetchImpl })
      .getDataset('ndbc-buoys')
      .then(
        () => assert.fail(`HTTP ${status} resolved`),
        (error) => error,
      );
  };
  const limited = await failure(429);
  assert.equal(limited.message, 'Sea data rate limited (HTTP 429)');
  assert.equal(limited.status, 429);
  assert.equal(limited.retryable, true);
  assert.equal(limited.retryAfterMs, 15000);

  for (const status of [500, 502, 503, 504]) {
    const error = await failure(status);
    assert.equal(error.message, `Sea data unavailable (HTTP ${status})`);
    assert.equal(error.status, status);
    assert.equal(error.retryable, true, String(status));
    assert.equal(error.retryAfterMs, null);
  }
  for (const status of [400, 401, 403, 404]) {
    const error = await failure(status);
    assert.equal(error.message, `Sea data unavailable (HTTP ${status})`);
    assert.equal(error.status, status);
    assert.equal(error.retryable, false, String(status));
    assert.equal(error.retryAfterMs, null);
  }
});

test('an answer that is not a snapshot is an error, not an empty layer', async () => {
  for (const body of [{}, [], { dataset: 'ndbc-buoys' }, { features: [] }, 7]) {
    const { fetchImpl } = fakeFetch(json(body));
    await assert.rejects(
      createMarineSource({ fetchImpl }).getDataset('ndbc-buoys'),
      { message: 'Malformed sea data snapshot' },
      JSON.stringify(body),
    );
  }
  const { fetchImpl } = fakeFetch(
    new Response('<html>gateway</html>', { status: 200 }),
  );
  await assert.rejects(
    createMarineSource({ fetchImpl }).getDataset('ndbc-buoys'),
    SyntaxError,
  );
  await assert.rejects(
    createMarineSource({ fetchImpl }).getSnapshot('ndbc-buoys'),
    SyntaxError,
  );
});

test('an answer over the size cap is refused before it is read', async () => {
  let read = false;
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    headers: new Headers({ 'content-length': String(48 * 1024 * 1024 + 1) }),
    body: {
      cancel: async () => {},
      getReader() {
        read = true;
        throw new Error('the body must not be read');
      },
    },
  });
  await assert.rejects(
    createMarineSource({ fetchImpl }).getDataset('gebco-undersea-features'),
    { code: 'RESPONSE_TOO_LARGE' },
  );
  assert.equal(read, false);
  // Exactly at the cap is allowed through to the reader.
  const atCap = async () =>
    new Response(JSON.stringify(payload()), {
      headers: { 'content-length': String(48 * 1024 * 1024) },
    });
  const snapshot = await createMarineSource({ fetchImpl: atCap }).getDataset(
    'ndbc-buoys',
  );
  assert.equal(snapshot.features.length, 1);
});

test('a request already cancelled never reaches the network', async () => {
  const { calls, fetchImpl } = fakeFetch(json(payload()));
  const source = createMarineSource({ fetchImpl });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    source.getDataset('ndbc-buoys', { signal: controller.signal }),
    { name: 'AbortError' },
  );
  await assert.rejects(
    source.getSnapshot('ndbc-buoys', { signal: controller.signal }),
    { name: 'AbortError' },
  );
  assert.equal(calls.length, 0);
});

test('a request cancelled while its answer arrives is rejected, not half read', async () => {
  const controller = new AbortController();
  const fetchImpl = async () => {
    // The headers are back; the operator switches the layer off before the
    // body is read.
    controller.abort();
    return json(payload());
  };
  await assert.rejects(
    createMarineSource({ fetchImpl }).getDataset('ndbc-buoys', {
      signal: controller.signal,
    }),
    { name: 'AbortError' },
  );
});

test('a network failure is passed on as it happened', async () => {
  const failure = new TypeError('fetch failed');
  const fetchImpl = async () => {
    throw failure;
  };
  await assert.rejects(
    createMarineSource({ fetchImpl }).getDataset('ndbc-buoys'),
    (error) => error === failure,
  );
});

test('with no fetch supplied the page’s own is used, looked up at call time', async (t) => {
  const source = createMarineSource();
  const seen = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    seen.push({ url, options });
    return json(payload());
  });
  const snapshot = await source.getDataset('ndbc-buoys', {
    params: { bbox: '-124,36,-121,39' },
  });
  assert.equal(snapshot.features.length, 1);
  assert.equal(seen.length, 1);
  assert.equal(
    seen[0].url,
    '/api/marine/ndbc-buoys?bbox=-124%2C36%2C-121%2C39',
  );
  assert.equal(seen[0].options.cache, 'no-store');
});
