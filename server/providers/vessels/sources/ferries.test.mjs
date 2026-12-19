import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createFerriesSource,
  enturVesselReport,
  shipMmsi,
  wsfTimeMs,
  wsfVesselReport,
} from './ferries.js';
import { manualTimers, recordingFetch } from './testing.mjs';

const NOW = Date.parse('2026-12-18T22:35:42Z');

// Records in each feed's own shape. The first one's vessel and terminal
// names and its position are stand-ins.
const WSF_VESSEL = {
  VesselID: 2,
  VesselName: 'Kestrel',
  Mmsi: 366709770,
  DepartingTerminalName: 'North Terminal',
  ArrivingTerminalName: 'South Terminal',
  Latitude: 48.25,
  Longitude: -123.6,
  Speed: 14.4,
  Heading: 88,
  InService: true,
  AtDock: false,
  Eta: '/Date(1797633780000-0800)/',
  TimeStamp: '/Date(1797633324000-0800)/',
};
const ENTUR_VEHICLE = {
  vehicleId: '257022700',
  lastUpdated: '2026-12-18T22:35:06.337Z',
  bearing: 266.0,
  location: { latitude: 66.83110833333333, longitude: 13.556141666666667 },
};
const ENTUR_FLEET_NUMBER = { ...ENTUR_VEHICLE, vehicleId: '3510396490' };

const isWsf = (url) => url.includes('wsdot.wa.gov');
const enturAnswer = (vehicles) => Response.json({ data: { vehicles } });

function harness(respond) {
  const clock = { now: NOW };
  const reports = [];
  const { calls, fetchImpl } = recordingFetch(respond);
  const timers = manualTimers();
  const source = createFerriesSource({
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

test('only a ship station number counts as an MMSI', () => {
  assert.equal(shipMmsi(366709770), 366709770);
  assert.equal(shipMmsi(' 257022700 '), 257022700);
  for (const value of [
    '3510396490',
    'SKY:Vehicle:123_4567',
    111234567,
    970012345,
    36670977,
    '',
    null,
    undefined,
    366709770.5,
  ])
    assert.equal(shipMmsi(value), null, String(value));
});

test('a Washington State Ferries time is epoch milliseconds, whatever its zone suffix', () => {
  assert.equal(wsfTimeMs('/Date(1797633324000-0800)/'), 1797633324000);
  assert.equal(wsfTimeMs('/Date(1797633324000+0100)/'), 1797633324000);
  assert.equal(wsfTimeMs('/Date(1797633324000)/'), 1797633324000);
  for (const value of [null, undefined, '', '2026-12-18T22:35:24Z', '/Date()/'])
    assert.equal(wsfTimeMs(value), null);
});

test('a Washington State Ferries vessel becomes a report', () => {
  assert.deepEqual(wsfVesselReport(WSF_VESSEL), {
    mmsi: 366709770,
    source: 'Washington State Ferries',
    position: {
      lat: 48.25,
      lon: -123.6,
      speed: 14.4,
      course: null,
      heading: 88,
      navStatus: null,
      timeMs: 1797633324000,
    },
    static: {
      name: 'Kestrel',
      type: 60,
      destination: 'South Terminal',
      eta: '12-18 22:43',
    },
  });

  // At the dock there is no next terminal and no arrival time.
  const docked = wsfVesselReport({
    ...WSF_VESSEL,
    ArrivingTerminalName: null,
    Eta: null,
  });
  assert.equal(docked.static.destination, null);
  assert.equal(docked.static.eta, '');

  assert.equal(wsfVesselReport({ ...WSF_VESSEL, Mmsi: null }), null);
  assert.equal(wsfVesselReport({ ...WSF_VESSEL, TimeStamp: null }), null);
  assert.equal(wsfVesselReport(null), null);
});

test('an Entur ferry becomes a report only when its id is an MMSI', () => {
  assert.deepEqual(enturVesselReport(ENTUR_VEHICLE), {
    mmsi: 257022700,
    source: 'Entur',
    position: {
      lat: 66.83110833333333,
      lon: 13.556141666666667,
      speed: null,
      course: null,
      heading: 266,
      navStatus: null,
      timeMs: Date.parse('2026-12-18T22:35:06.337Z'),
    },
    static: { type: 60 },
  });
  assert.equal(enturVesselReport(ENTUR_FLEET_NUMBER), null);
  assert.equal(
    enturVesselReport({ ...ENTUR_VEHICLE, lastUpdated: 'soon' }),
    null,
  );
  assert.equal(enturVesselReport(null), null);
});

test('each feed is asked in its own way, as a named application', async () => {
  const { source, calls, reports } = harness((url) =>
    isWsf(url)
      ? Response.json([WSF_VESSEL, { ...WSF_VESSEL, Mmsi: 0 }])
      : enturAnswer([ENTUR_VEHICLE, ENTUR_FLEET_NUMBER]),
  );
  assert.equal(source.id, 'ferries');
  assert.equal(source.label, 'Ferries');
  assert.equal(source.attribution, 'Washington State Ferries (WSDOT); Entur');

  assert.deepEqual(await source.pollFeed('wsf'), {
    ok: true,
    vessels: 1,
    skipped: 1,
    outdated: 0,
  });
  assert.deepEqual(await source.pollFeed('entur'), {
    ok: true,
    vessels: 1,
    skipped: 1,
    outdated: 0,
  });

  const [wsf, entur] = calls;
  assert.equal(
    wsf.url,
    'https://www.wsdot.wa.gov/Ferries/API/Vessels/rest/vessellocations',
  );
  assert.equal(wsf.init.method, 'GET');
  assert.deepEqual(wsf.init.headers, {
    'User-Agent': 'poseidon-marine/1.0',
    'Accept-Encoding': 'gzip',
  });
  assert.equal(entur.url, 'https://api.entur.io/realtime/v2/vehicles/graphql');
  assert.equal(entur.init.method, 'POST');
  assert.deepEqual(entur.init.headers, {
    'User-Agent': 'poseidon-marine/1.0',
    'Accept-Encoding': 'gzip',
    'Content-Type': 'application/json',
    'ET-Client-Name': 'poseidon-marine',
  });
  assert.match(JSON.parse(entur.init.body).query, /vehicles\(mode: FERRY\)/);
  assert.deepEqual(
    reports.map((report) => report.mmsi),
    [366709770, 257022700],
  );
  assert.deepEqual(await source.pollFeed('nowhere'), {
    ok: false,
    error: 'unknown ferry feed: nowhere',
  });
});

test('a turn asks every feed, and none again within the minute', async () => {
  const { source, calls, clock, timers } = harness((url) =>
    isWsf(url) ? Response.json([WSF_VESSEL]) : enturAnswer([ENTUR_VEHICLE]),
  );
  source.start();
  assert.equal(calls.length, 0, 'start schedules, it does not fetch');
  assert.equal(timers.pending.length, 1);
  assert.equal(source.status().state, 'connecting');

  assert.equal(await source.step(), 60_000);
  assert.equal(calls.length, 2);

  clock.now = NOW + 30_000;
  assert.equal(await source.step(), 30_000);
  assert.equal(calls.length, 2, 'nothing is asked twice inside a minute');

  clock.now = NOW + 60_000;
  await source.step();
  assert.equal(calls.length, 4);

  const status = source.status();
  assert.equal(status.ok, true);
  assert.equal(status.state, 'live');
  assert.equal(status.count, 2);
  assert.equal(status.error, null);
  assert.equal(status.lastAt, NOW + 60_000);
  assert.deepEqual(status.feeds, [
    {
      id: 'wsf',
      label: 'Washington State Ferries',
      ok: true,
      count: 1,
      error: null,
    },
    { id: 'entur', label: 'Entur', ok: true, count: 1, error: null },
  ]);
  source.stop();
  assert.equal(source.status().state, 'idle');
});

test('a ferry whose last position is too old to show is stored but not counted', async () => {
  // Out of service for three weeks, and still in the operator's list.
  const laidUp = {
    ...WSF_VESSEL,
    VesselName: 'Heron',
    Mmsi: 366772780,
    TimeStamp: `/Date(${NOW - 21 * 24 * 3_600_000}-0800)/`,
  };
  const justInside = {
    ...WSF_VESSEL,
    Mmsi: 366772990,
    TimeStamp: `/Date(${NOW - 30 * 60_000}-0800)/`,
  };
  const { source, reports } = harness((url) =>
    isWsf(url)
      ? Response.json([WSF_VESSEL, laidUp, justInside])
      : enturAnswer([]),
  );
  source.start();

  assert.deepEqual(await source.pollFeed('wsf'), {
    ok: true,
    vessels: 2,
    skipped: 0,
    outdated: 1,
  });
  assert.equal(reports.length, 3, 'its name is still worth keeping');
  assert.equal(source.status().count, 2);
  source.stop();
});

test('one feed failing leaves the other delivering, and is named', async () => {
  const { source, calls, clock } = harness((url) =>
    isWsf(url)
      ? new Response('', { status: 401 })
      : enturAnswer([ENTUR_VEHICLE]),
  );
  source.start();

  assert.equal(await source.step(), 60_000);
  const status = source.status();
  assert.equal(status.ok, true);
  assert.equal(status.count, 1);
  assert.equal(status.error, 'Washington State Ferries: HTTP 401');
  assert.equal(status.failures, 1);
  assert.equal(status.nextAttemptAt, NOW + 60_000);
  assert.equal(status.feeds[0].ok, false);
  assert.equal(status.feeds[1].ok, true);

  // The failing feed backs off on its own; the good one keeps its minute.
  clock.now = NOW + 60_000;
  assert.equal(await source.step(), 60_000);
  clock.now = NOW + 120_000;
  await source.step();
  assert.equal(calls.filter((call) => isWsf(call.url)).length, 2);
  assert.equal(calls.filter((call) => !isWsf(call.url)).length, 3);
  source.stop();
});

test('a GraphQL answer without vehicles is a failure, not an empty sea', async () => {
  const { source } = harness((url) =>
    isWsf(url)
      ? Response.json([])
      : Response.json({ errors: [{ message: 'Unknown field' }] }),
  );
  source.start();

  assert.deepEqual(await source.pollFeed('entur'), {
    ok: false,
    error: 'Unknown field',
  });
  assert.deepEqual(await source.pollFeed('wsf'), {
    ok: true,
    vessels: 0,
    skipped: 0,
    outdated: 0,
  });
  const status = source.status();
  assert.equal(status.ok, true, 'the list feed answered');
  assert.equal(status.count, 0);
  assert.equal(status.error, 'Entur: Unknown field');
  source.stop();
});

test('a refused feed waits as long as the server asks', async () => {
  const { source, clock, calls } = harness((url) =>
    isWsf(url)
      ? new Response('', { status: 429, headers: { 'Retry-After': '900' } })
      : enturAnswer([]),
  );
  source.start();

  await source.step();
  assert.equal(source.status().nextAttemptAt, NOW + 900_000);
  clock.now = NOW + 899_000;
  await source.step();
  assert.equal(calls.filter((call) => isWsf(call.url)).length, 1);
  clock.now = NOW + 900_000;
  await source.step();
  assert.equal(calls.filter((call) => isWsf(call.url)).length, 2);
  source.stop();
});
