import test from 'node:test';
import assert from 'node:assert/strict';

import { createFixGuard } from './common.js';
import {
  VESSEL_SOURCE_IDS,
  aisStreamSourceLine,
  combineVesselFeed,
  createVesselSources,
  parseFocusBbox,
  publicSourceLine,
  soonestAskAgain,
  unknownVesselSourceNames,
  vesselPlanLabel,
  vesselSourcePlan,
  vesselSourceUnconfigured,
} from './index.js';
import { encodeVesselTile, manualTimers, recordingFetch } from './testing.mjs';

const NOW = Date.parse('2026-12-18T22:10:30Z');
const SEA = { GEV_EDITION: 'poseidon' };
const BARENTSWATCH = {
  BARENTSWATCH_CLIENT_ID: 'operator@example.org:poseidon',
  BARENTSWATCH_CLIENT_SECRET: 'fixture-secret-value',
};
const NMEA = { AIS_NMEA_SOURCES: 'udp://0.0.0.0:10110' };

/** A status line with the fields `combineVesselFeed` reads. */
function line(id, overrides = {}) {
  return {
    id,
    label: vesselPlanLabel([id]),
    ok: false,
    state: 'failing',
    count: 0,
    error: null,
    lastAt: null,
    failures: 0,
    nextAttemptAt: null,
    ...overrides,
  };
}
const live = (id, count, lastAt = NOW) =>
  line(id, { ok: true, state: 'live', count, lastAt });

test('the default edition runs AISStream alone unless its operator lists sources', () => {
  assert.deepEqual(vesselSourcePlan({}), ['aisstream']);
  assert.deepEqual(vesselSourcePlan({ GEV_EDITION: 'osiris' }), ['aisstream']);
  assert.deepEqual(vesselSourcePlan({ GEV_EDITION: 'no-such-edition' }), [
    'aisstream',
  ]);
  // Settings for other sources do not switch them on by themselves.
  assert.deepEqual(vesselSourcePlan({ ...BARENTSWATCH, ...NMEA }), [
    'aisstream',
  ]);
  assert.deepEqual(vesselSourcePlan({ AIS_SOURCES: '  ' }), ['aisstream']);

  assert.deepEqual(vesselSourcePlan({ AIS_SOURCES: 'openwaters,aisstream' }), [
    'aisstream',
    'openwaters',
  ]);
});

test('the sea edition adds the keyless feeds, and the keyed ones when configured', () => {
  assert.deepEqual(vesselSourcePlan(SEA), [
    'aisstream',
    'openwaters',
    'digitraffic',
    'ferries',
  ]);
  assert.deepEqual(vesselSourcePlan({ GEV_EDITION: ' Poseidon ' }), [
    'aisstream',
    'openwaters',
    'digitraffic',
    'ferries',
  ]);
  assert.deepEqual(vesselSourcePlan({ ...SEA, ...NMEA }), [
    'aisstream',
    'openwaters',
    'digitraffic',
    'nmea',
    'ferries',
  ]);
  assert.deepEqual(vesselSourcePlan({ ...SEA, ...BARENTSWATCH }), [
    'aisstream',
    'openwaters',
    'digitraffic',
    'ferries',
    'barentswatch',
  ]);
  // Half a credential is not a credential.
  assert.deepEqual(
    vesselSourcePlan({ ...SEA, BARENTSWATCH_CLIENT_ID: 'only-an-id' }),
    ['aisstream', 'openwaters', 'digitraffic', 'ferries'],
  );
});

test('AIS_SOURCES is taken as written, in the canonical order', () => {
  assert.deepEqual(
    vesselSourcePlan({
      ...SEA,
      AIS_SOURCES: ' Ferries , OPENWATERS,openwaters',
    }),
    ['openwaters', 'ferries'],
  );
  assert.deepEqual(vesselSourcePlan({ ...SEA, AIS_SOURCES: 'nmea' }), ['nmea']);
  assert.deepEqual(
    vesselSourcePlan({ AIS_SOURCES: VESSEL_SOURCE_IDS.join(',') }),
    [...VESSEL_SOURCE_IDS],
  );

  // A name that is no source is dropped from the plan and reported.
  const typo = { ...SEA, AIS_SOURCES: 'openwater,digitraffic,none' };
  assert.deepEqual(vesselSourcePlan(typo), ['digitraffic']);
  assert.deepEqual(unknownVesselSourceNames(typo), ['openwater', 'none']);
  assert.deepEqual(unknownVesselSourceNames(SEA), []);
  assert.deepEqual(vesselSourcePlan({ AIS_SOURCES: 'none' }), []);
});

test('only the sources that need a setting can lack one', () => {
  assert.equal(vesselSourceUnconfigured('openwaters', {}), '');
  assert.equal(vesselSourceUnconfigured('digitraffic', {}), '');
  assert.equal(vesselSourceUnconfigured('ferries', {}), '');
  assert.equal(
    vesselSourceUnconfigured('aisstream', {}),
    'AISSTREAM_API_KEY is not set',
  );
  assert.equal(
    vesselSourceUnconfigured('aisstream', { AISSTREAM_API_KEY: 'k' }),
    '',
  );
  assert.equal(
    vesselSourceUnconfigured('nmea', { AIS_NMEA_SOURCES: ' ' }),
    'AIS_NMEA_SOURCES is not set',
  );
  assert.equal(vesselSourceUnconfigured('nmea', NMEA), '');
  assert.equal(
    vesselSourceUnconfigured('barentswatch', {
      BARENTSWATCH_CLIENT_SECRET: 's',
    }),
    'BARENTSWATCH_CLIENT_ID and BARENTSWATCH_CLIENT_SECRET are not set',
  );
  assert.equal(vesselSourceUnconfigured('barentswatch', BARENTSWATCH), '');
});

test('a plan builds every source but AISStream, each with the same contract', () => {
  const timers = manualTimers();
  const sources = createVesselSources([...VESSEL_SOURCE_IDS], {
    env: { ...BARENTSWATCH, AIS_NMEA_SOURCES: '' },
    timers,
    now: () => NOW,
    fetchImpl: async () => Response.json({}),
    ingest: () => true,
  });

  assert.deepEqual(
    sources.map((source) => source.id),
    ['openwaters', 'digitraffic', 'nmea', 'ferries', 'barentswatch'],
  );
  for (const source of sources) {
    assert.equal(typeof source.label, 'string');
    assert.equal(typeof source.attribution, 'string');
    assert.equal(typeof source.start, 'function');
    assert.equal(typeof source.stop, 'function');
    const status = source.status();
    assert.equal(status.id, source.id);
    assert.equal(status.label, source.label);
    assert.equal(status.ok, false);
  }
  assert.deepEqual(
    sources.map((source) => source.label),
    ['Open Waters', 'Digitraffic', 'NMEA receiver', 'Ferries', 'BarentsWatch'],
  );

  // A planned source without its settings only says why it is not running.
  const nmea = sources[2];
  nmea.start();
  assert.deepEqual(nmea.status(), {
    id: 'nmea',
    label: 'NMEA receiver',
    ok: false,
    state: 'unconfigured',
    count: 0,
    error: 'AIS_NMEA_SOURCES is not set',
    lastAt: null,
    failures: 0,
    nextAttemptAt: null,
  });
  nmea.stop();
  assert.equal(timers.pending.length, 0, 'building a source starts nothing');
  assert.deepEqual(createVesselSources(['aisstream']), []);
});

test('exact feeds mark the fix guard, and Open Waters is handed the contact and the focus', async () => {
  const guard = createFixGuard({ now: () => NOW });
  const stored = [];
  const { calls, fetchImpl } = recordingFetch((url) => {
    if (url.includes('/tiles/'))
      return new Response(
        encodeVesselTile([
          {
            x: 10,
            y: 10,
            properties: { mmsi: 212409000, kind: 'vessel', age_s: 5 },
          },
        ]),
      );
    if (url.includes('openwaters'))
      return Response.json({ type: 'FeatureCollection', features: [] });
    if (url.endsWith('/vessels')) return Response.json([]);
    return Response.json({
      features: [
        {
          geometry: { coordinates: [24.5, 65.6] },
          properties: { mmsi: 212409000, timestampExternal: NOW - 1_000 },
        },
      ],
    });
  });
  const [openWaters, digitraffic] = createVesselSources(
    ['openwaters', 'digitraffic'],
    {
      env: { AIS_CONTACT: 'https://example.org/poseidon' },
      focus: () => ({ west: 103.6, south: 1.1, east: 104.1, north: 1.4 }),
      guard,
      fetchImpl,
      timers: manualTimers(),
      now: () => NOW,
      ingest: (report) => {
        stored.push(report);
        return true;
      },
    },
  );

  // Before any exact feed spoke, the tile places the vessel.
  await openWaters.pollTile();
  assert.ok(stored[0].position);
  assert.equal(guard.holdsExact(212409000), false);

  await digitraffic.pollLocations();
  assert.equal(guard.holdsExact(212409000), true);

  // From then on the tile adds nothing to where it is.
  await openWaters.pollTile();
  assert.equal(stored.at(-1).mmsi, 212409000);
  assert.equal(stored.at(-1).position, undefined);

  await openWaters.pollFocus();
  const area = calls.at(-1);
  assert.equal(
    area.url,
    'https://ais.openwaters.io/v1/vessels?bbox=1.1,103.6,1.4,104.1&max_age=30m',
  );
  assert.equal(
    area.init.headers['User-Agent'],
    'poseidon-marine/1.0 (https://example.org/poseidon)',
  );
  assert.equal(
    calls.find((call) => call.url.includes('digitraffic')).init.headers[
      'User-Agent'
    ],
    'poseidon-marine/1.0',
    'the contact goes to Open Waters only',
  );
});

test("AISStream's snapshot reads as a status line", () => {
  const feed = {
    status: 'live',
    error: null,
    lastMessageAt: NOW - 500,
    reconnectAttempt: 0,
    nextAttemptAt: null,
  };
  assert.deepEqual(aisStreamSourceLine(feed, true), {
    id: 'aisstream',
    label: 'AISStream',
    ok: true,
    state: 'live',
    error: null,
    lastAt: NOW - 500,
    failures: 0,
    nextAttemptAt: null,
    attribution: 'AISStream (aisstream.io)',
  });

  const states = (status, hasKey = true) =>
    aisStreamSourceLine({ ...feed, status }, hasKey).state;
  assert.equal(states('idle'), 'connecting');
  assert.equal(states('connecting'), 'connecting');
  for (const status of ['stale', 'reconnecting', 'down', 'auth-failed'])
    assert.equal(states(status), 'failing');
  assert.equal(states('missing-key', false), 'unconfigured');

  const failing = aisStreamSourceLine(
    {
      status: 'reconnecting',
      error: 'socket closed',
      lastMessageAt: null,
      reconnectAttempt: 3,
      nextAttemptAt: NOW + 60_000,
    },
    true,
  );
  assert.equal(failing.ok, false);
  assert.equal(failing.error, 'socket closed');
  assert.equal(failing.failures, 3);
  assert.equal(failing.nextAttemptAt, NOW + 60_000);
});

test('a published line leaves out what it has nothing to say about', () => {
  assert.deepEqual(
    publicSourceLine({
      id: 'openwaters',
      label: 'Open Waters',
      ok: true,
      state: 'live',
      count: 0,
      error: null,
      lastAt: NOW,
      failures: 0,
      nextAttemptAt: null,
      attribution: '',
      tilesFailed: 0,
      extra: undefined,
    }),
    {
      id: 'openwaters',
      label: 'Open Waters',
      ok: true,
      state: 'live',
      count: 0,
      lastAt: NOW,
      tilesFailed: 0,
    },
  );
  assert.equal(publicSourceLine(line('ferries', { failures: 2 })).failures, 2);
  assert.equal(publicSourceLine(line('ferries')).ok, false);
});

test('the feed is live while any source delivers, and is named for those that do', () => {
  const feed = combineVesselFeed(
    [
      line('aisstream', {
        state: 'failing',
        error: 'AISStream rejected the API key (HTTP 401)',
        failures: 4,
        nextAttemptAt: NOW + 3_600_000,
      }),
      live('openwaters', 13_000, NOW - 1_000),
      live('digitraffic', 510, NOW - 40_000),
      live('ferries', 0, NOW - 5_000),
      line('barentswatch', { state: 'unconfigured', error: 'not set' }),
    ],
    NOW,
  );

  assert.deepEqual(feed, {
    httpStatus: 200,
    status: 'live',
    source: 'Open Waters · Digitraffic',
    error: null,
    lastMessageAt: NOW - 1_000,
    silentForMs: 1_000,
    reconnectAttempt: 0,
    nextAttemptAt: null,
  });

  // AISStream has no count; live, it is named with the rest.
  assert.equal(
    combineVesselFeed(
      [{ ...live('aisstream'), count: undefined }, live('openwaters', 12)],
      NOW,
    ).source,
    'AISStream · Open Waters',
  );
  // A feed that answered with no vessels is named only when it is all there is.
  assert.equal(
    combineVesselFeed([live('ferries', 0), line('openwaters')], NOW).source,
    'Ferries',
  );
});

test('the feed is connecting until a source has answered for the first time', () => {
  const feed = combineVesselFeed(
    [
      line('openwaters', { state: 'connecting' }),
      line('digitraffic', {
        error: 'HTTP 502',
        failures: 1,
        nextAttemptAt: NOW + 60_000,
      }),
      line('nmea', { state: 'idle' }),
    ],
    NOW,
  );

  assert.equal(feed.httpStatus, 200);
  assert.equal(feed.status, 'connecting');
  assert.equal(feed.source, 'Open Waters · Digitraffic · NMEA receiver');
  assert.equal(feed.error, 'Digitraffic: HTTP 502');
  assert.equal(feed.lastMessageAt, null);
  assert.equal(feed.silentForMs, null);
  assert.equal(feed.reconnectAttempt, 1);
  assert.equal(feed.nextAttemptAt, NOW + 60_000);
});

test('the feed is stale once sources that delivered have all gone quiet, and down if none ever did', () => {
  const stale = combineVesselFeed(
    [
      line('openwaters', {
        lastAt: NOW - 400_000,
        error: 'rate limited (HTTP 429)',
        failures: 2,
        nextAttemptAt: NOW + 900_000,
      }),
      line('digitraffic', {
        lastAt: NOW - 300_000,
        error: 'timed out',
        failures: 5,
        nextAttemptAt: NOW + 120_000,
      }),
    ],
    NOW,
  );
  assert.equal(stale.httpStatus, 200);
  assert.equal(stale.status, 'stale');
  assert.equal(stale.source, 'Open Waters · Digitraffic');
  assert.equal(
    stale.error,
    'Open Waters: rate limited (HTTP 429); Digitraffic: timed out',
  );
  assert.equal(stale.lastMessageAt, NOW - 300_000);
  assert.equal(stale.silentForMs, 300_000);
  assert.equal(stale.reconnectAttempt, 5);
  assert.equal(stale.nextAttemptAt, NOW + 120_000, 'the soonest retry');

  const down = combineVesselFeed(
    [line('ferries', { error: 'fetch failed (ENOTFOUND)', failures: 3 })],
    NOW,
  );
  assert.equal(down.status, 'down');
  assert.equal(down.error, 'Ferries: fetch failed (ENOTFOUND)');
  assert.equal(down.reconnectAttempt, 3);

  const long = combineVesselFeed(
    [line('ferries', { error: 'x'.repeat(1_000) })],
    NOW,
  );
  assert.equal(long.error.length, 300);
});

test('with no source able to run the answer is a 503 that says what is missing', () => {
  const feed = combineVesselFeed(
    [
      line('nmea', {
        state: 'unconfigured',
        error: 'AIS_NMEA_SOURCES is not set',
      }),
    ],
    NOW,
  );
  assert.equal(feed.httpStatus, 503);
  assert.equal(feed.status, 'down');
  assert.equal(feed.source, 'NMEA receiver');
  assert.equal(feed.error, 'NMEA receiver: AIS_NMEA_SOURCES is not set');

  const empty = combineVesselFeed([], NOW);
  assert.equal(empty.httpStatus, 503);
  assert.equal(empty.status, 'down');
  assert.equal(empty.source, '');
  assert.equal(empty.error, 'No vessel source is configured');
});

test('a page is asked back for the soonest thing on its way', () => {
  const live = { state: 'live' };
  assert.equal(soonestAskAgain([]), null);
  assert.equal(soonestAskAgain([live, { ...live, askAgainMs: null }]), null);
  assert.equal(
    soonestAskAgain([
      { ...live, askAgainMs: 12_000 },
      { ...live, askAgainMs: 1_500 },
    ]),
    1_500,
  );
  assert.equal(soonestAskAgain([{ ...live, askAgainMs: 0 }]), null);

  // Just started, and one has yet to answer.
  const opening = [{ state: 'connecting' }, { ...live, askAgainMs: 6_000 }];
  assert.equal(soonestAskAgain(opening, { startedAgoMs: 0 }), 2_000);
  assert.equal(soonestAskAgain(opening, { startedAgoMs: 29_999 }), 2_000);
  // A receiver that never says anything must not keep the page asking.
  assert.equal(soonestAskAgain(opening, { startedAgoMs: 30_000 }), 6_000);
  assert.equal(soonestAskAgain([{ state: 'connecting' }]), null);
  // One that cannot run, or failed, is not about to answer.
  for (const state of ['unconfigured', 'failing', 'idle'])
    assert.equal(soonestAskAgain([{ state }], { startedAgoMs: 0 }), null);
});

test('a plan label joins its sources', () => {
  assert.equal(vesselPlanLabel(['aisstream']), 'AISStream');
  assert.equal(
    vesselPlanLabel(['aisstream', 'openwaters', 'digitraffic', 'ferries']),
    'AISStream · Open Waters · Digitraffic · Ferries',
  );
  assert.equal(vesselPlanLabel([]), '');
});

test('a focus box is four plain numbers, in range and in order', () => {
  assert.deepEqual(parseFocusBbox('10,59,11,60'), {
    west: 10,
    south: 59,
    east: 11,
    north: 60,
  });
  assert.deepEqual(parseFocusBbox(' -1.8 , 50.5 , -0.8 , 51 '), {
    west: -1.8,
    south: 50.5,
    east: -0.8,
    north: 51,
  });
  assert.deepEqual(parseFocusBbox('-180,-90,180,90'), {
    west: -180,
    south: -90,
    east: 180,
    north: 90,
  });

  for (const text of [
    null,
    undefined,
    '',
    '10,59,11',
    '10,59,11,60,61',
    '11,59,10,60',
    '10,60,11,59',
    '10,59,10,60',
    '10,59,11,59',
    '-181,59,11,60',
    '10,59,181,60',
    '10,-91,11,60',
    '10,59,11,91',
    // Across the antimeridian: not guessed at.
    '170,-10,-170,10',
    '10,59,11,sixty',
    '10,59,11,',
    '1e1,59,11,60',
    '0x0a,59,11,60',
    '10,59,11,Infinity',
    '10;59;11;60',
  ])
    assert.equal(parseFocusBbox(text), null, String(text));
});

test('the area a page polls for becomes a focus box', async () => {
  const { focusBoxAround } = await import('./index.js');
  // 111.32 km is one degree of latitude; longitude widens with latitude.
  assert.deepEqual(focusBoxAround(0, 10, 111.32), {
    west: 9,
    south: -1,
    east: 11,
    north: 1,
  });
  const north = focusBoxAround(60, 10, 111.32);
  assert.equal(north.south, 59);
  assert.equal(north.north, 61);
  assert.ok(north.east - north.west > 3.9 && north.east - north.west < 4.1);
  // Near a pole the box stops at the pole.
  assert.equal(focusBoxAround(89.9, 0, 50).north, 90);
  // Not a plain area on one side of the antimeridian: no box.
  for (const [lat, lon, radiusKm] of [
    [0, 179.9, 100],
    [0, -179.9, 100],
    [91, 0, 10],
    [0, 181, 10],
    [0, 0, 0],
    [0, 0, -5],
    [0, 0, 5000],
    [Number.NaN, 0, 10],
    [0, 0, Number.POSITIVE_INFINITY],
  ])
    assert.equal(focusBoxAround(lat, lon, radiusKm), null, `${lat},${lon}`);
});
