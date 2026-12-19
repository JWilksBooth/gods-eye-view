import assert from 'node:assert/strict';
import test from 'node:test';

// The sea edition is read as each question is asked.
process.env.GEV_EDITION = 'poseidon';
const { composeCatalog } = await import('../index.js');
const { findVessel, vesselsInArea } = await import('./maritime.js');

const ship = (id, latitude, longitude) => ({
  id,
  reference: id,
  latitude,
  longitude,
  name: `SHIP ${id}`,
  type: 'Cargo',
  observedAtMs: Date.UTC(2026, 0, 1),
});
const DOVER = { lat: 51, lon: 1.5, radius_km: 30 };
const GIBRALTAR = { lat: 35.95, lon: -5.55, radius_km: 30 };
const SUEZ = { lat: 30, lon: 32.6, radius_km: 30 };
const SHIPS = [
  ship('235000001', 51, 1.5),
  ship('224000001', 35.95, -5.55),
  ship('224000002', 36, -5.5),
  ship('622000001', 30, 32.6),
];
const snapshot = (extra = {}) => ({
  records: SHIPS,
  source: 'Open Waters',
  coverage: 'received AIS positions',
  observedAtMs: Date.UTC(2026, 0, 1),
  freshness: 'current',
  transportStatus: 'live',
  reconnectAttempt: 0,
  ...extra,
});
const catalogOver = (vessels) =>
  composeCatalog({
    tools: [vesselsInArea, findVessel],
    services: { vessels },
  });
/** Let everything that can run now do so. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

/**
 * The app as it answers: it looks one area up at a time, the one named last,
 * and needs `lookups` questions about an area before it has the ships there.
 */
function oneAreaAtATime({ lookups = 2 } = {}) {
  const asks = [];
  let focus = null;
  let seen = 0;
  return {
    asks,
    async getSnapshot({ area }) {
      const lat = area?.lat ?? null;
      asks.push(lat);
      if (lat !== null && lat !== focus) {
        focus = lat;
        seen = 0;
      }
      seen += 1;
      return snapshot(
        seen < lookups
          ? { records: [], askAgainMs: 1_500 }
          : { askAgainMs: 12_000 },
      );
    },
  };
}

test('area questions asked together are looked up one after another', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const vessels = oneAreaAtATime({ lookups: 5 });
  const catalog = catalogOver(vessels);
  const answers = [DOVER, GIBRALTAR].map((area) =>
    catalog.call('vessels_in_area', { area }),
  );
  await settle();
  // The first is asked at once, as if it were alone; the second not yet.
  assert.deepEqual(vessels.asks, [51]);
  for (let turn = 0; turn < 12; turn += 1) {
    t.mock.timers.tick(1_500);
    await settle();
  }
  const [dover, gibraltar] = await Promise.all(answers);
  // Four asks are as far as a question on its own goes; one that waited gets
  // more, since the app has only just turned to its area.
  assert.deepEqual(vessels.asks, [
    ...Array(4).fill(51),
    ...Array(5).fill(35.95),
  ]);
  assert.equal(
    dover.summary,
    '0 vessels in 30 km around 51.000, 1.500 so far. More ships there are ' +
      'still being looked up: ask again in a few seconds.',
  );
  // None found yet is no count.
  assert.deepEqual(
    [dover.data.total, dover.data.truncated, dover.data.still_arriving],
    [null, null, true],
  );
  assert.equal(gibraltar.summary, '2 vessels in 30 km around 35.950, -5.550.');
  assert.equal(gibraltar.data.total, 2);

  // With nobody before it, a later question is asked at once again.
  const suez = catalog.call('vessels_in_area', { area: SUEZ });
  await settle();
  assert.equal(vessels.asks.at(-1), 30);
  for (let turn = 0; turn < 5; turn += 1) {
    t.mock.timers.tick(1_500);
    await settle();
  }
  await suez;
  assert.equal(vessels.asks.filter((lat) => lat === 30).length, 4);
});

test('a question far down the line reads what is held, without its area', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const asks = [];
  const catalog = catalogOver({
    getSnapshot({ area }) {
      asks.push(area?.lat ?? null);
      // The app never answers for the first area.
      return area?.lat === 51
        ? new Promise(() => {})
        : Promise.resolve(snapshot({ askAgainMs: 12_000 }));
    },
  });
  catalog.call('vessels_in_area', { area: DOVER });
  const second = catalog.call('vessels_in_area', { area: GIBRALTAR });
  await settle();
  t.mock.timers.tick(19_999);
  await settle();
  assert.deepEqual(asks, [51]);
  t.mock.timers.tick(1);
  const answer = await second;
  assert.deepEqual(asks, [51, null]);
  assert.equal(
    answer.summary,
    '2 vessels in 30 km around 35.950, -5.550 so far. More ships there are ' +
      'still being looked up: ask again in a few seconds.',
  );
  assert.equal(answer.data.still_arriving, true);

  // The first is still at it, so the next one waits for it too.
  const third = catalog.call('vessels_in_area', { area: SUEZ });
  await settle();
  assert.deepEqual(asks, [51, null]);
  t.mock.timers.tick(20_000);
  assert.equal((await third).data.returned, 1);
  assert.deepEqual(asks, [51, null, null]);
});

test('a question that fails or is given up lets the next one go', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const asks = [];
  let fail;
  const catalog = catalogOver({
    getSnapshot({ area }) {
      asks.push(area.lat);
      return area.lat === 51
        ? new Promise((_, reject) => {
            fail = () => reject(new Error('feed down'));
          })
        : Promise.resolve(snapshot());
    },
  });
  const controller = new AbortController();
  const first = catalog.call('vessels_in_area', { area: DOVER });
  const second = catalog.call(
    'vessels_in_area',
    { area: GIBRALTAR },
    { signal: controller.signal },
  );
  const third = catalog.call('vessels_in_area', { area: SUEZ });
  const refused = [assert.rejects(first, /feed down/), assert.rejects(second)];
  await settle();
  // Given up in line: it leaves at once and is never asked.
  controller.abort(new Error('given up'));
  await refused[1];
  assert.deepEqual(asks, [51]);
  fail();
  await refused[0];
  assert.equal((await third).data.total, 1);
  assert.deepEqual(asks, [51, 30]);
});

test('a search for one ship does not wait in line', async () => {
  const asks = [];
  const catalog = catalogOver({
    getSnapshot({ area }) {
      asks.push(area?.lat ?? null);
      return area ? new Promise(() => {}) : Promise.resolve(snapshot());
    },
  });
  catalog.call('vessels_in_area', { area: DOVER });
  await settle();
  const found = await catalog.call('find_vessel', { mmsi: '622000001' });
  assert.equal(found.summary, 'Found 1 vessel with mmsi 622000001.');
  assert.deepEqual(asks, [51, null]);
});

test('feeds that are starting say so', async () => {
  const catalog = catalogOver({
    getSnapshot: async () =>
      snapshot({
        records: [],
        observedAtMs: null,
        freshness: 'stale',
        transportStatus: 'connecting',
      }),
  });
  const note =
    ' The ship feed is still connecting and holds no positions yet: ask ' +
    'again in a few seconds.';
  const area = await catalog.call('vessels_in_area', { area: DOVER });
  assert.equal(area.summary, `0 vessels in 30 km around 51.000, 1.500.${note}`);
  assert.deepEqual([area.data.total, area.data.still_arriving], [null, true]);
  const named = await catalog.call('find_vessel', { name: 'bear' });
  assert.equal(
    named.summary,
    `No vessel with name bear is currently reported.${note}`,
  );
  assert.equal(named.data.total, null);
});

test('with no feed answering, which ships are there is unknown', async () => {
  for (const state of [
    { transportStatus: 'down', reconnectAttempt: 4 },
    { transportStatus: 'stale', reconnectAttempt: 0 },
    { transportStatus: 'auth-failed', reconnectAttempt: 1 },
    { transportStatus: 'connecting', reconnectAttempt: 2 },
  ]) {
    const dead = (records) =>
      catalogOver({
        getSnapshot: async () =>
          snapshot({
            records,
            observedAtMs: null,
            freshness: 'stale',
            askAgainMs: null,
            ...state,
          }),
      });
    const none = await dead([]).call('vessels_in_area', {
      area: DOVER,
      category: 'commercial',
    });
    assert.equal(
      none.summary,
      'No ship feed is answering right now, so commercial vessels in 30 km ' +
        'around 51.000, 1.500 are unknown.',
      state.transportStatus,
    );
    assert.deepEqual(
      [none.data.total, none.data.returned, none.data.truncated],
      [null, 0, null],
    );
    assert.equal('still_arriving' in none.data, false);
    const named = await dead([]).call('find_vessel', { name: 'bear' });
    assert.equal(
      named.summary,
      'No vessel with name bear is currently reported. No ship feed is ' +
        'answering right now.',
    );
    assert.equal(named.data.total, null);
    // Positions heard before the feeds went quiet are still worth giving.
    const held = await dead(SHIPS).call('vessels_in_area', { area: DOVER });
    assert.equal(
      held.summary,
      '1 vessel in 30 km around 51.000, 1.500 (data may be stale).',
    );
    assert.equal(held.data.total, 1);
  }
});
