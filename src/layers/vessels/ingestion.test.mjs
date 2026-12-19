import test from 'node:test';
import assert from 'node:assert/strict';
import { createIngestion, createVesselFeed } from './ingestion.js';
function setup(source, extra = {}) {
  const feed = createVesselFeed();
  feed.enabled = true;
  feed.sessionId = 1;
  const applied = [];
  const labels = [];
  let count = 0;
  const ingestion = createIngestion({
    feed,
    readSource: () => source,
    readViewer: () => ({}),
    getRowLimit: () => 500,
    readCount: () => count,
    now: () => 9999,
    setSourceLabel: (value) => labels.push(value),
    applyRows: (_, rows) => {
      applied.push(rows);
      count = rows.length;
    },
    classifySnapshot: (payload) => ({
      acceptedRows: payload.rows,
      acceptedRowCount: payload.rows.length,
      rawRowCount: payload.rows.length,
      transportStatus: payload.status,
      lastMessageAt: payload.lastMessageAt,
      error: payload.rows.length ? null : 'No accepted positions',
    }),
    isDefinitiveTransportFailure: () => false,
    isGraceEligibleTransport: () => false,
    markUnavailable: (error) => {
      feed.error = error;
    },
    settleFirstConnect: (phase) => {
      feed.firstConnectPhase = phase;
    },
    ...extra,
  });
  return { feed, applied, labels, ...ingestion };
}

/** Timers fired by hand: `due` lists the delays still pending. */
function handTimers() {
  const pending = new Map();
  let next = 0;
  return {
    due: () => [...pending.values()].map((timer) => timer.delayMs),
    fire() {
      const [[id, timer]] = pending;
      pending.delete(id);
      timer.callback();
    },
    setTimer(callback, delayMs) {
      next += 1;
      pending.set(next, { callback, delayMs });
      return next;
    },
    clearTimer: (id) => pending.delete(id),
  };
}
const settled = () => new Promise((resolve) => setImmediate(resolve));

test('an old vessel request cannot publish or clear the loading state of a newer enable session', async () => {
  let release;
  const probe = setup({
    getSnapshot: () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  });
  const request = probe.methods.update();
  const old = probe.feed.abort;
  probe.feed.sessionId++;
  probe.feed.abort = new AbortController();
  probe.feed.loading = true;
  release({ records: [], source: 'Old session' });
  await request;
  assert.equal(probe.applied.length, 0);
  assert.equal(probe.labels.length, 0);
  assert.equal(probe.feed.loading, true);
  assert.notEqual(probe.feed.abort, old);
});

test('vessel ingestion converts source units once and retains warm records on a zero-row snapshot', async () => {
  let snapshot = {
    records: [
      {
        id: '111',
        reference: '111',
        latitude: 51.93,
        longitude: 4.05,
        speedMps: 5.14444,
        courseDeg: 90,
        headingDeg: 100,
        observedAtMs: 1700000000000,
      },
    ],
    source: 'Fixture',
    observedAtMs: null,
    freshness: 'unknown',
    complete: false,
    transportStatus: 'live',
  };
  const probe = setup({
    async getSnapshot(query) {
      assert.equal(query.maxRows, 500);
      return snapshot;
    },
  });
  await probe.methods.update();
  const record = probe.applied[0][0];
  assert.equal(record.speed, 5.14444 / 0.514444);
  assert.equal(record.last_position_epoch, 1700000000);
  assert.equal(record.last_position_UTC, new Date(1700000000000).toISOString());
  assert.equal(probe.feed.lastUpdate, null);
  assert.equal(probe.feed.stale, true);
  assert.equal(probe.feed.count, 1);
  snapshot = { ...snapshot, records: [] };
  await probe.methods.update();
  assert.equal(probe.applied.length, 1);
  assert.equal(probe.feed.count, 1);
  assert.equal(probe.feed.stale, true);
  assert.equal(probe.feed.error, 'No accepted positions');
  assert.equal(probe.feed.loading, false);
  assert.equal(probe.feed.abort, null);
});

test('AIS detail survives from a server row to the stored vessel record', async () => {
  const { vesselSnapshot } = await import('../../sources/live/vessels.js');
  const { normalizeVessel } = await import('./records.js');
  const position = {
    lat: 51.93,
    lon: 4.05,
    last_position_epoch: 1700000000,
  };
  const probe = setup({
    getSnapshot: async () =>
      vesselSnapshot({
        status: 'live',
        rows: [
          {
            ...position,
            mmsi: '244700001',
            name: 'NORTHERN STAR',
            type: '70',
            callsign: 'PBQR',
            nav_status: 0,
            length: 180,
            beam: 26,
            draught: 7.8,
            eta: '03-05 06:30',
            ais_class: 'A',
            source: 'AISStream',
          },
          // What a server that predates these fields sends.
          { ...position, mmsi: '244700002', name: 'OLDER ROW' },
        ],
      }),
  });
  await probe.methods.update();
  const [full, older] = probe.applied[0];
  const detail = (row) => [
    row.callsign,
    row.nav_status,
    row.length,
    row.beam,
    row.draught,
    row.eta,
    row.ais_class,
  ];
  assert.deepEqual(detail(full), ['PBQR', 0, 180, 26, 7.8, '03-05 06:30', 'A']);
  assert.deepEqual(detail(older), ['', null, null, null, null, '', '']);
  // The feed a row came from travels with it, so a card can name it.
  assert.equal(full.source, 'AISStream');
  assert.equal(older.source, '');
  assert.equal(normalizeVessel(full).feed, 'AISStream');
  assert.equal(normalizeVessel(older).feed, '');

  const record = normalizeVessel(full);
  assert.deepEqual(
    [
      record.callsign,
      record.navStatus,
      record.lengthM,
      record.beamM,
      record.draughtM,
      record.eta,
      record.aisClass,
    ],
    ['PBQR', 0, 180, 26, 7.8, '03-05 06:30', 'A'],
  );
  const bare = normalizeVessel(older);
  assert.deepEqual(
    [bare.callsign, bare.navStatus, bare.lengthM, bare.eta, bare.aisClass],
    ['', null, null, '', ''],
  );
});

test('a display row built from an observation without AIS detail has it as unknown', () => {
  const probe = setup({ getSnapshot: async () => null });
  const row = probe.vesselDisplayRow({
    id: '111',
    reference: '111',
    latitude: 1,
    longitude: 2,
    name: 'PLAIN',
    observedAtMs: null,
    speedMps: null,
  });
  assert.deepEqual(
    [
      row.callsign,
      row.nav_status,
      row.length,
      row.beam,
      row.draught,
      row.eta,
      row.ais_class,
    ],
    ['', null, null, null, null, '', ''],
  );
});

test('vessels are asked for by the area in view, and again only when the view moves away', async () => {
  const asked = [];
  let area = { lat: 37.8, lon: -122.4, radiusKm: 40 };
  const feed = createVesselFeed();
  feed.enabled = true;
  feed.sessionId = 1;
  const ingestion = createIngestion({
    feed,
    readSource: () => ({
      getSnapshot: async (query) => {
        asked.push(query);
        return { records: [], source: 'Feed' };
      },
    }),
    readViewer: () => ({}),
    readArea: () => area,
    getRowLimit: () => 500,
    readCount: () => 0,
    now: () => 0,
    setSourceLabel: () => {},
    applyRows: () => {},
    classifySnapshot: () => ({
      acceptedRows: [],
      acceptedRowCount: 0,
      rawRowCount: 0,
    }),
    isDefinitiveTransportFailure: () => false,
    isGraceEligibleTransport: () => false,
    markUnavailable: () => {},
    settleFirstConnect: () => {},
  });
  await ingestion.methods.update();
  assert.deepEqual(asked, [{ maxRows: 500, area }]);
  await ingestion.refreshIfMoved();
  assert.equal(asked.length, 1);
  area = { ...area, lat: 38.2 };
  await ingestion.refreshIfMoved();
  assert.deepEqual(asked.at(-1), { maxRows: 500, area });
  area = null;
  await ingestion.refreshIfMoved();
  assert.deepEqual(asked.at(-1), { maxRows: 500 });
});

test('a server that says more vessels are due is asked again then', async () => {
  const timers = handTimers();
  let hint = 1_500;
  let asked = 0;
  let hidden = false;
  const probe = setup(
    {
      getSnapshot: async () => {
        asked += 1;
        return { records: [], source: 'Feed', askAgainMs: hint };
      },
    },
    {
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
      isHidden: () => hidden,
    },
  );

  await probe.methods.update();
  assert.equal(asked, 1);
  assert.deepEqual(timers.due(), [1_500]);
  hint = 12_000;
  timers.fire();
  await settled();
  assert.equal(asked, 2);
  assert.deepEqual(timers.due(), [12_000]);

  // The regular poll comes first: one request is due after it, not two.
  await probe.methods.update();
  assert.equal(asked, 3);
  assert.deepEqual(timers.due(), [12_000]);

  // Nobody is looking: the regular poll will do.
  hidden = true;
  timers.fire();
  await settled();
  assert.equal(asked, 3);
  assert.deepEqual(timers.due(), []);
  hidden = false;

  // Out of bounds is brought inside them; no hint asks for nothing.
  for (const [given, due] of [
    [1, [1_000]],
    [600_000, [60_000]],
    [0, []],
    [-5, []],
    [null, []],
    [undefined, []],
    [Number.NaN, []],
  ]) {
    hint = given;
    await probe.methods.update();
    assert.deepEqual(timers.due(), due, String(given));
  }
});

test('switched off, the layer is owed no more requests', async () => {
  const timers = handTimers();
  let asked = 0;
  const probe = setup(
    {
      getSnapshot: async () => {
        asked += 1;
        return { records: [], source: 'Feed', askAgainMs: 1_500 };
      },
    },
    { setTimer: timers.setTimer, clearTimer: timers.clearTimer },
  );
  await probe.methods.update();
  probe.feed.enabled = false;
  probe.forgetNextRequest();
  assert.deepEqual(timers.due(), []);
  assert.equal(probe.feed.askAgainTimer, null);

  // One that fires all the same finds the layer off.
  probe.feed.enabled = true;
  await probe.methods.update();
  probe.feed.enabled = false;
  timers.fire();
  await settled();
  assert.equal(asked, 2);
});

test('a failed request leaves the next one to the regular poll', async () => {
  const timers = handTimers();
  let fail = false;
  const probe = setup(
    {
      getSnapshot: async () => {
        if (fail) throw new Error('HTTP 502');
        return { records: [], source: 'Feed', askAgainMs: 1_500 };
      },
    },
    { setTimer: timers.setTimer, clearTimer: timers.clearTimer },
  );
  await probe.methods.update();
  assert.deepEqual(timers.due(), [1_500]);
  fail = true;
  timers.fire();
  await settled();
  assert.deepEqual(timers.due(), []);
  assert.equal(probe.feed.error, 'HTTP 502');
});

test('a view that came to rest while an answer was out is asked for once it lands', async () => {
  const asked = [];
  const answers = [];
  let area = { lat: 37.8, lon: -122.4, radiusKm: 40 };
  const probe = setup(
    {
      getSnapshot: (query) => {
        asked.push(query.area);
        return new Promise((resolve) => {
          answers.push(() => resolve({ records: [], source: 'Feed' }));
        });
      },
    },
    { readArea: () => area },
  );

  const first = probe.methods.update();
  area = { lat: 50.8, lon: -1.3, radiusKm: 45 };
  await probe.refreshIfMoved();
  assert.equal(asked.length, 1, 'one request at a time');
  answers.shift()();
  await first;
  await settled();
  assert.deepEqual(
    asked.map((one) => one.lat),
    [37.8, 50.8],
  );
  answers.shift()();
  await settled();
  assert.equal(asked.length, 2, 'the view has not moved since');

  // A camera that stopped where it was asked about costs nothing more.
  const again = probe.methods.update();
  await probe.refreshIfMoved();
  answers.shift()();
  await again;
  await settled();
  assert.equal(asked.length, 3);
});

test('the assembled layer leaves a page nobody is looking at to its regular poll', async (t) => {
  const { createVesselLayer } = await import('./index.js');
  const noop = () => {};
  const timers = handTimers();
  let asked = 0;
  const layer = createVesselLayer({
    source: {
      getSnapshot: async () => {
        asked += 1;
        return { records: [], source: 'Feed', askAgainMs: 1_500 };
      },
    },
    services: {
      context: { clearSelectedEntityContextForLayer: noop },
      trails: {},
      labels: {},
      picking: { unregisterPickOwner: noop },
      overlay: {
        setOverlayEntries: noop,
        setOverlaySourceVisible: noop,
        clearOverlaySource: noop,
      },
      geoid: {},
      sprites: {},
      focus: { focusPassIsNeeded: () => false, getFocusTarget: () => null },
      worldFocus: {},
      render: {
        holdContinuousRender: noop,
        releaseContinuousRender: noop,
        governorRequestRender: noop,
      },
    },
  });
  layer.testing._setVesselStateForTest({ viewer: {} });
  layer.testing._setAisRuntimeForTest({
    now: () => 1_000,
    setTimeout: timers.setTimer,
    clearTimeout: timers.clearTimer,
  });
  const page = { hidden: false, getElementById: () => null };
  const before = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: page,
  });
  t.after(() => {
    if (before) Object.defineProperty(globalThis, 'document', before);
    else delete globalThis.document;
  });

  await layer.update({});
  assert.equal(asked, 1);
  assert.deepEqual(timers.due(), [1_500]);
  timers.fire();
  await settled();
  assert.equal(asked, 2, 'on screen, it asks again when told to');

  page.hidden = true;
  timers.fire();
  await settled();
  assert.equal(asked, 2, 'off screen, it waits for its regular poll');
  assert.deepEqual(timers.due(), []);
});
