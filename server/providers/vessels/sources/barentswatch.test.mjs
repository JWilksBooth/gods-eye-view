import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BARENTSWATCH_ATTRIBUTION,
  barentsWatchEta,
  barentsWatchVesselReport,
  createBarentsWatchSource,
} from './barentswatch.js';
import { manualTimers, recordingFetch } from './testing.mjs';

const NOW = Date.parse('2026-12-18T22:10:30Z');
const CLIENT_ID = 'operator@example.org:poseidon';
const CLIENT_SECRET = 'fixture-secret-value';

// The `Full` model of `latest/combined`, as its published schema describes it.
const RECORD = {
  mmsi: 257493690,
  msgtime: '2026-12-18T22:10:05+00:00',
  latitude: 59.427735,
  longitude: 10.466496,
  courseOverGround: 187.4,
  speedOverGround: 11.2,
  trueHeading: 189,
  navigationalStatus: 0,
  rateOfTurn: 0,
  name: 'OSLOFJORD I',
  callSign: 'LGLN',
  imoNumber: 9914448,
  destination: 'NOOSL',
  eta: '12241530',
  draught: 22,
  shipLength: 35,
  shipWidth: 9,
  shipType: 60,
  dimensionA: 14,
  dimensionB: 21,
  dimensionC: 6,
  dimensionD: 3,
  positionFixingDeviceType: 1,
  reportClass: 'A',
  msgtimeStatic: '2026-12-18T22:06:00+00:00',
};

const isToken = (url) => url.startsWith('https://id.barentswatch.no/');
const tokenAnswer = (expiresIn = 3600, token = 'token-one') =>
  Response.json({
    access_token: token,
    expires_in: expiresIn,
    token_type: 'Bearer',
  });

function harness(respond) {
  const clock = { now: NOW };
  const reports = [];
  const { calls, fetchImpl } = recordingFetch(respond);
  const timers = manualTimers();
  const source = createBarentsWatchSource({
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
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

test('an arrival time reads from eight digits or an ISO date-time', () => {
  assert.equal(barentsWatchEta('12241530'), '12-24 15:30');
  assert.equal(barentsWatchEta('01020304'), '01-02 03:04');
  assert.equal(barentsWatchEta('2026-12-24T15:30:00Z'), '12-24 15:30');
  assert.equal(barentsWatchEta('2026-12-24T16:30:00+01:00'), '12-24 15:30');
  // '00002460' is how "not set" arrives.
  for (const value of [
    '00002460',
    '13011200',
    '12320000',
    '12242400',
    '12241560',
    '1224153',
    'soon',
    '2026-13-45T99:99:99Z',
    '',
    null,
    undefined,
  ])
    assert.equal(barentsWatchEta(value), '', String(value));
});

test('a combined record becomes a report in metres and knots', () => {
  assert.deepEqual(barentsWatchVesselReport(RECORD), {
    mmsi: 257493690,
    source: 'BarentsWatch',
    position: {
      lat: 59.427735,
      lon: 10.466496,
      speed: 11.2,
      course: 187.4,
      heading: 189,
      navStatus: 0,
      timeMs: Date.parse('2026-12-18T22:10:05Z'),
      aisClass: 'A',
    },
    static: {
      name: 'OSLOFJORD I',
      callsign: 'LGLN',
      imo: 9914448,
      type: 60,
      destination: 'NOOSL',
      length: 35,
      beam: 9,
      draught: 2.2,
      eta: '12-24 15:30',
    },
  });

  // Without a stated size the four reference distances give it.
  const measured = barentsWatchVesselReport({
    ...RECORD,
    shipLength: null,
    shipWidth: 0,
    draught: 0,
    reportClass: undefined,
    aisClass: 'B',
  });
  assert.equal(measured.static.length, 35);
  assert.equal(measured.static.beam, 9);
  assert.equal(measured.static.draught, null);
  assert.equal(measured.position.aisClass, 'B');

  assert.equal(barentsWatchVesselReport({ ...RECORD, msgtime: null }), null);
  assert.equal(barentsWatchVesselReport(null), null);
});

test('a poll asks for a token once, then for the last five minutes of vessels', async () => {
  const { source, calls, reports, clock, timers } = harness((url) =>
    isToken(url) ? tokenAnswer() : Response.json([RECORD]),
  );
  assert.equal(source.id, 'barentswatch');
  assert.equal(source.label, 'BarentsWatch');
  assert.equal(source.attribution, BARENTSWATCH_ATTRIBUTION);
  assert.match(BARENTSWATCH_ATTRIBUTION, /^Data delivered by BarentsWatch\./);

  source.start();
  assert.equal(calls.length, 0, 'start schedules, it does not fetch');
  assert.equal(timers.pending.length, 1);

  assert.equal(await source.step(), 60_000);

  const [token, data] = calls;
  assert.equal(token.url, 'https://id.barentswatch.no/connect/token');
  assert.equal(token.init.method, 'POST');
  assert.equal(
    token.init.headers['Content-Type'],
    'application/x-www-form-urlencoded',
  );
  assert.deepEqual(Object.fromEntries(new URLSearchParams(token.init.body)), {
    client_id: CLIENT_ID,
    client_secret: CLIENT_SECRET,
    scope: 'ais',
    grant_type: 'client_credentials',
  });
  assert.ok(
    token.init.body.includes('operator%40example.org%3Aposeidon'),
    'the client id is URL-encoded',
  );

  const asked = new URL(data.url);
  assert.equal(
    asked.origin + asked.pathname,
    'https://live.ais.barentswatch.no/live/v1/latest/combined',
  );
  assert.deepEqual(Object.fromEntries(asked.searchParams), {
    modelType: 'Full',
    modelFormat: 'Json',
    since: '2026-12-18T22:05:00.000Z',
  });
  assert.equal(data.init.headers.Authorization, 'Bearer token-one');
  assert.ok(!data.url.includes(CLIENT_SECRET));
  assert.equal(reports.length, 1);

  // The token is reused until shortly before it expires.
  clock.now = NOW + 54 * 60_000;
  await source.step();
  assert.equal(calls.filter((call) => isToken(call.url)).length, 1);
  clock.now = NOW + 55 * 60_000;
  await source.step();
  assert.equal(calls.filter((call) => isToken(call.url)).length, 2);

  const status = source.status();
  assert.equal(status.ok, true);
  assert.equal(status.count, 1);
  assert.equal(status.error, null);
  source.stop();
});

test('a token the data endpoint refuses is dropped and asked for again', async () => {
  let dataStatus = 401;
  const tokens = ['token-one', 'token-two'];
  const { source, calls } = harness((url) => {
    if (isToken(url)) return tokenAnswer(3600, tokens.shift());
    return dataStatus === 200
      ? Response.json([RECORD])
      : new Response('', { status: dataStatus });
  });
  source.start();

  assert.equal(await source.step(), 60_000);
  assert.equal(source.status().error, 'HTTP 401');
  assert.equal(source.status().ok, false);

  dataStatus = 200;
  assert.equal(await source.step(), 60_000);
  assert.deepEqual(
    calls.map((call) => (isToken(call.url) ? 'token' : 'data')),
    ['token', 'data', 'token', 'data'],
  );
  assert.equal(calls[3].init.headers.Authorization, 'Bearer token-two');
  assert.equal(source.status().ok, true);
  source.stop();
});

test('rejected credentials are reported without the secret and probed hourly', async () => {
  const { source, calls } = harness(
    () =>
      new Response(JSON.stringify({ error: 'invalid_client' }), {
        status: 400,
      }),
  );
  source.start();

  assert.equal(await source.step(), 3_600_000);

  assert.equal(calls.length, 1, 'no data request without a token');
  const status = source.status();
  assert.equal(
    status.error,
    'BarentsWatch rejected the client id or secret (HTTP 400)',
  );
  assert.equal(status.ok, false);
  assert.equal(status.nextAttemptAt, NOW + 3_600_000);
  assert.ok(!JSON.stringify(status).includes(CLIENT_SECRET));
  assert.ok(!JSON.stringify(status).includes(CLIENT_ID));
  source.stop();
});

test('a failing token endpoint or a refusal backs off like any other read', async () => {
  const answers = [
    new Response('', { status: 503 }),
    Response.json({ token_type: 'Bearer' }),
    tokenAnswer(),
    new Response('', { status: 429, headers: { 'Retry-After': '300' } }),
  ];
  const { source } = harness(() => answers.shift());
  source.start();

  assert.equal(await source.step(), 60_000);
  assert.equal(source.status().error, 'HTTP 503');
  assert.equal(await source.step(), 120_000);
  assert.equal(
    source.status().error,
    'BarentsWatch token answer had no access_token',
  );
  assert.equal(await source.step(), 300_000);
  assert.equal(source.status().error, 'rate limited (HTTP 429)');
  source.stop();
});

test('stopping aborts a poll in flight without counting it as a failure', async () => {
  const { source, timers } = harness(
    (_, init) =>
      new Promise((resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(init.signal.reason));
      }),
  );
  source.start();

  const inFlight = source.poll();
  source.stop();

  assert.equal((await inFlight).error, 'stopped');
  assert.equal(timers.pending.length, 0);
  assert.equal(source.status().failures, 0);
});
