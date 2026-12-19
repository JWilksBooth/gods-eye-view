import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DIGITRAFFIC_ATTRIBUTION,
  createDigitrafficSource,
  locationsFrom,
  unpackEta,
  vesselDetailsReport,
  vesselLocationReport,
} from './digitraffic.js';
import { manualTimers, recordingFetch } from './testing.mjs';

const NOW = Date.parse('2026-12-18T22:10:30Z');

// Records as the service returned them.
const DETAILS = {
  callSign: 'OJPQ',
  destination: 'FITKU>FILAN/MAR<SEST',
  draught: 67,
  eta: 825694,
  imo: 9606900,
  mmsi: 230629000,
  name: 'VIKING GRACE',
  posType: 1,
  referencePointA: 22,
  referencePointB: 196,
  referencePointC: 16,
  referencePointD: 16,
  shipType: 60,
  timestamp: 1797630797423,
};
const LOCATION = {
  mmsi: 212409000,
  type: 'Feature',
  geometry: { type: 'Point', coordinates: [24.515072, 65.666175] },
  properties: {
    mmsi: 212409000,
    sog: 0.0,
    cog: 232.3,
    navStat: 5,
    rot: -1,
    posAcc: true,
    raim: false,
    heading: 228,
    timestamp: 1,
    timestampExternal: 1797634203468,
  },
};

const locations = (features) =>
  Response.json({
    type: 'FeatureCollection',
    dataUpdatedTime: '2026-12-18T22:10:03Z',
    features,
  });
const isDetails = (url) => url.endsWith('/api/ais/v1/vessels');

function harness(respond) {
  const clock = { now: NOW };
  const reports = [];
  const { calls, fetchImpl } = recordingFetch(respond);
  const timers = manualTimers();
  const source = createDigitrafficSource({
    fetchImpl,
    timers,
    now: () => clock.now,
    ingest: (report) => {
      reports.push(report);
      return true;
    },
  });
  return { source, calls, reports, clock, timers };
}

test('a packed arrival time unpacks to month, day, hour and minute', () => {
  assert.equal(unpackEta(760704), '11-19 14:00');
  assert.equal(unpackEta(825694), '12-19 05:30');
  // Month 0, day 0, hour 24, minute 60: AIS's "not set".
  assert.equal(unpackEta((24 << 6) | 60), '');
  assert.equal(unpackEta((12 << 16) | (19 << 11) | (24 << 6) | 30), '');
  assert.equal(unpackEta((12 << 16) | (19 << 11) | (5 << 6) | 60), '');
  assert.equal(unpackEta((13 << 16) | (19 << 11) | (5 << 6) | 30), '');
  assert.equal(unpackEta((12 << 16) | (5 << 6) | 30), '');
  for (const value of [0, -1, null, undefined, '825694', 1.5])
    assert.equal(unpackEta(value), '');
});

test('vessel details become static fields in metres', () => {
  assert.deepEqual(vesselDetailsReport(DETAILS), {
    mmsi: 230629000,
    source: 'Digitraffic',
    static: {
      name: 'VIKING GRACE',
      callsign: 'OJPQ',
      imo: 9606900,
      type: 60,
      destination: 'FITKU>FILAN/MAR<SEST',
      length: 218,
      beam: 32,
      draught: 6.7,
      eta: '12-19 05:30',
    },
  });

  const bare = vesselDetailsReport({ mmsi: 230000001, draught: 0, eta: 0 });
  assert.equal(bare.static.length, null);
  assert.equal(bare.static.beam, null);
  assert.equal(bare.static.draught, null);
  assert.equal(bare.static.eta, '');
});

test('a position is dated by when the network received it', () => {
  assert.deepEqual(vesselLocationReport(LOCATION), {
    mmsi: 212409000,
    source: 'Digitraffic',
    position: {
      lon: 24.515072,
      lat: 65.666175,
      speed: 0,
      course: 232.3,
      heading: 228,
      navStatus: 5,
      timeMs: 1797634203468,
      aisClass: 'A',
    },
  });
  assert.equal(vesselLocationReport({ properties: { mmsi: 1 } }), null);
  assert.equal(vesselLocationReport(null), null);
});

test('the positions window starts five minutes back, on the whole minute', () => {
  assert.equal(locationsFrom(NOW), Date.parse('2026-12-18T22:05:00Z'));
  assert.equal(
    locationsFrom(Date.parse('2026-12-18T22:10:59.999Z')),
    Date.parse('2026-12-18T22:05:00Z'),
  );
  assert.equal(
    locationsFrom(Date.parse('2026-12-18T22:11:00Z')),
    Date.parse('2026-12-18T22:06:00Z'),
  );
});

test('a turn reads details first, then positions, as a named application', async () => {
  const { source, calls, reports, timers } = harness((url) =>
    isDetails(url) ? Response.json([DETAILS]) : locations([LOCATION]),
  );
  assert.equal(source.id, 'digitraffic');
  assert.equal(source.label, 'Digitraffic');
  assert.equal(source.attribution, DIGITRAFFIC_ATTRIBUTION);
  assert.equal(
    DIGITRAFFIC_ATTRIBUTION,
    'Source: Fintraffic / digitraffic.fi, license CC 4.0 BY',
  );

  source.start();
  assert.equal(calls.length, 0, 'start schedules, it does not fetch');
  assert.equal(timers.pending.length, 1);
  assert.equal(source.status().state, 'connecting');

  assert.equal(await source.step(), 60_000);

  assert.deepEqual(
    calls.map((call) => call.url),
    [
      'https://meri.digitraffic.fi/api/ais/v1/vessels',
      `https://meri.digitraffic.fi/api/ais/v1/locations?from=${Date.parse('2026-12-18T22:05:00Z')}`,
    ],
  );
  for (const call of calls)
    assert.deepEqual(call.init.headers, {
      'User-Agent': 'poseidon-marine/1.0',
      'Accept-Encoding': 'gzip',
      'Digitraffic-User': 'poseidon-marine/1.0',
    });
  assert.deepEqual(
    reports.map((report) => [report.mmsi, Object.keys(report).sort().join()]),
    [
      [230629000, 'mmsi,source,static'],
      [212409000, 'mmsi,position,source'],
    ],
  );

  const status = source.status();
  assert.equal(status.ok, true);
  assert.equal(status.state, 'live');
  assert.equal(status.count, 1);
  assert.equal(status.details, 1);
  assert.equal(status.detailsError, null);
  assert.equal(status.lastAt, NOW);
  source.stop();
});

test('details are refreshed every half hour, not with every positions read', async () => {
  const { source, calls, clock } = harness((url) =>
    isDetails(url) ? Response.json([DETAILS]) : locations([LOCATION]),
  );

  await source.step();
  for (let minute = 1; minute < 30; minute += 1) {
    clock.now = NOW + minute * 60_000;
    await source.step();
  }
  assert.equal(calls.filter((call) => isDetails(call.url)).length, 1);
  assert.equal(calls.length, 31);

  clock.now = NOW + 30 * 60_000;
  await source.step();
  assert.equal(calls.filter((call) => isDetails(call.url)).length, 2);
});

test('a failed details read does not stop positions and is tried again in five minutes', async () => {
  let detailsStatus = 503;
  const { source, calls, clock } = harness((url) => {
    if (!isDetails(url)) return locations([LOCATION]);
    return detailsStatus === 200
      ? Response.json([DETAILS])
      : new Response('', { status: detailsStatus });
  });
  source.start();

  assert.equal(await source.step(), 60_000);
  let status = source.status();
  assert.equal(status.ok, true, 'positions were read');
  assert.equal(status.detailsError, 'HTTP 503');

  detailsStatus = 200;
  clock.now = NOW + 4 * 60_000;
  await source.step();
  assert.equal(calls.filter((call) => isDetails(call.url)).length, 1);

  clock.now = NOW + 5 * 60_000;
  await source.step();
  assert.equal(calls.filter((call) => isDetails(call.url)).length, 2);
  status = source.status();
  assert.equal(status.detailsError, null);
  assert.equal(status.details, 1);
  source.stop();
});

test('failed positions reads back off, and a 429 waits as long as the server asks', async () => {
  const answers = [
    new Response('', { status: 502 }),
    new Response('', { status: 502 }),
    new Response('', { status: 429, headers: { 'Retry-After': '600' } }),
    locations([LOCATION]),
  ];
  const { source, clock } = harness((url) =>
    isDetails(url) ? Response.json([]) : answers.shift(),
  );
  source.start();

  assert.equal(await source.step(), 60_000);
  assert.equal(source.status().error, 'HTTP 502');
  assert.equal(source.status().nextAttemptAt, NOW + 60_000);
  assert.equal(await source.step(), 120_000);
  assert.equal(await source.step(), 600_000);
  assert.equal(source.status().error, 'rate limited (HTTP 429)');
  assert.equal(source.status().failures, 3);
  assert.equal(source.status().ok, false);

  clock.now += 600_000;
  assert.equal(await source.step(), 60_000);
  assert.equal(source.status().ok, true);
  assert.equal(source.status().failures, 0);
  source.stop();
});

test('an answer that is not a collection delivers nothing but is not a failure', async () => {
  const { source, reports } = harness((url) =>
    isDetails(url) ? Response.json({ unexpected: true }) : Response.json({}),
  );
  source.start();

  assert.equal(await source.step(), 60_000);

  assert.equal(reports.length, 0);
  assert.equal(source.status().count, 0);
  assert.equal(source.status().ok, true);
  source.stop();
});

test('stopping aborts a read in flight without counting it as a failure', async () => {
  const { source, timers } = harness(
    (_, init) =>
      new Promise((resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(init.signal.reason));
      }),
  );
  source.start();

  const inFlight = source.pollLocations();
  source.stop();

  assert.equal((await inFlight).error, 'stopped');
  assert.equal(timers.pending.length, 0);
  assert.equal(source.status().failures, 0);
  assert.equal(source.status().state, 'idle');
});
