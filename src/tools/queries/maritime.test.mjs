import assert from 'node:assert/strict';
import test from 'node:test';
import { composeCatalog, coreTools } from '../index.js';
import { LiveSourceError } from '../../sources/live/contract.js';
import { createVesselSource } from '../../sources/live/standalone.js';
import { AISSTREAM_CACHE_MAX } from '../../../server/providers/vessels/ais-store.js';

const vessel = (id, latitude, longitude, extra = {}) => ({
  id,
  reference: id,
  latitude,
  longitude,
  name: `SHIP ${id}`,
  imo: '',
  type: 'Cargo',
  destination: '',
  speedMps: 6.17,
  courseDeg: 181.2,
  headingDeg: 180,
  observedAtMs: Date.UTC(2026, 0, 1),
  altitudeDatum: 'sea-surface',
  ...extra,
});
const records = [
  vessel('366999712', 37.81, -122.41, {
    name: 'GOLDEN BEAR',
    imo: '9123456',
    type: 'Passenger',
  }),
  vessel('538001234', 37.75, -122.3, {
    name: 'PACIFIC TRADER',
    imo: 'IMO7654321',
    type: 'Tanker',
    destination: 'OAKLAND',
  }),
  vessel('235000001', 51.5, 1.5),
];
const vessels = (extra = {}) => ({
  async getSnapshot() {
    return {
      records,
      source: 'AISStream',
      coverage: 'received AIS positions',
      observedAtMs: Date.UTC(2026, 0, 1),
      freshness: 'current',
      ...extra,
    };
  },
  async getTrack(mmsi) {
    return {
      records: [
        {
          latitude: 37.8,
          longitude: -122.4,
          observedAtMs: Date.UTC(2026, 0, 1, 1),
        },
        {
          latitude: 37.7,
          longitude: -122.5,
          observedAtMs: Date.UTC(2026, 0, 1, 0),
        },
        { latitude: 37.6, longitude: -122.6, observedAtMs: null },
      ].filter(() => mmsi === '366999712'),
      complete: false,
    };
  },
});
const bay = { lat: 37.78, lon: -122.4, radius_km: 20 };

test('vessels in an area are nearest first and filterable by type', async () => {
  const catalog = composeCatalog({
    tools: coreTools,
    services: { vessels: vessels() },
  });
  const all = await catalog.call('vessels_in_area', { area: bay });
  assert.equal(all.summary, '2 vessels in 20 km around 37.780, -122.400.');
  assert.deepEqual(
    all.data.rows.map((row) => row.mmsi),
    ['366999712', '538001234'],
  );
  assert.deepEqual(all.data.rows[0], {
    mmsi: '366999712',
    name: 'GOLDEN BEAR',
    imo: '9123456',
    type: 'Passenger',
    category: 'passenger',
    destination: null,
    lat: 37.81,
    lon: -122.41,
    speed_mps: 6.2,
    course_deg: 181,
    heading_deg: 180,
    // A source that sends none of the AIS detail: unknown is null.
    nav_status: null,
    callsign: null,
    length_m: null,
    beam_m: null,
    draught_m: null,
    eta: null,
    ais_class: null,
    observed_at: '2026-01-01T00:00:00.000Z',
    distance_km: 3.4,
  });
  assert.equal(all.data.source, 'AISStream');
  const tankers = await catalog.call('vessels_in_area', {
    area: bay,
    type: 'tanker',
  });
  assert.equal(
    tankers.summary,
    '1 tanker vessel in 20 km around 37.780, -122.400.',
  );
  const stale = composeCatalog({
    tools: coreTools,
    services: { vessels: vessels({ freshness: 'stale' }) },
  });
  assert.match(
    (await stale.call('vessels_in_area', { area: bay })).summary,
    /\(data may be stale\)\.$/,
  );
});

test('a feed that has only just started says so, not that there are no ships', async () => {
  const note =
    ' The ship feed is still connecting and holds no positions yet: ask ' +
    'again in a few seconds.';
  for (const transportStatus of ['connecting', 'idle']) {
    const starting = composeCatalog({
      tools: coreTools,
      services: {
        vessels: vessels({
          records: [],
          observedAtMs: null,
          freshness: 'stale',
          transportStatus,
          reconnectAttempt: 0,
        }),
      },
    });
    const none = await starting.call('vessels_in_area', { area: bay });
    assert.equal(
      none.summary,
      `0 vessels in 20 km around 37.780, -122.400.${note}`,
    );
    assert.equal(none.data.still_arriving, true);
    assert.equal(
      (await starting.call('find_vessel', { name: 'bear' })).summary,
      `No vessel with name bear is currently reported.${note}`,
    );
  }
  // A feed that is running and has heard nothing is simply quiet.
  const quiet = composeCatalog({
    tools: coreTools,
    services: { vessels: vessels({ records: [], freshness: 'current' }) },
  });
  assert.equal(
    (await quiet.call('vessels_in_area', { area: bay })).summary,
    '0 vessels in 20 km around 37.780, -122.400.',
  );
});

test('a feed that has failed is stale, not starting', async () => {
  for (const state of [
    { transportStatus: 'down', reconnectAttempt: 4 },
    { transportStatus: 'stale', reconnectAttempt: 0 },
    { transportStatus: 'auth-failed', reconnectAttempt: 1 },
    { transportStatus: 'connecting', reconnectAttempt: 2 },
  ]) {
    const dead = composeCatalog({
      tools: coreTools,
      services: {
        vessels: vessels({
          records: [],
          observedAtMs: null,
          freshness: 'stale',
          ...state,
        }),
      },
    });
    const none = await dead.call('vessels_in_area', { area: bay });
    assert.equal(
      none.summary,
      '0 vessels in 20 km around 37.780, -122.400 (data may be stale).',
      state.transportStatus,
    );
    assert.equal(none.data.total, 0);
    assert.equal('still_arriving' in none.data, false);
    const named = await dead.call('find_vessel', { name: 'bear' });
    assert.equal(
      named.summary,
      'No vessel with name bear is currently reported.',
    );
    assert.equal(named.data.total, 0);
  }
});

test('vessels are found by exactly one identifier', async () => {
  const catalog = composeCatalog({
    tools: coreTools,
    services: { vessels: vessels() },
  });
  assert.deepEqual(
    (await catalog.call('find_vessel', { mmsi: '366999712' })).data.rows.map(
      (row) => row.name,
    ),
    ['GOLDEN BEAR'],
  );
  assert.deepEqual(
    (await catalog.call('find_vessel', { imo: '7654321' })).data.rows.map(
      (row) => row.mmsi,
    ),
    ['538001234'],
  );
  const byName = await catalog.call('find_vessel', { name: 'trader' });
  assert.equal(byName.summary, 'Found 1 vessel with name trader.');
  assert.equal(
    (await catalog.call('find_vessel', { mmsi: '99999' })).summary,
    'No vessel with mmsi 99999 is currently reported.',
  );
  await assert.rejects(
    catalog.call('find_vessel', { mmsi: '366999712', name: 'xy' }),
    /exactly one/,
  );
  await assert.rejects(
    catalog.call('find_vessel', { mmsi: 'abc' }),
    /must match/,
  );
});

test('vessel tracks are ordered and drop untimed positions', async () => {
  const catalog = composeCatalog({
    tools: coreTools,
    services: { vessels: vessels() },
  });
  const track = await catalog.call('get_vessel_track', { mmsi: '366999712' });
  assert.equal(
    track.summary,
    '2 positions for 366999712 from 2026-01-01T00:00:00.000Z to 2026-01-01T01:00:00.000Z.',
  );
  assert.deepEqual(
    track.data.points.map((point) => point.lat),
    [37.7, 37.8],
  );
  assert.equal(
    (await catalog.call('get_vessel_track', { mmsi: '235000001' })).summary,
    'No recent track is available for 235000001.',
  );
});

test('a missing AIS key surfaces as an unavailable feed', async () => {
  const keyless = {
    getSnapshot: async () => {
      throw new LiveSourceError('unavailable', 'AISSTREAM_API_KEY not set');
    },
  };
  const catalog = composeCatalog({
    tools: coreTools,
    services: { vessels: keyless },
  });
  await assert.rejects(
    catalog.call('vessels_in_area', { area: bay }),
    (error) =>
      error.code === 'unavailable' &&
      error.message === 'AISSTREAM_API_KEY not set',
  );
});

test('vessel searches ask for every vessel the server retains', async () => {
  const requested = [];
  const source = createVesselSource({
    origin: () => 'http://localhost',
    fetchImpl: async (url) => {
      requested.push(new URL(url).searchParams.get('maxRows'));
      return Response.json({ rows: [], source: 'AISStream', status: 'live' });
    },
  });
  const catalog = composeCatalog({
    tools: coreTools,
    services: { vessels: source },
  });
  await catalog.call('find_vessel', { mmsi: '366999712' });
  await catalog.call('vessels_in_area', { area: bay });
  assert.equal(requested.length, 2);
  for (const maxRows of requested)
    assert.ok(Number(maxRows) >= AISSTREAM_CACHE_MAX, maxRows);
});

test('an area search names its area to the server; a vessel lookup asks for every vessel', async () => {
  const requested = [];
  const source = createVesselSource({
    origin: () => 'http://localhost',
    fetchImpl: async (url) => {
      requested.push(new URL(url).searchParams);
      return Response.json({ rows: [], source: 'AISStream', status: 'live' });
    },
  });
  const catalog = composeCatalog({
    tools: coreTools,
    services: { vessels: source },
  });
  await catalog.call('vessels_in_area', { area: bay });
  await catalog.call('find_vessel', { mmsi: '366999712' });
  const [area, lookup] = requested;
  assert.equal(area.get('lat'), '37.78000');
  assert.equal(area.get('lon'), '-122.40000');
  assert.equal(area.get('radius_km'), '20.0');
  assert.equal(lookup.has('lat'), false);
  assert.equal(lookup.has('radius_km'), false);
});

test('AIS type 0 (not available) is counted as unknown, not as a type', async () => {
  const catalog = composeCatalog({
    tools: coreTools,
    services: {
      vessels: vessels({
        records: [
          vessel('366000001', 37.78, -122.4, { type: '0' }),
          vessel('366000002', 37.79, -122.41, { type: '0' }),
          vessel('366000003', 37.77, -122.39, { type: 'Cargo' }),
          vessel('366000004', 37.76, -122.38, { type: 'Tanker' }),
        ],
      }),
    },
  });
  const result = await catalog.call('vessels_in_area', {
    area: bay,
    group_by: 'type',
  });
  assert.deepEqual(result.data.breakdown, {
    field: 'type',
    groups: [
      { value: 'Cargo', count: 1 },
      { value: 'Tanker', count: 1 },
    ],
    other_count: 0,
    unknown_count: 2,
  });
  assert.match(
    result.summary,
    /most by type: Cargo \(1\), Tanker \(1\); 2 unknown\./,
  );
  assert.doesNotMatch(result.summary, /0 \(/);
  assert.equal(
    result.data.rows.find((row) => row.mmsi === '366000001').type,
    null,
  );
});

test('numeric AIS ship-type codes group and filter by their family', async () => {
  const catalog = composeCatalog({
    tools: coreTools,
    services: {
      vessels: vessels({
        records: [
          vessel('366000001', 37.78, -122.4, { type: '70' }),
          vessel('366000002', 37.79, -122.41, { type: '74' }),
          vessel('366000003', 37.77, -122.39, { type: '79' }),
          vessel('366000004', 37.76, -122.38, { type: '80' }),
          vessel('366000005', 37.75, -122.37, { type: '52' }),
        ],
      }),
    },
  });
  const grouped = await catalog.call('vessels_in_area', {
    area: bay,
    group_by: 'type',
  });
  assert.deepEqual(grouped.data.breakdown.groups, [
    { value: 'CARGO', count: 3 },
    { value: 'TANKER', count: 1 },
    { value: 'TUG', count: 1 },
  ]);
  const tankers = await catalog.call('vessels_in_area', {
    area: bay,
    type: 'tanker',
  });
  assert.deepEqual(
    tankers.data.rows.map((row) => [row.mmsi, row.type]),
    [['366000004', 'TANKER']],
  );
});

test('reserved AIS ship-type codes 100 to 255 count as unknown', async () => {
  const catalog = composeCatalog({
    tools: coreTools,
    services: {
      vessels: vessels({
        records: [
          vessel('366000001', 37.78, -122.4, { type: '100' }),
          vessel('366000002', 37.79, -122.41, { type: '255' }),
          vessel('366000003', 37.77, -122.39, { type: '70' }),
        ],
      }),
    },
  });
  const result = await catalog.call('vessels_in_area', {
    area: bay,
    group_by: 'type',
  });
  assert.deepEqual(result.data.breakdown.groups, [
    { value: 'CARGO', count: 1 },
  ]);
  assert.equal(result.data.breakdown.unknown_count, 2);
  assert.doesNotMatch(result.summary, /\b(100|255) \(/);
});

test('find_vessel answers carry normalized types and destinations', async () => {
  const catalog = composeCatalog({
    tools: coreTools,
    services: {
      vessels: vessels({
        records: [
          vessel('366000001', 37.78, -122.4, {
            type: '71',
            destination: '---',
          }),
          vessel('366000002', 37.79, -122.41, {
            type: '0',
            destination: 'NLRTM',
          }),
        ],
      }),
    },
  });
  const cargo = await catalog.call('find_vessel', { mmsi: '366000001' });
  assert.deepEqual(
    cargo.data.rows.map((row) => [row.type, row.destination]),
    [['CARGO', null]],
  );
  const unknown = await catalog.call('find_vessel', { mmsi: '366000002' });
  assert.deepEqual(
    unknown.data.rows.map((row) => [row.type, row.destination]),
    [[null, 'NLRTM']],
  );
});

test('a destination with no letters counts as unknown', async () => {
  const catalog = composeCatalog({
    tools: coreTools,
    services: {
      vessels: vessels({
        records: [
          vessel('366000001', 37.78, -122.4, { destination: '0' }),
          vessel('366000002', 37.79, -122.41, { destination: '---' }),
          vessel('366000003', 37.77, -122.39, { destination: 'NLRTM' }),
        ],
      }),
    },
  });
  const result = await catalog.call('vessels_in_area', {
    area: bay,
    group_by: 'destination',
  });
  assert.deepEqual(result.data.breakdown.groups, [
    { value: 'NLRTM', count: 1 },
  ]);
  assert.equal(result.data.breakdown.unknown_count, 2);
});

const fleet = [
  vessel('366100001', 37.781, -122.4, { type: '70' }),
  vessel('366100002', 37.782, -122.4, { type: '84' }),
  vessel('366100003', 37.783, -122.4, { type: '60' }),
  vessel('366100004', 37.784, -122.4, { type: '40' }),
  vessel('366100005', 37.785, -122.4, { type: '30' }),
  vessel('366100006', 37.786, -122.4, { type: '36' }),
  vessel('366100007', 37.787, -122.4, { type: 'Pleasure Craft' }),
  // No type on a Class B transponder: small craft, counted as recreational.
  vessel('366100008', 37.788, -122.4, { type: '', aisClass: 'B' }),
  vessel('366100009', 37.789, -122.4, { type: '52' }),
  vessel('366100010', 37.79, -122.4, { type: '55' }),
  // No type on a Class A transponder says nothing about the vessel.
  vessel('366100011', 37.791, -122.4, { type: '0', aisClass: 'A' }),
];

test('vessels in an area filter by category or by a group of categories', async () => {
  const catalog = composeCatalog({
    tools: coreTools,
    services: { vessels: vessels({ records: fleet }) },
  });
  const matching = async (category, extra = {}) => {
    const result = await catalog.call('vessels_in_area', {
      area: bay,
      category,
      ...extra,
    });
    return {
      ids: result.data.rows.map((row) => row.mmsi.slice(-2)),
      summary: result.summary,
      rows: result.data.rows,
    };
  };
  assert.deepEqual((await matching('cargo')).ids, ['01']);
  assert.deepEqual((await matching('highspeed')).ids, ['04']);
  assert.deepEqual((await matching('fishing')).ids, ['05']);
  assert.deepEqual((await matching('service')).ids, ['09']);
  assert.deepEqual((await matching('government')).ids, ['10']);
  assert.deepEqual((await matching('other')).ids, ['11']);

  // "commercial" is the group: cargo, tanker, passenger and high-speed craft.
  const commercial = await matching('commercial');
  assert.deepEqual(commercial.ids, ['01', '02', '03', '04']);
  assert.equal(
    commercial.summary,
    '4 commercial vessels in 20 km around 37.780, -122.400.',
  );
  assert.deepEqual(
    commercial.rows.map((row) => row.category),
    ['cargo', 'tanker', 'passenger', 'highspeed'],
  );

  const recreational = await matching('recreational');
  assert.deepEqual(recreational.ids, ['06', '07', '08']);
  assert.deepEqual(
    recreational.rows.map((row) => [row.type, row.category, row.ais_class]),
    [
      ['SAILING', 'recreational', null],
      ['Pleasure Craft', 'recreational', null],
      [null, 'recreational', 'B'],
    ],
  );

  // Both filters apply together.
  const tankers = await matching('commercial', { type: 'tanker' });
  assert.deepEqual(tankers.ids, ['02']);
  assert.equal(
    tankers.summary,
    '1 commercial tanker vessel in 20 km around 37.780, -122.400.',
  );
  assert.deepEqual((await matching('fishing', { type: 'tanker' })).ids, []);

  await assert.rejects(
    catalog.call('vessels_in_area', { area: bay, category: 'pirate' }),
    (error) => error.code === 'invalid_arguments',
  );
});

test('vessels in an area can be counted by category', async () => {
  const catalog = composeCatalog({
    tools: coreTools,
    services: { vessels: vessels({ records: fleet }) },
  });
  const result = await catalog.call('vessels_in_area', {
    area: bay,
    group_by: 'category',
  });
  assert.deepEqual(result.data.breakdown, {
    field: 'category',
    groups: [
      { value: 'recreational', count: 3 },
      { value: 'cargo', count: 1 },
      { value: 'fishing', count: 1 },
      { value: 'government', count: 1 },
      { value: 'highspeed', count: 1 },
      { value: 'other', count: 1 },
      { value: 'passenger', count: 1 },
      { value: 'service', count: 1 },
      { value: 'tanker', count: 1 },
    ],
    other_count: 0,
    // Every vessel has a category; "other" is one of them.
    unknown_count: 0,
  });
  assert.match(result.summary, /most by category: recreational \(3\), /);
});

test('vessel rows carry the AIS detail a source reports', async () => {
  const catalog = composeCatalog({
    tools: coreTools,
    services: {
      vessels: vessels({
        records: [
          vessel('244700001', 37.78, -122.4, {
            type: '70',
            navStatus: 5,
            callsign: 'PBQR',
            lengthM: 180,
            beamM: 26.04,
            draughtM: 7.8,
            eta: '03-05 06:30',
            aisClass: 'A',
          }),
          vessel('244700002', 37.79, -122.4, { navStatus: 0 }),
        ],
      }),
    },
  });
  const found = await catalog.call('find_vessel', { mmsi: '244700001' });
  const [row] = found.data.rows;
  assert.deepEqual(
    [
      row.category,
      row.nav_status,
      row.callsign,
      row.length_m,
      row.beam_m,
      row.draught_m,
      row.eta,
      row.ais_class,
    ],
    ['cargo', 5, 'PBQR', 180, 26, 7.8, '03-05 06:30', 'A'],
  );
  // Status 0 is "under way using engine", a reading, not a missing value.
  const under = await catalog.call('find_vessel', { mmsi: '244700002' });
  assert.equal(under.data.rows[0].nav_status, 0);
});

test('vessels in an area can be counted by destination with a speed summary', async () => {
  const catalog = composeCatalog({
    tools: coreTools,
    services: { vessels: vessels() },
  });
  const result = await catalog.call('vessels_in_area', {
    area: bay,
    group_by: 'destination',
    stats: true,
  });
  assert.equal(
    result.summary,
    '2 vessels in 20 km around 37.780, -122.400; most by destination: OAKLAND (1); 1 unknown.',
  );
  assert.deepEqual(result.data.breakdown, {
    field: 'destination',
    groups: [{ value: 'OAKLAND', count: 1 }],
    other_count: 0,
    unknown_count: 1,
  });
  assert.deepEqual(result.data.stats, {
    speed_mps: { count: 2, min: 6.2, median: 6.2, mean: 6.2, max: 6.2 },
  });
});

test('an area still being looked up is asked about again, a few times at most', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const asks = [];
  const source = (answers) => ({
    async getSnapshot(query) {
      asks.push(query);
      const { records: found, askAgainMs } =
        answers[Math.min(asks.length, answers.length) - 1];
      return {
        records: found,
        source: 'Open Waters',
        coverage: 'received AIS positions',
        observedAtMs: Date.UTC(2026, 0, 1),
        freshness: 'current',
        askAgainMs,
      };
    },
  });
  const ask = async (answers, name = 'vessels_in_area', args = null) => {
    asks.length = 0;
    const catalog = composeCatalog({
      tools: coreTools,
      services: { vessels: source(answers) },
    });
    let done = false;
    const answer = catalog
      .call(name, args ?? { area: { lat: 37.8, lon: -122.4, radius_km: 60 } })
      .finally(() => {
        done = true;
      });
    while (!done) {
      await new Promise((resolve) => setImmediate(resolve));
      t.mock.timers.tick(500);
    }
    return answer;
  };

  // The exact answer is the one given.
  const found = await ask([
    { records: records.slice(0, 1), askAgainMs: 1_500 },
    { records, askAgainMs: 12_000 },
  ]);
  assert.equal(asks.length, 2);
  assert.equal(found.data.total, 2);
  assert.deepEqual(asks[1], asks[0]);

  assert.equal(found.summary, '2 vessels in 60 km around 37.800, -122.400.');
  assert.equal('still_arriving' in found.data, false);

  // A server that keeps saying "soon" is taken at its word four times; then
  // the answer says what it is short of.
  const short = await ask([{ records, askAgainMs: 1_500 }]);
  assert.equal(asks.length, 4);
  assert.equal(
    short.summary,
    '2 vessels in 60 km around 37.800, -122.400 so far. More ships there ' +
      'are still being looked up: ask again in a few seconds.',
  );
  assert.equal(short.data.still_arriving, true);

  // Later, or never, is not worth waiting for. Within seconds is worth a word.
  for (const askAgainMs of [6_000, 12_000, null, undefined, 0]) {
    const answer = await ask([{ records, askAgainMs }]);
    assert.equal(asks.length, 1, String(askAgainMs));
    assert.equal(
      answer.data.still_arriving ?? false,
      askAgainMs === 6_000,
      String(askAgainMs),
    );
  }

  // A search by name waits for feeds that are only just opening, too.
  const named = await ask(
    [
      { records: [], askAgainMs: 2_000 },
      { records, askAgainMs: 6_000 },
    ],
    'find_vessel',
    { name: 'golden' },
  );
  assert.equal(asks.length, 2);
  assert.equal(named.data.total, 1);
  assert.equal(named.summary, 'Found 1 vessel with name golden.');
  const missed = await ask([{ records, askAgainMs: 6_000 }], 'find_vessel', {
    name: 'nowhere',
  });
  assert.equal(
    missed.summary,
    'No vessel with name nowhere is currently reported. More ships are ' +
      'still arriving: ask again in a few seconds.',
  );
});

test('area questions asked together are read together', async () => {
  const asked = [];
  let answer;
  const answered = new Promise((resolve) => {
    answer = resolve;
  });
  const catalog = composeCatalog({
    tools: coreTools,
    services: {
      vessels: {
        async getSnapshot({ area }) {
          asked.push(area.lat);
          await answered;
          return { records, source: 'AISStream', freshness: 'current' };
        },
      },
    },
  });
  const both = [37.78, 51.5].map((lat) =>
    catalog.call('vessels_in_area', { area: { lat, lon: 0, radius_km: 20 } }),
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(asked, [37.78, 51.5]);
  answer();
  await Promise.all(both);
});

test('a question that is given up stops waiting at once', async () => {
  const controller = new AbortController();
  let asks = 0;
  const catalog = composeCatalog({
    tools: coreTools,
    services: {
      vessels: {
        async getSnapshot() {
          asks += 1;
          setImmediate(() => controller.abort(new Error('given up')));
          return {
            records: [],
            source: 'Open Waters',
            observedAtMs: null,
            freshness: 'stale',
            askAgainMs: 3_000,
          };
        },
      },
    },
  });
  const startedAt = Date.now();
  await assert.rejects(
    catalog.call(
      'vessels_in_area',
      { area: { lat: 37.8, lon: -122.4, radius_km: 60 } },
      { signal: controller.signal },
    ),
  );
  assert.equal(asks, 1);
  assert.ok(Date.now() - startedAt < 2_500);
});
