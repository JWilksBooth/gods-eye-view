/**
 * Route-level tests of the vessel proxy: which sources a request starts, what
 * the answer says about them, and that closing the server stops them.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocketServer } from 'ws';

import { aisLiveProxy } from './ais-live.js';
import { encodeVesselTile } from './sources/testing.mjs';

// No test in this file may reach the network, whatever it forgets to stand in
// for: a test's own fetch replaces this one and gives way to it again.
globalThis.fetch = async (url) => {
  throw new Error(`a test asked the network for ${String(url).slice(0, 80)}`);
};

/** Every setting the vessel route reads, cleared unless a test sets it. */
const CLEAN_ENV = Object.freeze({
  GEV_EDITION: undefined,
  AIS_SOURCES: undefined,
  AIS_CONTACT: undefined,
  AIS_NMEA_SOURCES: undefined,
  BARENTSWATCH_CLIENT_ID: undefined,
  BARENTSWATCH_CLIENT_SECRET: undefined,
  AISSTREAM_API_KEY: undefined,
  AISSTREAM_URL: undefined,
  AISSTREAM_BOUNDING_BOXES: undefined,
  AISSTREAM_MESSAGE_TYPES: undefined,
  AISSTREAM_SILENCE_TIMEOUT_MS: undefined,
});

function environment(t, values) {
  for (const [key, value] of Object.entries({ ...CLEAN_ENV, ...values })) {
    const original = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
    t.after(() => {
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    });
  }
}

/** Mount the plugin on a stand-in server and return a way to ask it. */
function install(t, plugin = aisLiveProxy()) {
  let handler;
  plugin.configureServer({
    middlewares: {
      use(route, mounted) {
        assert.equal(route, '/api/vessels');
        handler = mounted;
      },
    },
  });
  t.after(() => plugin.closeBundle());
  const request = async (
    url = '/',
    { method = 'GET', headers = {}, remoteAddress = '127.0.0.1' } = {},
  ) => {
    const response = {
      statusCode: 200,
      headers: {},
      body: undefined,
      setHeader(key, value) {
        this.headers[key.toLowerCase()] = value;
      },
      writeHead(status, extra = {}) {
        this.statusCode = status;
        for (const [key, value] of Object.entries(extra))
          this.setHeader(key, value);
      },
      end(body) {
        this.body = body;
      },
    };
    await handler(
      {
        url,
        method,
        headers: { host: 'localhost:4180', ...headers },
        socket: { remoteAddress },
      },
      response,
    );
    return response;
  };
  return { plugin, request };
}

/** Ask for vessels until `done(data)` holds; the sources run on real timers. */
async function until(request, done, what) {
  for (let turn = 0; turn < 800; turn += 1) {
    const response = await request('/');
    const data = JSON.parse(response.body);
    if (done(data)) return { response, data };
    await delay(10);
  }
  return assert.fail(`timed out waiting for ${what}`);
}

const line = (data, id) => data.sources.find((entry) => entry.id === id);
const row = (data, mmsi) => data.rows.find((entry) => entry.mmsi === mmsi);

/**
 * Stand in for every public feed. Vessels are dated from the real clock,
 * because the store keeps a fix by its age.
 * @returns {{calls: Array<{url: string, init: object}>, tiles: {extra: object[], servedExtraAt: number, requests: number}}}
 */
function standInFeeds(t) {
  const calls = [];
  const tiles = { extra: [], servedExtraAt: 0, requests: 0 };
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const address = String(url);
    calls.push({ url: address, init });
    const now = Date.now();
    if (address.includes('/v1/vessels/tiles/')) {
      tiles.requests += 1;
      if (tiles.extra.length && !tiles.servedExtraAt)
        tiles.servedExtraAt = tiles.requests;
      const first = address.endsWith('/tiles/3/0/0')
        ? [
            {
              x: 1000,
              y: 3000,
              properties: {
                mmsi: 259003010,
                kind: 'vessel',
                name: 'OSLOFJORD I',
                type: 60,
                sog: 9.3,
                age_s: 20,
              },
            },
            // The same ship Digitraffic places, rounded and a little older.
            {
              x: 2000,
              y: 3500,
              properties: { mmsi: 230629000, kind: 'vessel', age_s: 90 },
            },
          ]
        : [];
      return new Response(encodeVesselTile([...first, ...tiles.extra]));
    }
    if (address.startsWith('https://ais.openwaters.io/v1/vessels?'))
      return Response.json({
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            id: 258584000,
            geometry: { type: 'Point', coordinates: [10.4665, 59.4277] },
            properties: {
              mmsi: 258584000,
              kind: 'vessel',
              name: 'SIMRAD ECHO',
              msg_type: 'PositionReport',
              seen: new Date(now - 20_000).toISOString(),
              source: 'barentswatch',
            },
          },
        ],
      });
    if (address === 'https://meri.digitraffic.fi/api/ais/v1/vessels')
      return Response.json([
        { mmsi: 230629000, name: 'VIKING GRACE', shipType: 60 },
      ]);
    if (address.startsWith('https://meri.digitraffic.fi/api/ais/v1/locations'))
      return Response.json({
        type: 'FeatureCollection',
        features: [
          {
            mmsi: 230629000,
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [21.5, 60.1] },
            properties: {
              mmsi: 230629000,
              sog: 18.2,
              cog: 250,
              heading: 251,
              navStat: 0,
              timestampExternal: now - 5_000,
            },
          },
        ],
      });
    if (address.startsWith('https://www.wsdot.wa.gov/'))
      return Response.json([
        {
          VesselName: 'Kestrel',
          Mmsi: 366709770,
          Latitude: 48.25,
          Longitude: -123.6,
          Speed: 14.4,
          Heading: 88,
          TimeStamp: `/Date(${now - 10_000}-0800)/`,
        },
      ]);
    if (address === 'https://api.entur.io/realtime/v2/vehicles/graphql')
      return Response.json({
        data: {
          vehicles: [
            {
              vehicleId: '257022700',
              lastUpdated: new Date(now - 15_000).toISOString(),
              bearing: 266,
              location: { latitude: 66.8311, longitude: 13.5561 },
            },
          ],
        },
      });
    throw new Error(`no stand-in for ${address}`);
  });
  return { calls, tiles };
}

test('the default edition without a key answers as it did before, and asks no feed for anything', async (t) => {
  environment(t, {});
  const { calls } = standInFeeds(t);
  const { request } = install(t);

  const response = await request('/');

  assert.equal(response.statusCode, 503);
  assert.equal(response.headers['x-feed-source'], 'AISStream');
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.deepEqual(JSON.parse(response.body), {
    rows: [],
    source: 'AISStream',
    status: 'missing-key',
    error: 'AISSTREAM_API_KEY is not set',
    refreshing: true,
    newestPositionAt: null,
    lastMessageAt: null,
    silentForMs: null,
    reconnectAttempt: 0,
    nextAttemptAt: null,
    staleAfterMs: 120_000,
    watchdog: 'armed',
    sources: [
      {
        id: 'aisstream',
        label: 'AISStream',
        ok: false,
        state: 'unconfigured',
        error: 'AISSTREAM_API_KEY is not set',
        attribution: 'AISStream (aisstream.io)',
      },
    ],
  });

  await delay(30);
  assert.equal(calls.length, 0);
});

test('the sea edition starts its keyless feeds with the first request and stops them with the server', async (t) => {
  environment(t, { GEV_EDITION: 'poseidon' });
  const { calls } = standInFeeds(t);
  const { plugin, request } = install(t);

  await delay(30);
  assert.equal(calls.length, 0, 'a server nobody asked starts nothing');

  // The first answer comes before any feed has: honest about that, and a 200.
  const first = await request('/');
  const starting = JSON.parse(first.body);
  assert.equal(first.statusCode, 200);
  assert.equal(starting.status, 'connecting');
  assert.equal(starting.refreshing, true);
  assert.equal(starting.source, 'Open Waters · Digitraffic · Ferries');
  assert.equal(
    first.headers['x-feed-source'],
    'Open Waters + Digitraffic + Ferries',
    'the header says the same in plain ASCII',
  );
  assert.deepEqual(
    starting.sources.map((entry) => [entry.id, entry.state]),
    [
      ['aisstream', 'unconfigured'],
      ['openwaters', 'connecting'],
      ['digitraffic', 'connecting'],
      ['ferries', 'connecting'],
    ],
  );

  const everyone = ['259003010', '230629000', '366709770', '257022700'];
  const { response, data } = await until(
    request,
    (answer) => everyone.every((mmsi) => row(answer, mmsi)),
    'every feed to deliver',
  );

  assert.equal(response.statusCode, 200);
  assert.equal(data.status, 'live');
  assert.equal(data.refreshing, false);
  assert.equal(data.error, null);
  assert.equal(data.source, 'Open Waters · Digitraffic · Ferries');
  assert.equal(
    response.headers['x-feed-source'],
    'Open Waters + Digitraffic + Ferries',
  );
  assert.equal(data.reconnectAttempt, 0);
  assert.equal(data.nextAttemptAt, null);
  assert.equal(data.staleAfterMs, 120_000);
  assert.equal(data.watchdog, 'armed');
  assert.ok(Date.now() - data.lastMessageAt < 10_000);
  assert.ok(data.silentForMs >= 0 && data.silentForMs < 10_000);
  assert.equal(typeof data.newestPositionAt, 'string');
  for (const id of ['openwaters', 'digitraffic', 'ferries']) {
    const entry = line(data, id);
    assert.equal(entry.ok, true, id);
    assert.equal(entry.state, 'live', id);
    assert.ok(entry.count >= 1, id);
    assert.ok(Date.now() - entry.lastAt < 10_000, id);
    assert.equal(typeof entry.attribution, 'string', id);
    assert.equal(entry.error, undefined, id);
  }
  assert.deepEqual(line(data, 'aisstream'), {
    id: 'aisstream',
    label: 'AISStream',
    ok: false,
    state: 'unconfigured',
    error: 'AISSTREAM_API_KEY is not set',
    attribution: 'AISStream (aisstream.io)',
  });

  // One row a vessel, whichever feeds carry it: the exact fix is the one kept.
  const mmsis = data.rows.map((entry) => entry.mmsi);
  assert.equal(new Set(mmsis).size, mmsis.length);
  const grace = row(data, '230629000');
  assert.equal(grace.lat, 60.1);
  assert.equal(grace.lon, 21.5);
  assert.equal(grace.name, 'VIKING GRACE');
  assert.equal(grace.source, 'Digitraffic');
  assert.equal(row(data, '259003010').source, 'Open Waters');
  assert.equal(row(data, '259003010').name, 'OSLOFJORD I');
  assert.equal(row(data, '366709770').source, 'Washington State Ferries');
  assert.equal(row(data, '257022700').source, 'Entur');

  // Every feed was asked as the same generic application, and no other host.
  assert.deepEqual(
    [...new Set(calls.map((call) => new URL(call.url).host))].sort(),
    [
      'ais.openwaters.io',
      'api.entur.io',
      'meri.digitraffic.fi',
      'www.wsdot.wa.gov',
    ],
  );
  for (const call of calls)
    assert.equal(call.init.headers['User-Agent'], 'poseidon-marine/1.0');

  const track = await request('/track?mmsi=230629000');
  assert.equal(track.statusCode, 200);
  const history = JSON.parse(track.body);
  assert.ok(Array.isArray(history.samples));
  assert.equal(
    history.source,
    'Open Waters · Digitraffic · Ferries (accumulated since server start)',
  );
  assert.equal((await request('/track?mmsi=bad')).statusCode, 400);

  // The area the page reports is read by Open Waters on its own schedule.
  assert.equal(
    calls.filter((call) => call.url.includes('/v1/vessels?')).length,
    0,
    'no area is asked for until the page names one',
  );
  const focus = await request('/focus?bbox=10,59,11,60');
  assert.equal(focus.statusCode, 204);
  assert.equal(focus.body, undefined);
  const focused = await until(
    request,
    (answer) => row(answer, '258584000'),
    'the area query',
  );
  assert.equal(
    calls.find((call) => call.url.includes('/v1/vessels?')).url,
    'https://ais.openwaters.io/v1/vessels?bbox=59,10,60,11&max_age=30m',
  );
  assert.equal(
    row(focused.data, '258584000').source,
    'Open Waters (BarentsWatch)',
  );
  assert.equal(line(focused.data, 'openwaters').focusCount, 1);

  // Closing the server stops every loop: the tile cycle would otherwise ask
  // again within a second.
  plugin.closeBundle();
  const asked = calls.length;
  await delay(1_250);
  assert.equal(calls.length, asked);

  // The next start reads its settings afresh.
  process.env.AIS_SOURCES = 'digitraffic';
  const restarted = await request('/');
  assert.equal(restarted.headers['x-feed-source'], 'Digitraffic');
  assert.deepEqual(
    JSON.parse(restarted.body).sources.map((entry) => entry.id),
    ['digitraffic'],
  );
});

test('AISStream runs beside the other sources and its exact fixes are not replaced by a tile', async (t) => {
  const upstream = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(upstream, 'listening');
  const sockets = [];
  t.after(async () => {
    for (const socket of sockets) socket.terminate();
    await new Promise((resolve) => upstream.close(resolve));
  });
  environment(t, {
    GEV_EDITION: 'poseidon',
    AIS_SOURCES: 'aisstream,openwaters',
    AISSTREAM_API_KEY: 'fixture-key',
    AISSTREAM_URL: `ws://127.0.0.1:${upstream.address().port}`,
    AISSTREAM_SILENCE_TIMEOUT_MS: '0',
  });
  // In the Solent, reported two minutes ago.
  const exact = { lat: 50.7712, lon: -1.2951 };
  // Two ships it hears without a fix: one says so, the other sends zeros.
  const unplaced = [
    [235012346, 91, 181],
    [235012347, 0, 0],
  ];
  upstream.on('connection', (socket) => {
    sockets.push(socket);
    socket.on('message', (raw) => {
      assert.equal(JSON.parse(raw).APIKey, 'fixture-key');
      for (const [mmsi, latitude, longitude] of [
        ...unplaced,
        [235012345, exact.lat, exact.lon],
      ])
        socket.send(
          JSON.stringify({
            MessageType: 'PositionReport',
            MetaData: {
              MMSI: mmsi,
              latitude,
              longitude,
              time_utc: new Date(Date.now() - 120_000).toISOString(),
            },
            Message: {
              PositionReport: {
                UserID: mmsi,
                Sog: 6.1,
                Cog: 91,
                TrueHeading: 90,
              },
            },
          }),
        );
    });
  });
  const { calls, tiles } = standInFeeds(t);
  const { plugin, request } = install(t);

  const first = await request('/');
  assert.equal(first.statusCode, 200);
  assert.equal(first.headers['x-feed-source'], 'AISStream + Open Waters');

  const heard = await until(
    request,
    (answer) => row(answer, '235012345') && line(answer, 'aisstream').ok,
    "AISStream's report",
  );
  for (const [mmsi] of unplaced)
    assert.equal(row(heard.data, String(mmsi)), undefined, 'it has no place');

  // From now on every tile carries the same ships with a newer, rounded fix.
  tiles.extra = [235012345, 235012346, 235012347].map((mmsi) => ({
    x: 2222,
    y: 1111,
    properties: { mmsi, kind: 'vessel', age_s: 0, sog: 6 },
  }));
  const { response, data } = await until(
    request,
    (answer) =>
      tiles.servedExtraAt > 0 &&
      line(answer, 'openwaters').tilesFetched >= tiles.servedExtraAt,
    'a tile carrying the ship',
  );

  const ship = row(data, '235012345');
  assert.equal(ship.lat, exact.lat);
  assert.equal(ship.lon, exact.lon);
  assert.equal(ship.source, 'AISStream');
  // The tile is the only feed that can place the other two.
  for (const [mmsi] of unplaced)
    assert.equal(row(data, String(mmsi))?.source, 'Open Waters', String(mmsi));
  assert.equal(data.status, 'live');
  assert.equal(data.source, 'AISStream · Open Waters');
  assert.equal(response.headers['x-feed-source'], 'AISStream + Open Waters');
  assert.equal(line(data, 'aisstream').state, 'live');
  assert.equal(
    data.watchdog,
    'custom-subscription-off',
    "AISStream's own silence watch, switched off for this test",
  );
  assert.ok(
    calls.every((call) => call.url.startsWith('https://ais.openwaters.io/')),
    'only the planned feed is asked',
  );
  assert.equal(sockets.length, 1);

  plugin.closeBundle();
  for (let i = 0; i < 100 && sockets[0].readyState !== 3; i += 1)
    await delay(10);
  assert.equal(sockets[0].readyState, 3);
});

test('over real HTTP the feed name arrives as plain ASCII', async (t) => {
  environment(t, {
    GEV_EDITION: 'poseidon',
    AIS_SOURCES: 'openwaters,digitraffic',
  });
  standInFeeds(t);
  const plugin = aisLiveProxy();
  let handler;
  plugin.configureServer({
    middlewares: {
      use(route, mounted) {
        handler = mounted;
      },
    },
  });
  t.after(() => plugin.closeBundle());
  const server = http.createServer((req, res) => {
    // As the dev server mounts it: the handler sees the path below the mount.
    req.url = req.url.slice('/api/vessels'.length) || '/';
    handler(req, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const get = (path) =>
    new Promise((resolve, reject) => {
      http
        .get(
          {
            host: '127.0.0.1',
            port: server.address().port,
            path,
            agent: false,
          },
          (response) => {
            const chunks = [];
            response.on('data', (chunk) => chunks.push(chunk));
            response.on('end', () =>
              resolve({
                statusCode: response.statusCode,
                headers: response.headers,
                body: Buffer.concat(chunks).toString('utf8'),
              }),
            );
          },
        )
        .on('error', reject);
    });

  // A stand-in response hides this: a header is not sent in the encoding the
  // body is, and a middle dot does not survive the journey.
  const rows = await get('/api/vessels?maxRows=5');
  assert.equal(rows.statusCode, 200);
  assert.equal(rows.headers['x-feed-source'], 'Open Waters + Digitraffic');
  assert.equal(JSON.parse(rows.body).source, 'Open Waters · Digitraffic');
  assert.match(rows.headers['content-type'], /charset=utf-8/);

  const focus = await get('/api/vessels/focus?bbox=10,59,11,60');
  assert.equal(focus.statusCode, 204);
  assert.equal(focus.body, '');

  const track = await get('/api/vessels/track?mmsi=bad');
  assert.equal(track.statusCode, 400);
  assert.equal(track.headers['x-feed-source'], 'Open Waters + Digitraffic');
});

test('a plan with nothing able to run answers 503 and says what is missing', async (t) => {
  environment(t, { AIS_SOURCES: 'nmea' });
  const { calls } = standInFeeds(t);
  const { plugin, request } = install(t);

  const unconfigured = await request('/');
  const data = JSON.parse(unconfigured.body);
  assert.equal(unconfigured.statusCode, 503);
  assert.equal(unconfigured.headers['x-feed-source'], 'NMEA receiver');
  assert.equal(data.status, 'down');
  assert.equal(data.error, 'NMEA receiver: AIS_NMEA_SOURCES is not set');
  assert.deepEqual(data.sources, [
    {
      id: 'nmea',
      label: 'NMEA receiver',
      ok: false,
      state: 'unconfigured',
      count: 0,
      error: 'AIS_NMEA_SOURCES is not set',
    },
  ]);

  // A name that is no source leaves an empty plan, and says so once.
  plugin.closeBundle();
  process.env.AIS_SOURCES = 'openwater';
  const warnings = [];
  t.mock.method(console, 'warn', (...args) => warnings.push(args.join(' ')));
  const empty = await request('/');
  await request('/');
  assert.equal(empty.statusCode, 503);
  assert.equal(JSON.parse(empty.body).error, 'No vessel source is configured');
  assert.deepEqual(JSON.parse(empty.body).sources, []);
  assert.deepEqual(warnings, [
    '[vessels] AIS_SOURCES names no such source: openwater',
  ]);
  assert.equal(calls.length, 0);
});

test('the focus route takes a box from the page itself and nothing else', async (t) => {
  environment(t, { GEV_EDITION: 'poseidon' });
  const { calls } = standInFeeds(t);
  const { request } = install(t);
  const sameOrigin = {
    origin: 'http://localhost:4180',
    'sec-fetch-site': 'same-origin',
  };

  const accepted = await request('/focus?bbox=-1.8,50.5,-0.8,51', {
    headers: sameOrigin,
  });
  assert.equal(accepted.statusCode, 204);
  assert.equal(accepted.headers['cache-control'], 'no-store');
  assert.equal(
    (await request('/focus/?bbox=103.6,1.1,104.1,1.4')).statusCode,
    204,
  );

  for (const query of [
    '',
    '?bbox=',
    '?bbox=10,59,11',
    '?bbox=11,59,10,60',
    '?bbox=10,60,11,59',
    '?bbox=170,-10,-170,10',
    '?bbox=10,59,11,ninety',
    '?box=10,59,11,60',
  ]) {
    const refused = await request(`/focus${query}`);
    assert.equal(refused.statusCode, 400, query);
    assert.deepEqual(JSON.parse(refused.body), {
      error: 'bbox must be west,south,east,north in degrees',
    });
  }

  const posted = await request('/focus?bbox=10,59,11,60', { method: 'POST' });
  assert.equal(posted.statusCode, 405);
  assert.equal(posted.headers.allow, 'GET');

  for (const headers of [
    { 'sec-fetch-site': 'cross-site' },
    { origin: 'https://example.org' },
    { origin: 'null' },
  ]) {
    const foreign = await request('/focus?bbox=10,59,11,60', { headers });
    assert.equal(foreign.statusCode, 403, JSON.stringify(headers));
  }

  // One client may report its area often, not without limit.
  const flood = { remoteAddress: '198.51.100.7' };
  for (let turn = 0; turn < 120; turn += 1)
    assert.equal(
      (await request('/focus?bbox=10,59,11,60', flood)).statusCode,
      204,
    );
  const limited = await request('/focus?bbox=10,59,11,60', flood);
  assert.equal(limited.statusCode, 429);
  assert.equal(limited.headers['retry-after'], '10');
  assert.equal(
    (await request('/focus?bbox=10,59,11,60')).statusCode,
    204,
    'another client is not held back by it',
  );

  // Naming an area fetches nothing and starts nothing.
  await delay(30);
  assert.equal(calls.length, 0);
});

/** How a browser marks a request another site's page made it send. */
const FOREIGN = [
  { 'sec-fetch-site': 'cross-site' },
  { 'sec-fetch-site': 'same-site' },
  { origin: 'https://example.org' },
  { origin: 'null' },
];

test("another site's page is answered but sets no feed working", async (t) => {
  environment(t, { GEV_EDITION: 'poseidon' });
  const { calls } = standInFeeds(t);
  const { plugin, request } = install(t);

  for (const headers of FOREIGN) {
    for (const url of ['/track?mmsi=230629000', '/?maxRows=10', '/']) {
      const label = `${url} ${JSON.stringify(headers)}`;
      const response = await request(url, { headers });
      assert.equal(response.statusCode, 200, label);
      assert.equal(
        response.headers['x-feed-source'],
        'Open Waters + Digitraffic + Ferries',
        label,
      );
    }
    const data = JSON.parse((await request('/', { headers })).body);
    assert.equal(data.status, 'connecting');
    assert.equal(Object.hasOwn(data, 'askAgainMs'), false, 'nothing is coming');
    assert.deepEqual(
      data.sources.map((entry) => [entry.id, entry.state]),
      [
        ['aisstream', 'unconfigured'],
        ['openwaters', 'idle'],
        ['digitraffic', 'idle'],
        ['ferries', 'idle'],
      ],
    );
  }
  await delay(30);
  assert.equal(calls.length, 0);

  // The app's own page, an address typed into the browser, and a program on
  // this machine (the MCP server sends no browser headers) each do.
  for (const headers of [
    { origin: 'http://localhost:4180', 'sec-fetch-site': 'same-origin' },
    { 'sec-fetch-site': 'same-origin' },
    { 'sec-fetch-site': 'none' },
    { accept: 'application/json', 'sec-fetch-mode': 'cors' },
  ]) {
    plugin.closeBundle();
    const asked = calls.length;
    const response = await request('/', { headers });
    assert.equal(
      line(JSON.parse(response.body), 'digitraffic').state,
      'connecting',
      JSON.stringify(headers),
    );
    for (let turn = 0; turn < 200 && calls.length === asked; turn += 1)
      await delay(10);
    assert.ok(calls.length > asked, JSON.stringify(headers));
  }
});

test("the feeds rest half an hour after this app last asked, whatever other sites' pages ask", async (t) => {
  environment(t, { AIS_SOURCES: 'digitraffic' });
  standInFeeds(t);
  const MINUTE = 60_000;
  // Only the route's own clock and its 15-second tick are the test's: the
  // feeds run on real timers, which a minute of this clock does not move.
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.now() });
  const { plugin, request } = install(t);
  const foreign = async () =>
    line(
      JSON.parse((await request('/', { headers: FOREIGN[0] })).body),
      'digitraffic',
    ).state;

  await request('/');
  assert.notEqual(await foreign(), 'idle');
  t.mock.timers.tick(29 * MINUTE);
  await request('/track?mmsi=230629000');
  t.mock.timers.tick(29 * MINUTE);
  assert.notEqual(await foreign(), 'idle', 'the app asked 29 minutes ago');
  t.mock.timers.tick(2 * MINUTE);
  assert.equal(await foreign(), 'idle', 'only another site has asked since');

  await request('/');
  assert.notEqual(await foreign(), 'idle', 'the app is back');
  plugin.closeBundle();
});

test('the area a same-site page polls vessels for is taken as its focus', async (t) => {
  environment(t, { GEV_EDITION: 'poseidon' });
  const { calls } = standInFeeds(t);
  const { request } = install(t);
  const areaQueries = () =>
    calls.filter((call) => call.url.includes('/v1/vessels?'));

  // Another site's page may read nothing and steer nothing: its poll is
  // answered like any other, and no area is asked of the feed for it.
  const foreign = await request('/?lat=59.5&lon=10.5&radius_km=55.66', {
    headers: { origin: 'https://example.org' },
  });
  assert.equal(foreign.statusCode, 200);
  // A poll without a whole area names none.
  assert.equal((await request('/?lat=59.5&lon=10.5')).statusCode, 200);
  assert.equal((await request('/?maxRows=10')).statusCode, 200);
  // An area across the antimeridian is not guessed at.
  assert.equal(
    (await request('/?lat=0&lon=179.9&radius_km=200')).statusCode,
    200,
  );
  await until(
    request,
    (answer) => row(answer, '259003010'),
    'the world tiles to deliver',
  );
  assert.equal(areaQueries().length, 0, 'no area was named by the page');

  const polled = await request('/?lat=59.5&lon=10.5&radius_km=55.66', {
    headers: {
      origin: 'http://localhost:4180',
      'sec-fetch-site': 'same-origin',
    },
  });
  assert.equal(polled.statusCode, 200);
  await until(request, () => areaQueries().length > 0, 'the area query');
  assert.equal(
    areaQueries()[0].url,
    'https://ais.openwaters.io/v1/vessels?bbox=59,9.5149,60,11.4851&max_age=30m',
  );
});

test('the sea edition says when to ask again: while feeds open, and until an area is answered', async (t) => {
  environment(t, { GEV_EDITION: 'poseidon' });
  standInFeeds(t);
  const { request } = install(t);
  const ask = async (url) => JSON.parse((await request(url)).body);

  const opening = await ask('/');
  assert.equal(opening.status, 'connecting');
  assert.ok(
    opening.askAgainMs > 0 && opening.askAgainMs <= 2_000,
    'the feeds are about to answer',
  );

  const area = '/?lat=59.5&lon=10.5&radius_km=55.66';
  const pending = await ask(area);
  assert.ok(pending.askAgainMs <= 2_000, 'the area is being looked up');
  const answered = await until(
    () => request(area),
    (data) => row(data, '258584000') && data.askAgainMs > 2_000,
    'the area to be answered',
  );
  assert.equal(answered.data.askAgainMs, 12_000);
});

test('ships in the area a page looks at are not crowded out by newer ones elsewhere', async (t) => {
  environment(t, { GEV_EDITION: 'poseidon' });
  standInFeeds(t);
  const { request } = install(t);
  await until(
    request,
    (data) => row(data, '259003010') && row(data, '230629000'),
    'the world to fill in',
  );
  const ask = async (url) => JSON.parse((await request(url)).body);

  // Digitraffic heard VIKING GRACE five seconds ago; the ferry's fix is older.
  const anywhere = await ask('/?maxRows=1');
  assert.equal(anywhere.rows.length, 1);
  assert.notEqual(anywhere.rows[0].mmsi, '259003010');
  // (3/0/0 is the tile over Alaska: that is where the stand-in puts the ferry.)
  const ferry = (await ask('/')).rows.find((one) => one.mmsi === '259003010');
  const around = await ask(
    `/?maxRows=1&lat=${ferry.lat}&lon=${ferry.lon}&radius_km=50`,
  );
  assert.deepEqual(
    around.rows.map((one) => one.mmsi),
    ['259003010'],
  );
});

test('with AISStream alone the answer has no hint, whatever area is asked for', async (t) => {
  environment(t, {});
  standInFeeds(t);
  const { request } = install(t);
  const data = JSON.parse(
    (await request('/?lat=59.5&lon=10.5&radius_km=55.66')).body,
  );
  assert.equal(Object.hasOwn(data, 'askAgainMs'), false);
});
