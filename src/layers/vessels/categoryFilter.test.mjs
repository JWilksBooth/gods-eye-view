import test from 'node:test';
import assert from 'node:assert/strict';
import { createVesselLayer } from './index.js';

const noop = () => {};
function services() {
  return {
    context: {
      clearSelectedEntityContextForLayer: noop,
      registerEntityContext: () => null,
    },
    trails: {
      createTrail: () => ({ setPositions: noop, clear: noop, destroy: noop }),
    },
    labels: {},
    picking: { unregisterPickOwner: noop },
    overlay: {
      setOverlayEntries: noop,
      setOverlaySourceVisible: noop,
      clearOverlaySource: noop,
    },
    geoid: {},
    sprites: {},
    focus: {
      focusNowMs: (now) => now,
      getFocusTarget: () => null,
      focusPassIsNeeded: () => false,
      forgetSpriteFocus: noop,
    },
    worldFocus: {},
    render: {
      holdContinuousRender: noop,
      releaseContinuousRender: noop,
      governorRequestRender: noop,
    },
  };
}

/** A layer on a recording billboard collection, fed by `feed.current`. */
function setup(records, { getTrack } = {}) {
  const feed = { current: snapshot(records), requests: 0 };
  const layer = createVesselLayer({
    source: {
      async getSnapshot() {
        feed.requests += 1;
        return feed.current;
      },
      ...(getTrack ? { getTrack } : {}),
    },
    services: services(),
  });
  const primitives = new Set();
  layer.testing._setVesselStateForTest({
    viewer: {},
    billboardCollection: {
      add(options) {
        const primitive = { ...options };
        primitives.add(primitive);
        return primitive;
      },
      remove: (primitive) => primitives.delete(primitive),
    },
  });
  let now = 1000;
  layer.testing._setAisRuntimeForTest({
    now: () => now,
    setTimeout,
    clearTimeout,
  });
  return {
    layer,
    feed,
    primitives,
    drawn: () => [...primitives].map((primitive) => primitive.id.mmsi).sort(),
    advance: (ms) => {
      now += ms;
    },
  };
}

const observation = (id, extra = {}) => ({
  id,
  reference: id,
  latitude: 51.93,
  longitude: 4.05,
  name: `SHIP ${id}`,
  observedAtMs: 500,
  speedMps: 4,
  headingDeg: 180,
  courseDeg: 170,
  ...extra,
});
const snapshot = (records, extra = {}) => ({
  records,
  source: 'Fixture vessels',
  complete: true,
  stale: false,
  freshness: 'current',
  observedAtMs: 500,
  transportStatus: 'live',
  rawRowCount: records.length,
  ...extra,
});

// One vessel of every category, and a second recreational one that reports no
// type at all on a Class B transponder.
const FLEET = [
  observation('101', { type: '70' }),
  observation('102', { type: '84' }),
  observation('103', { type: '60' }),
  observation('104', { type: '30' }),
  observation('105', { type: '36' }),
  observation('106', { type: '', aisClass: 'B' }),
  observation('107', { type: '52' }),
  observation('108', { type: '35' }),
  observation('109', { type: '40' }),
  observation('110', { type: '' }),
];
const ALL_GROUPS = [
  'commercial',
  'fishing',
  'recreational',
  'service',
  'government',
  'other',
];
const without = (...hidden) =>
  ALL_GROUPS.filter((group) => !hidden.includes(group));
const legendCounts = (layer) =>
  Object.fromEntries(
    layer.getRowControls().legend.map((row) => [row.label, row.count]),
  );
const FLEET_COUNTS = {
  Cargo: 1,
  Tanker: 1,
  Passenger: 1,
  Fishing: 1,
  Recreational: 2,
  'Tugs & service': 1,
  'Military & patrol': 1,
  'High-speed craft': 1,
  'Other / unknown': 1,
};

function withDocument(t) {
  const original = globalThis.document;
  globalThis.document = { getElementById: () => null };
  t.after(() => {
    if (original === undefined) delete globalThis.document;
    else globalThis.document = original;
  });
}

test('the layer row offers one chip per group and a legend row per category', async () => {
  const { layer } = setup(FLEET);
  // Before any snapshot the row is complete, with nothing counted yet.
  assert.deepEqual(layer.getParams(), { categories: ALL_GROUPS });
  assert.deepEqual(
    Object.values(legendCounts(layer)),
    Array.from({ length: 9 }, () => 0),
  );

  await layer.update();
  const controls = layer.getRowControls();
  assert.deepEqual(
    controls.chips.map(({ id, label, active }) => [id, label, active]),
    [
      ['commercial', 'Commercial', true],
      ['fishing', 'Fishing', true],
      ['recreational', 'Recreational', true],
      ['service', 'Service', true],
      ['government', 'Government', true],
      ['other', 'Other', true],
    ],
  );
  // A chip's params are the filter its click asks for: itself switched.
  for (const chip of controls.chips)
    assert.deepEqual(chip.params, { categories: without(chip.id) }, chip.id);
  assert.equal(
    controls.chips[0].title,
    'Cargo, Tanker, Passenger, High-speed craft',
  );
  assert.deepEqual(
    controls.legend.map(({ label, color }) => [label, color]),
    [
      ['Cargo', '#39d5ff'],
      ['Tanker', '#ffb347'],
      ['Passenger', '#ff7adf'],
      ['Fishing', '#7cff9b'],
      ['Recreational', '#c59bff'],
      ['Tugs & service', '#f7f0a3'],
      ['Military & patrol', '#ff6b6b'],
      ['High-speed craft', '#ffd166'],
      ['Other / unknown', '#8fb7c9'],
    ],
  );
  assert.deepEqual(legendCounts(layer), FLEET_COUNTS);
  assert.match(controls.legend[4].blurb, /Class B vessels that report no type/);
  assert.equal(controls.info, '');
  assert.equal(layer.getStats().count, 10);
});

test('a hidden group is not drawn, found or counted, and its legend count stays', async () => {
  const { layer, drawn } = setup(FLEET);
  await layer.update();
  assert.equal(
    layer.setParams({ categories: without('recreational', 'other') }),
    true,
  );
  assert.deepEqual(layer.getParams(), {
    categories: ['commercial', 'fishing', 'service', 'government'],
  });
  assert.deepEqual(drawn(), ['101', '102', '103', '104', '107', '108', '109']);
  assert.equal(layer.getStats().count, 7);
  for (const mmsi of ['105', '106', '110']) {
    assert.equal(layer.hasContact(mmsi), false, mmsi);
    assert.equal(layer.findByQuery(mmsi), null, mmsi);
    assert.equal(layer.selectById(mmsi), false, mmsi);
  }
  assert.deepEqual(
    layer.getAnalystRecords().map((record) => record.category),
    [
      'cargo',
      'tanker',
      'passenger',
      'fishing',
      'service',
      'government',
      'highspeed',
    ],
  );

  const controls = layer.getRowControls();
  // The legend still says what is out there, the chips what is shown.
  assert.deepEqual(legendCounts(layer), FLEET_COUNTS);
  assert.deepEqual(
    controls.chips.filter((chip) => !chip.active).map((chip) => chip.id),
    ['recreational', 'other'],
  );
  assert.equal(controls.info, '3 vessels hidden by the filter');
  // A hidden chip's params switch it back on, in the groups' own order.
  assert.deepEqual(
    controls.chips.find((chip) => chip.id === 'recreational').params,
    { categories: without('other') },
  );
  assert.deepEqual(
    controls.chips.find((chip) => chip.id === 'fishing').params,
    { categories: ['commercial', 'service', 'government'] },
  );

  layer.setParams({ categories: without('other') });
  assert.equal(layer.getRowControls().info, '1 vessel hidden by the filter');
});

test('"commercial" switches cargo, tankers, passenger ships and high-speed craft together', async () => {
  const { layer, drawn } = setup(FLEET);
  await layer.update();
  layer.setParams({ categories: without('commercial') });
  assert.deepEqual(drawn(), ['104', '105', '106', '107', '108', '110']);
  layer.setParams({ categories: ['commercial'] });
  assert.deepEqual(drawn(), ['101', '102', '103', '109']);
  assert.equal(layer.getStats().count, 4);
});

test('a filter change applies at once, without asking the source again', async () => {
  const { layer, feed, drawn } = setup(FLEET);
  await layer.update();
  assert.equal(feed.requests, 1);
  layer.setParams({ categories: [] });
  assert.deepEqual(drawn(), []);
  assert.equal(layer.getStats().count, 0);
  assert.equal(layer.getRowControls().info, '10 vessels hidden by the filter');
  layer.setParams({ categories: ['fishing', 'government'] });
  assert.deepEqual(drawn(), ['104', '108']);
  layer.setParams({ categories: ALL_GROUPS });
  assert.equal(drawn().length, 10);
  assert.equal(layer.getStats().count, 10);
  assert.equal(layer.getRowControls().info, '');
  assert.equal(feed.requests, 1);
});

test('the filter holds across polls, for new vessels and for ones that change type', async () => {
  const { layer, feed, drawn } = setup(FLEET);
  await layer.update();
  layer.setParams({ categories: without('recreational') });

  feed.current = snapshot([
    ...FLEET.filter((record) => record.id !== '104'),
    // Arrives already hidden.
    observation('111', { type: '37' }),
    // Was a fishing vessel; its static data now says pleasure craft.
    observation('104', { type: '37' }),
    // Arrives shown.
    observation('112', { type: '71' }),
  ]);
  await layer.update();
  assert.deepEqual(drawn(), [
    '101',
    '102',
    '103',
    '107',
    '108',
    '109',
    '110',
    '112',
  ]);
  assert.equal(layer.getStats().count, 8);
  assert.deepEqual(legendCounts(layer), {
    ...FLEET_COUNTS,
    Cargo: 2,
    Fishing: 0,
    Recreational: 4,
  });
  assert.equal(layer.getRowControls().info, '4 vessels hidden by the filter');

  // The same holds when the snapshot is partial: a vessel whose row is turned
  // down is not kept on as one the feed merely missed.
  feed.current = snapshot(
    [observation('112', { type: '37' }), observation('101', { type: '70' })],
    { complete: false },
  );
  await layer.update();
  assert.equal(layer.hasContact('112'), false);
  assert.equal(layer.hasContact('102'), true, 'missed, so retained');
});

test('hiding a group removes its vessels even while a partial feed retains the rest', async () => {
  const { layer, feed, drawn } = setup([
    observation('201', { type: '70' }),
    observation('202', { type: '30' }),
    observation('203', { type: '71' }),
  ]);
  await layer.update();
  feed.current = snapshot([observation('201', { type: '70' })], {
    complete: false,
    rawRowCount: 3,
  });
  await layer.update();
  assert.deepEqual(drawn(), ['201', '202', '203']);

  layer.setParams({ categories: without('fishing') });
  assert.deepEqual(drawn(), ['201', '203']);
  assert.equal(layer.getStats().count, 2);

  // The vessel the partial feed missed is still retained, however often the
  // chips change.
  for (let click = 0; click < 6; click++) {
    layer.setParams({ categories: without('government') });
    layer.setParams({ categories: without('fishing') });
  }
  assert.deepEqual(drawn(), ['201', '203']);
});

test('a selected vessel is deselected when its group is hidden', async (t) => {
  withDocument(t);
  let trackSignal;
  const { layer, drawn } = setup(FLEET, {
    // The selected vessel's trail backfill, left pending.
    getTrack(_reference, { signal }) {
      trackSignal = signal;
      return new Promise(noop);
    },
  });
  await layer.update();
  assert.equal(layer.selectById('104'), true);
  assert.equal(layer.getSelectedInfo().mmsi, '104');
  assert.equal(trackSignal.aborted, false);

  // Another group going away leaves the selection alone.
  layer.setParams({ categories: without('recreational') });
  assert.equal(layer.getSelectedInfo().mmsi, '104');

  layer.setParams({ categories: without('recreational', 'fishing') });
  assert.equal(layer.getSelectedInfo(), null);
  assert.equal(layer.hasContact('104'), false);
  assert.equal(trackSignal.aborted, true);
  const state = layer.testing._getVesselFeedStateForTest();
  assert.equal(state.selectedMmsi, null);
  assert.equal(state.trailMmsi, null);
  assert.equal(state.trailPositionCount, 0);
  assert.equal(drawn().includes('104'), false);

  // Back on, it is an ordinary unselected vessel again.
  layer.setParams({ categories: ALL_GROUPS });
  assert.equal(layer.hasContact('104'), true);
  assert.equal(layer.getSelectedInfo(), null);
  layer.destroy();
});

test('a filter change does not use up the refreshes a missing selected vessel is pinned for', async (t) => {
  withDocument(t);
  const { layer, feed } = setup([
    observation('301', { type: '70' }),
    observation('302', { type: '71' }),
  ]);
  await layer.update();
  layer.selectById('302');
  feed.current = snapshot([observation('301', { type: '70' })]);
  await layer.update();
  assert.equal(layer.getSelectedInfo().mmsi, '302', 'pinned on its first miss');

  for (let click = 0; click < 6; click++) {
    layer.setParams({ categories: without('fishing') });
    layer.setParams({ categories: ALL_GROUPS });
  }
  assert.equal(layer.getSelectedInfo().mmsi, '302');
  await layer.update();
  await layer.update();
  assert.equal(layer.getSelectedInfo().mmsi, '302', 'third miss, still pinned');
  await layer.update();
  assert.equal(layer.getSelectedInfo(), null);
  layer.destroy();
});

test('the row is told when the filter or the counts change, and not otherwise', async () => {
  const { layer, feed } = setup(FLEET);
  let calls = 0;
  layer.setRowControlsListener(() => {
    calls += 1;
  });
  await layer.update();
  assert.equal(calls, 1, 'first counts');
  await layer.update();
  assert.equal(calls, 1, 'same vessels, same counts');

  layer.setParams({ categories: without('other') });
  assert.equal(calls, 2, 'filter changed');
  layer.setParams({ categories: without('other') });
  assert.equal(calls, 2, 'same filter again');

  feed.current = snapshot([...FLEET, observation('113', { type: '80' })]);
  await layer.update();
  assert.equal(calls, 3, 'one more tanker');
  // A vessel that moves but stays what it is changes no number.
  feed.current = snapshot([
    ...FLEET.slice(1),
    observation('101', { type: '70', latitude: 52 }),
    observation('113', { type: '80' }),
  ]);
  await layer.update();
  assert.equal(calls, 3);

  layer.setRowControlsListener('not a function');
  layer.setParams({ categories: ALL_GROUPS });
  assert.equal(calls, 3);
});

test('a row that fails to redraw cannot fail a snapshot or a filter change', async () => {
  const { layer, drawn } = setup(FLEET);
  layer.setRowControlsListener(() => {
    throw new Error('panel gone');
  });
  await layer.update();
  assert.equal(layer.getStats().error, null);
  assert.equal(layer.getStats().count, 10);
  assert.equal(layer.setParams({ categories: ['fishing'] }), true);
  assert.deepEqual(drawn(), ['104']);
  assert.equal(layer.getStats().count, 1);
});

test('only a list of group ids is a filter; ids that name no group are ignored', async () => {
  const { layer, drawn } = setup(FLEET);
  await layer.update();
  for (const params of [
    undefined,
    {},
    { categories: 'fishing' },
    { categories: null },
    { kinds: ['fishing'] },
  ])
    assert.equal(layer.setParams(params), false, JSON.stringify(params));
  assert.deepEqual(layer.getParams(), { categories: ALL_GROUPS });
  assert.equal(drawn().length, 10);

  // Category ids are not group ids: "cargo" names no chip.
  assert.equal(
    layer.setParams({ categories: ['fishing', 'cargo', 'pirate', 42] }),
    true,
  );
  assert.deepEqual(layer.getParams(), { categories: ['fishing'] });
  assert.deepEqual(drawn(), ['104']);
  // getParams hands out a copy, in the groups' own order.
  layer.getParams().categories.push('commercial');
  layer.setParams({ categories: ['other', 'commercial'] });
  assert.deepEqual(layer.getParams(), { categories: ['commercial', 'other'] });
});

test('every way rows reach the layer goes through the filter', async () => {
  const { layer, drawn } = setup(FLEET);
  layer.setParams({ categories: ['service'] });
  // Set before the first snapshot: nothing is held yet, and nothing breaks.
  assert.deepEqual(drawn(), []);
  await layer.update();
  assert.deepEqual(drawn(), ['107']);

  // The reconcile seam the evidence and test paths use directly.
  layer.testing._reconcileVesselsForTest({}, [
    { mmsi: '401', lat: 1, lon: 1, type: '52' },
    { mmsi: '402', lat: 1, lon: 1, type: '70' },
    { mmsi: '403', lat: 1, lon: 1, type: '', ais_class: 'B' },
  ]);
  assert.deepEqual(drawn(), ['401']);
  assert.deepEqual(legendCounts(layer), {
    Cargo: 1,
    Tanker: 0,
    Passenger: 0,
    Fishing: 0,
    Recreational: 1,
    'Tugs & service': 1,
    'Military & patrol': 0,
    'High-speed craft': 0,
    'Other / unknown': 0,
  });
});

test('a filter set before the layer has a scene applies to its first snapshot', async () => {
  const layer = createVesselLayer({
    source: { getSnapshot: async () => snapshot(FLEET) },
    services: services(),
  });
  assert.equal(layer.setParams({ categories: ['fishing'] }), true);
  assert.deepEqual(layer.getParams(), { categories: ['fishing'] });
  assert.equal(layer.getStats().count, 0);
});

test('destroying the layer forgets its data and its listener, not the filter', async (t) => {
  withDocument(t);
  const { layer } = setup(FLEET);
  let calls = 0;
  layer.setRowControlsListener(() => {
    calls += 1;
  });
  await layer.update();
  layer.setParams({ categories: without('other') });
  const before = calls;
  layer.destroy();
  assert.deepEqual(layer.getParams(), { categories: without('other') });
  assert.deepEqual(
    Object.values(legendCounts(layer)),
    Array.from({ length: 9 }, () => 0),
  );
  assert.equal(layer.getRowControls().info, '');
  layer.setParams({ categories: ALL_GROUPS });
  assert.equal(calls, before, 'the panel is no longer listening');
});
