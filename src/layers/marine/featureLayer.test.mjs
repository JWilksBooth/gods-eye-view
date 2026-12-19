import assert from 'node:assert/strict';
import test from 'node:test';
import * as Cesium from 'cesium';
import { LayerLifecycle } from '../../data/lifecycle.js';
import { getCatalog, setLocale } from '../../i18n/index.js';
import { SEA_FEATURE_LAYERS, seaLayerById } from './catalog.js';
import {
  createMarineFeatureLayer,
  createPointIndex,
  seaLabel,
  viewQueryBox,
} from './featureLayer.js';

const NOW = Date.parse('2026-11-02T12:00:00Z');
const MINUTE = 60_000;
const AT = Cesium.JulianDate.fromIso8601('2026-11-02T12:00:00Z');

// ── Fixtures: a made-up North Sea ─────────────────────────────────────────

const DESCRIPTOR = Object.freeze({
  id: 'sea-fixture',
  name: 'Fixture aids',
  icon: '◈',
  source: 'Fixture Hydrographic Office',
  blurb: 'Lights and buoys of a made-up North Sea.',
  datasets: ['north-sea-a', 'north-sea-b'],
  labelLimit: 10,
  kinds: {
    light: { label: 'Light', color: '#fde047', size: 9, priority: 3 },
    buoy: { label: 'Buoy', color: '#f87171', size: 6, priority: 1 },
    other: { label: 'Other aid', color: '#6b7785', size: 5 },
  },
  fields: [
    { key: '@time', label: 'Observed', format: 'ago' },
    { key: 'range', label: 'Range', format: 'nm' },
    { key: 'owner', label: 'Operated by' },
    { key: 'level', label: 'Water level', format: 'm' },
  ],
});

/** A feature as the dataset source hands it to a layer. */
const feature = (id, kind, lat, lon, extra = {}) => ({
  id,
  kind,
  name: null,
  lat,
  lon,
  geometry: null,
  time: null,
  url: null,
  props: {},
  ...extra,
});

const DOGGER = feature('a1', 'light', 55, 2, {
  name: 'Dogger Light',
  time: NOW - 12 * MINUTE,
  url: 'https://example.test/lights/a1',
  props: { range: 15, owner: 'Fixture Lights Board', station: 'S1' },
});
const FISHER = feature('a2', 'buoy', 57, 5, { name: 'Fisher Bank' });
const SILVER = feature('b1', 'buoy', 53.5, 1.5, { name: 'Silver Pit' });
const ANSWERS = Object.freeze({
  'north-sea-a': [DOGGER, FISHER],
  'north-sea-b': [SILVER],
});

/** A request turned down for good, as the dataset source reports a 4xx. */
const refusal = (message) =>
  Object.assign(new Error(message), { retryable: false });

/** An answer to resolve later, for requests that must still be in flight. */
function gate() {
  let open;
  const promise = new Promise((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

/** Let every settled promise run its reactions. */
const flush = () => new Promise((resolve) => setImmediate(resolve));

function snapshotOf(dataset, answer, fetchedAt) {
  const given = Array.isArray(answer) ? { features: answer } : answer;
  return {
    dataset,
    label: `Label of ${dataset}`,
    attribution: `Credit of ${dataset}`,
    fetchedAt,
    stale: false,
    ok: true,
    error: null,
    meta: null,
    ...given,
    // A fresh copy each time: the real source parses a new answer per call.
    features: structuredClone(given.features ?? []),
  };
}

/**
 * A dataset source answering from `answers` (a value, an Error to throw, or a
 * function of the request). Like fetch, a cancelled request rejects. Like the
 * server, it dates an answer when a different one takes its place.
 */
function fakeSource(answers) {
  const requests = [];
  const dated = new Map();
  const dateOf = (dataset, value) => {
    const last = dated.get(dataset);
    if (last?.value !== value)
      dated.set(dataset, { value, at: last ? last.at + 1000 : NOW - MINUTE });
    return dated.get(dataset).at;
  };
  return {
    requests,
    getDataset(dataset, { signal, params = null } = {}) {
      requests.push({ dataset, params, signal });
      return new Promise((resolve, reject) => {
        if (signal?.aborted) {
          reject(signal.reason);
          return;
        }
        signal?.addEventListener('abort', () => reject(signal.reason), {
          once: true,
        });
        const answer = answers[dataset];
        Promise.resolve(
          typeof answer === 'function' ? answer({ params, signal }) : answer,
        ).then((value) => {
          if (value instanceof Error) reject(value);
          else if (value === undefined)
            reject(new Error('Sea data unavailable (HTTP 404)'));
          else resolve(snapshotOf(dataset, value, dateOf(dataset, value)));
        }, reject);
      });
    },
  };
}

function harness({
  descriptor = DESCRIPTOR,
  answers = { ...ANSWERS },
  altitude = 800_000,
  // [west, south, east, north], null when the horizon is in frame, or an
  // Error for a camera that cannot say.
  view = [-4.8, 50.2, 9.7, 59.6],
  // [lon, lat] under the camera.
  camera = [3, 56],
  selectable = true,
  external = true,
  globe = { show: true, ellipsoid: Cesium.Ellipsoid.WGS84 },
  // Whether a layer manager will initialize and switch the layer.
  managed = false,
} = {}) {
  const state = {
    now: NOW,
    altitude,
    view,
    camera,
    pick: undefined,
    ground: null,
    pointerFree: true,
    hit: null,
  };
  const primitives = [];
  const dataSources = [];
  const overlay = {
    entries: new Map(),
    options: new Map(),
    visible: new Map(),
    hitTests: [],
    fail: null,
  };
  const clicks = { handler: null, type: null, created: 0, destroyed: 0 };
  const owners = new Map();
  const opened = [];
  const renders = { count: 0 };
  const viewer = {
    scene: {
      primitives: {
        add(primitive) {
          primitives.push(primitive);
          return primitive;
        },
        remove(primitive) {
          const at = primitives.indexOf(primitive);
          if (at >= 0) primitives.splice(at, 1);
          return at >= 0;
        },
      },
      preRender: new Cesium.Event(),
      ...(globe ? { globe } : {}),
      pick: () => state.pick,
      requestRender() {
        renders.count += 1;
      },
    },
    dataSources: {
      add(dataSource) {
        dataSources.push(dataSource);
        return Promise.resolve(dataSource);
      },
      remove(dataSource) {
        const at = dataSources.indexOf(dataSource);
        if (at >= 0) dataSources.splice(at, 1);
        return at >= 0;
      },
    },
    camera: {
      get positionCartographic() {
        return { height: state.altitude };
      },
      get positionWC() {
        return Cesium.Cartesian3.fromDegrees(
          state.camera[0],
          state.camera[1],
          state.altitude,
        );
      },
      computeViewRectangle() {
        if (state.view instanceof Error) throw state.view;
        return state.view
          ? Cesium.Rectangle.fromDegrees(...state.view)
          : undefined;
      },
      moveEnd: new Cesium.Event(),
      // `ground` is the [lat, lon] under the pointer, or null off the globe.
      pickEllipsoid: () =>
        state.ground
          ? Cesium.Cartesian3.fromDegrees(state.ground[1], state.ground[0])
          : undefined,
    },
  };
  const source = fakeSource(answers);
  const layer = createMarineFeatureLayer({
    descriptor,
    source,
    overlayHost: {
      setEntries(sourceId, entries, options) {
        if (overlay.fail) throw overlay.fail;
        overlay.entries.set(sourceId, entries);
        overlay.options.set(sourceId, options);
      },
      setVisible(sourceId, visible) {
        overlay.visible.set(sourceId, visible);
      },
      clearSource(sourceId) {
        overlay.entries.set(sourceId, []);
      },
      hitTest(x, y, options) {
        overlay.hitTests.push({ x, y, options });
        return state.hit;
      },
    },
    ...(selectable
      ? {
          screenSpaceEventHandlerFactory(forViewer) {
            clicks.created += 1;
            clicks.viewer = forViewer;
            return {
              setInputAction(callback, type) {
                clicks.handler = callback;
                clicks.type = type;
              },
              destroy() {
                clicks.destroyed += 1;
                clicks.handler = null;
              },
            };
          },
          picking: {
            resolvePickId: (picked) => picked?.id ?? null,
            isOwnedByOtherLayer: (layerId, pickId) =>
              /^(other|sea:sea-other):/.test(String(pickId)),
            registerPickOwner: (layerId, predicate) =>
              owners.set(layerId, predicate),
            unregisterPickOwner: (layerId) => owners.delete(layerId),
          },
        }
      : {}),
    pointer: { isPointerFree: () => state.pointerFree },
    ...(external ? { openExternal: (url) => opened.push(url) } : {}),
    now: () => state.now,
  });
  if (!managed) layer.init(viewer);

  const labelSource = `sea:${descriptor.id}`;
  const cardSource = `sea:${descriptor.id}:selected`;
  return {
    layer,
    viewer,
    state,
    answers,
    requests: source.requests,
    overlay,
    clicks,
    owners,
    opened,
    renders,
    primitives,
    dataSources,
    labelSource,
    cardSource,
    pickId: (featureId) => `sea:${descriptor.id}:${featureId}`,
    /** The point primitives now drawn. */
    points() {
      const collection = primitives[0];
      return collection
        ? Array.from({ length: collection.length }, (_, index) =>
            collection.get(index),
          )
        : [];
    },
    /** The draped line entities now drawn. */
    shapes: () => (dataSources[0] ? dataSources[0].entities.values : []),
    labels: () => overlay.entries.get(labelSource) ?? [],
    card: () => overlay.entries.get(cardSource)?.[0] ?? null,
    /** A left click: on a picked object, on the globe at [lat, lon], or on nothing. */
    click({ pick = null, ground = null, at = { x: 320, y: 240 } } = {}) {
      state.pick = pick ? { id: pick } : undefined;
      state.ground = ground;
      clicks.handler({ position: at });
    },
    async start() {
      layer.enable();
      return layer.update();
    },
  };
}

const colorOf = (point) => point.color.withAlpha(1).toCssHexString();
const idsOf = (items) => items.map((item) => item.id);

// ── The area a view-scoped layer asks for ─────────────────────────────────

test('a view is grown outward to the grid, so small camera moves ask for the same box', () => {
  const view = { west: -1.3, east: 0.2, south: 50.1, north: 50.9 };
  assert.deepEqual(viewQueryBox(view), [-1.5, 50, 0.5, 51]);
  assert.deepEqual(
    viewQueryBox({ west: -1.45, east: 0.45, south: 50.01, north: 50.99 }),
    [-1.5, 50, 0.5, 51],
  );
  assert.deepEqual(
    viewQueryBox(view, { cellDeg: 2, maxSpanDeg: 30 }),
    [-2, 50, 2, 52],
  );
  assert.deepEqual(
    viewQueryBox(view, { cellDeg: 0.1, maxSpanDeg: 4 }),
    [-1.3, 50.1, 0.2, 50.9],
    'no floating-point tails: four decimals',
  );
  assert.equal(viewQueryBox(null), null);
  assert.equal(viewQueryBox(undefined, { cellDeg: 1 }), null);
});

test('a view too wide for the dataset, or with no area, asks for nothing', () => {
  const options = { cellDeg: 1, maxSpanDeg: 12 };
  assert.deepEqual(
    viewQueryBox({ west: 0, east: 12, south: 40, north: 52 }, options),
    [0, 40, 12, 52],
    'exactly the widest box allowed',
  );
  assert.equal(
    viewQueryBox({ west: 0, east: 12.1, south: 40, north: 52 }, options),
    null,
  );
  assert.equal(
    viewQueryBox({ west: 0, east: 5, south: 40, north: 52.1 }, options),
    null,
  );
  // Growing to the grid counts: 11.2° of view is 13° of grid here.
  assert.equal(
    viewQueryBox({ west: 0.9, east: 12.1, south: 40, north: 45 }, options),
    null,
  );
  assert.equal(
    viewQueryBox({ west: 3, east: 3, south: 40, north: 45 }, options),
    null,
  );
  assert.equal(
    viewQueryBox({ west: 3, east: 5, south: 45, north: 45 }, options),
    null,
  );
  // The default is half-degree cells and at most twelve degrees.
  assert.deepEqual(
    viewQueryBox({ west: 0, east: 12, south: 0, north: 12 }),
    [0, 0, 12, 12],
  );
  assert.equal(viewQueryBox({ west: 0, east: 12.2, south: 0, north: 1 }), null);
});

test('a box never leaves the globe', () => {
  const options = { cellDeg: 4, maxSpanDeg: 60 };
  assert.deepEqual(
    viewQueryBox({ west: -179, east: -170, south: -89, north: -80 }, options),
    [-180, -90, -168, -80],
  );
  assert.deepEqual(
    viewQueryBox({ west: 171, east: 179, south: 81, north: 89 }, options),
    [168, 80, 180, 90],
  );
});

test('a view across the antimeridian asks for its wider side', () => {
  const options = { cellDeg: 1, maxSpanDeg: 30 };
  // 170°E to 175°W: ten degrees lie west of the line, five east of it.
  assert.deepEqual(
    viewQueryBox(
      { west: 170, east: -175, south: -5, north: 5, crossesDateLine: true },
      options,
    ),
    [170, -5, 180, 5],
  );
  assert.deepEqual(
    viewQueryBox(
      { west: 175, east: -170, south: -5, north: 5, crossesDateLine: true },
      options,
    ),
    [-180, -5, -170, 5],
  );
  // Equal sides: the western one.
  assert.deepEqual(
    viewQueryBox(
      { west: 172, east: -172, south: 0, north: 4, crossesDateLine: true },
      options,
    ),
    [172, 0, 180, 4],
  );
  // The wider side can still be too wide.
  assert.equal(
    viewQueryBox(
      { west: 140, east: -175, south: -5, north: 5, crossesDateLine: true },
      options,
    ),
    null,
  );
});

test('an adaptive box is never too wide: its grid grows with the view', () => {
  const adaptive = { adaptive: true };
  // A cell is the smallest step that covers the view in at most four cells.
  assert.deepEqual(
    viewQueryBox({ west: 1.1, east: 1.9, south: 50.1, north: 50.7 }, adaptive),
    [1, 50, 2, 50.75],
  );
  assert.deepEqual(
    viewQueryBox({ west: 1.1, east: 4.1, south: 50.1, north: 51.9 }, adaptive),
    [1, 50, 5, 52],
  );
  // Exactly four cells wide is still that cell; a hair more is the next.
  assert.deepEqual(
    viewQueryBox({ west: 1, east: 5, south: 50, north: 52 }, adaptive),
    [1, 50, 5, 52],
  );
  assert.deepEqual(
    viewQueryBox({ west: 1, east: 5.01, south: 50, north: 52 }, adaptive),
    [0, 50, 6, 52],
  );
  // The taller side counts as much as the wider one.
  assert.deepEqual(
    viewQueryBox({ west: 1.1, east: 1.9, south: 40.2, north: 47.7 }, adaptive),
    [0, 40, 2, 48],
  );
  assert.deepEqual(
    viewQueryBox({ west: -62, east: 38, south: -12, north: 44 }, adaptive),
    [-90, -30, 60, 60],
  );
  // Beyond the coarsest grid there is nothing coarser.
  assert.deepEqual(
    viewQueryBox({ west: -150, east: 20, south: -50, north: 50 }, adaptive),
    [-150, -60, 30, 60],
  );
  // The whole globe is one request, not a refusal.
  assert.deepEqual(
    viewQueryBox({ west: -180, east: 180, south: -90, north: 90 }, adaptive),
    [-180, -90, 180, 90],
  );
  assert.deepEqual(
    viewQueryBox({ west: -170, east: 175, south: -80, north: 80 }, adaptive),
    [-180, -90, 180, 90],
  );
  assert.equal(
    viewQueryBox({ west: 1, east: 2, south: 50, north: 50 }, adaptive),
    null,
  );
  assert.equal(viewQueryBox(null, adaptive), null);
});

test('an adaptive box runs east past 180° so a Pacific view stays one box', () => {
  assert.deepEqual(
    viewQueryBox(
      { west: 170, east: -170, south: -5, north: 5, crossesDateLine: true },
      { adaptive: true },
    ),
    [170, -5, 190, 5],
  );
  assert.deepEqual(
    viewQueryBox(
      { west: 120, east: -110, south: -40, north: 40, crossesDateLine: true },
      { adaptive: true },
    ),
    [120, -60, 270, 60],
  );
});

// ── The point index a merging layer uses ──────────────────────────────────

/** A point `km` east and `kmNorth` north of another, on the layer's own flat-earth terms. */
const offset = (from, kmEast, kmNorth = 0) => ({
  lat: from.lat + kmNorth / 111.32,
  lon: from.lon + kmEast / (111.32 * Math.cos((from.lat * Math.PI) / 180)),
});

test('the point index finds a point within the radius and none beyond it', () => {
  const index = createPointIndex(1.5);
  const solent = { lat: 50.77, lon: -1.3 };
  assert.equal(index.has(solent), false, 'an empty index has nothing');
  index.add(solent);
  assert.equal(index.has(solent), true);
  for (const [east, north] of [
    [1.4, 0],
    [-1.4, 0],
    [0, 1.4],
    [0, -1.4],
    [1, 1],
    [-1, -1],
  ])
    assert.equal(
      index.has(offset(solent, east, north)),
      true,
      `${east} km east, ${north} km north`,
    );
  for (const [east, north] of [
    [1.6, 0],
    [-1.6, 0],
    [0, 1.6],
    [0, -1.6],
    [1.2, 1.2],
    [40, 0],
    [0, -300],
  ])
    assert.equal(
      index.has(offset(solent, east, north)),
      false,
      `${east} km east, ${north} km north`,
    );
});

test('the point index looks across its grid lines, the equator and the prime meridian', () => {
  // The grid is two radii wide; these neighbours fall in different cells.
  const radiusKm = 2;
  const cellDeg = (radiusKm / 111.32) * 2;
  for (const centre of [
    { lat: cellDeg * 10, lon: cellDeg * 10 },
    { lat: 0, lon: 0 },
    { lat: -cellDeg * 3, lon: -cellDeg * 7 },
  ]) {
    const index = createPointIndex(radiusKm);
    index.add({ lat: centre.lat - 0.0001, lon: centre.lon - 0.0001 });
    for (const [dLat, dLon] of [
      [0.0001, 0.0001],
      [0.0001, -0.0001],
      [-0.0001, 0.0001],
    ])
      assert.equal(
        index.has({ lat: centre.lat + dLat, lon: centre.lon + dLon }),
        true,
        JSON.stringify(centre),
      );
  }
});

test('the point index searches wider in longitude toward the poles', () => {
  // At 70°N a degree of longitude is a third of its length at the equator,
  // so 1.4 km east is more than one grid cell away.
  const index = createPointIndex(1.5);
  const station = { lat: 70, lon: 20 };
  index.add(station);
  const near = offset(station, 1.4);
  assert.ok(
    (near.lon - station.lon) / ((1.5 / 111.32) * 2) > 1,
    'the neighbour is beyond the adjacent cell',
  );
  assert.equal(index.has(near), true);
  assert.equal(index.has(offset(station, -1.4)), true);
  assert.equal(index.has(offset(station, 1.6)), false);
  assert.equal(index.has(offset(station, -1.6)), false);
});

test('the point index keeps every point it is given', () => {
  const index = createPointIndex(0.2);
  const platforms = [
    { lat: 61.2, lon: 1.8 },
    { lat: 61.2001, lon: 1.8001 },
    { lat: 58.4, lon: 1.9 },
    { lat: -33.9, lon: 151.3 },
  ];
  for (const platform of platforms) index.add(platform);
  for (const platform of platforms) assert.equal(index.has(platform), true);
  assert.equal(index.has({ lat: 61.21, lon: 1.8 }), false, '1.1 km away');
  assert.equal(index.has({ lat: 0, lon: 0 }), false);
});

// ── Construction and lifecycle ────────────────────────────────────────────

test('a layer needs a descriptor, a dataset source and an overlay host', () => {
  const source = fakeSource({});
  const overlayHost = {};
  assert.throws(() => createMarineFeatureLayer(), {
    name: 'TypeError',
    message: 'A sea layer needs a descriptor',
  });
  assert.throws(
    () => createMarineFeatureLayer({ descriptor: {}, source, overlayHost }),
    { name: 'TypeError', message: 'A sea layer needs a descriptor' },
  );
  assert.throws(
    () => createMarineFeatureLayer({ descriptor: DESCRIPTOR, overlayHost }),
    { name: 'TypeError', message: 'A sea layer needs a dataset source' },
  );
  assert.throws(
    () =>
      createMarineFeatureLayer({
        descriptor: DESCRIPTOR,
        source: { getSnapshot() {} },
        overlayHost,
      }),
    { name: 'TypeError', message: 'A sea layer needs a dataset source' },
  );
  assert.throws(
    () => createMarineFeatureLayer({ descriptor: DESCRIPTOR, source }),
    { name: 'TypeError', message: 'A sea layer needs an overlay host' },
  );
});

test('a layer carries its descriptor’s identity and refresh interval', () => {
  const { layer } = harness();
  assert.equal(layer.id, 'sea-fixture');
  assert.equal(layer.name, 'Fixture aids');
  assert.equal(layer.icon, '◈');
  assert.equal(layer.source, 'Fixture Hydrographic Office');
  assert.equal(layer.updateInterval, 15 * MINUTE, 'the default');
  assert.equal(
    harness({ descriptor: { ...DESCRIPTOR, updateInterval: 5 * MINUTE } }).layer
      .updateInterval,
    5 * MINUTE,
  );
  assert.equal(
    harness({ descriptor: { ...DESCRIPTOR, updateInterval: 0 } }).layer
      .updateInterval,
    0,
    'zero means never, not the default',
  );
});

test('a layer starts hidden, loads nothing until enabled and is initialized once', async () => {
  const h = harness();
  assert.equal(h.overlay.visible.get(h.labelSource), false);
  assert.equal(await h.layer.update(), false);
  assert.equal(h.requests.length, 0);
  assert.deepEqual(h.primitives, []);
  assert.deepEqual(h.dataSources, []);
  assert.deepEqual(h.layer.getFeatures(), []);
  assert.deepEqual(h.layer.getStats(), {
    count: 0,
    lastUpdate: null,
    error: null,
    stale: false,
    partial: false,
    sources: [],
  });
  assert.throws(
    () => h.layer.init(h.viewer),
    /sea-fixture layer is already initialized/,
  );
});

test('enabling puts a point collection, a line source, labels and a click handler in place', () => {
  const h = harness();
  h.layer.enable();
  assert.equal(h.primitives.length, 1);
  assert.ok(h.primitives[0] instanceof Cesium.PointPrimitiveCollection);
  assert.equal(h.primitives[0].show, true);
  assert.equal(h.dataSources.length, 1);
  assert.ok(h.dataSources[0] instanceof Cesium.CustomDataSource);
  assert.equal(h.dataSources[0].name, 'sea-sea-fixture');
  assert.equal(h.dataSources[0].show, true);
  assert.equal(h.overlay.visible.get(h.labelSource), true);
  assert.equal(h.overlay.visible.get(h.cardSource), true);
  assert.equal(h.clicks.created, 1);
  assert.equal(h.clicks.viewer, h.viewer);
  assert.equal(h.clicks.type, Cesium.ScreenSpaceEventType.LEFT_CLICK);
  // The layer owns exactly the picks that carry its prefix.
  const owns = h.owners.get('sea-fixture');
  assert.equal(owns('sea:sea-fixture:a1'), true);
  assert.equal(owns('sea:sea-fixture:c1#3'), true);
  assert.equal(owns('sea:sea-fixture-two:a1'), false);
  assert.equal(owns('sea-fixture:a1'), false);
  // Enabling twice sets nothing up twice.
  h.layer.enable();
  assert.equal(h.primitives.length, 1);
  assert.equal(h.dataSources.length, 1);
  assert.equal(h.clicks.created, 1);
  assert.equal(h.viewer.camera.moveEnd.numberOfListeners, 1);
  assert.equal(h.viewer.scene.preRender.numberOfListeners, 1);
});

test('an update reads every dataset once and draws a dot per feature in its kind’s style', async () => {
  const h = harness();
  assert.equal(await h.start(), true);
  assert.deepEqual(
    h.requests.map(({ dataset, params }) => ({ dataset, params })),
    [
      { dataset: 'north-sea-a', params: null },
      { dataset: 'north-sea-b', params: null },
    ],
  );
  assert.equal(h.requests[0].signal, h.requests[1].signal);
  assert.equal(h.requests[0].signal.aborted, false);

  const points = h.points();
  assert.deepEqual(idsOf(points), [
    'sea:sea-fixture:a1',
    'sea:sea-fixture:a2',
    'sea:sea-fixture:b1',
  ]);
  assert.deepEqual(points.map(colorOf), ['#fde047', '#f87171', '#f87171']);
  assert.deepEqual(
    points.map((point) => point.pixelSize),
    [9, 6, 6],
  );
  for (const point of points) {
    assert.equal(point.color.alpha, 0.95);
    assert.equal(point.show, true, 'on the near side of the globe');
  }
  assert.ok(
    Cesium.Cartesian3.equalsEpsilon(
      points[0].position,
      Cesium.Cartesian3.fromDegrees(2, 55),
      1e-9,
    ),
  );
  assert.deepEqual(h.shapes(), []);
  assert.deepEqual(idsOf(h.layer.getFeatures()), ['a1', 'a2', 'b1']);
  assert.deepEqual(h.layer.getStats(), {
    count: 3,
    lastUpdate: NOW,
    error: null,
    stale: false,
    partial: false,
    sources: [
      {
        id: 'north-sea-a',
        label: 'Label of north-sea-a',
        ok: true,
        stale: false,
        count: 2,
        fetchedAt: NOW - MINUTE,
        error: null,
        attribution: 'Credit of north-sea-a',
      },
      {
        id: 'north-sea-b',
        label: 'Label of north-sea-b',
        ok: true,
        stale: false,
        count: 1,
        fetchedAt: NOW - MINUTE,
        error: null,
        attribution: 'Credit of north-sea-b',
      },
    ],
  });
  assert.ok(h.renders.count > 0, 'the scene is asked to redraw');
});

test('each update replaces what the last one drew', async () => {
  const h = harness();
  await h.start();
  h.answers['north-sea-a'] = [FISHER];
  h.answers['north-sea-b'] = [feature('b2', 'light', 54, 3)];
  h.state.now = NOW + 15 * MINUTE;
  assert.equal(await h.layer.update(), true);
  assert.deepEqual(idsOf(h.layer.getFeatures()), ['a2', 'b2']);
  assert.deepEqual(idsOf(h.points()), [
    'sea:sea-fixture:a2',
    'sea:sea-fixture:b2',
  ]);
  assert.equal(h.layer.getStats().count, 2);
  assert.equal(h.layer.getStats().lastUpdate, NOW + 15 * MINUTE);
  assert.equal(h.primitives.length, 1, 'the same collection, redrawn');
});

test('disabling removes everything the layer put on the globe', async () => {
  const h = harness();
  await h.start();
  h.click({ pick: h.pickId('a1') });
  assert.ok(h.card());
  const signal = h.requests[0].signal;
  h.layer.disable();
  assert.deepEqual(h.primitives, []);
  assert.deepEqual(h.dataSources, []);
  assert.deepEqual(h.labels(), []);
  assert.equal(h.card(), null);
  assert.equal(h.overlay.visible.get(h.labelSource), false);
  assert.equal(h.overlay.visible.get(h.cardSource), false);
  assert.equal(h.clicks.destroyed, 1);
  assert.equal(h.clicks.handler, null);
  assert.equal(h.owners.size, 0);
  assert.equal(h.viewer.camera.moveEnd.numberOfListeners, 0);
  assert.equal(h.viewer.scene.preRender.numberOfListeners, 0);
  assert.deepEqual(h.layer.getFeatures(), []);
  assert.deepEqual(h.layer.getAnalystRecords(), []);
  assert.equal(h.layer.getStats().count, 0);
  assert.equal(signal.aborted, false, 'a finished request is left alone');
  assert.equal(await h.layer.update(), false, 'a disabled layer loads nothing');
  assert.equal(h.requests.length, 2);

  // Switched back on, it starts from nothing and loads again.
  assert.equal(await h.start(), true);
  assert.equal(h.primitives.length, 1);
  assert.equal(h.points().length, 3);
  assert.equal(h.card(), null, 'the old selection is not restored');
  assert.equal(h.clicks.created, 2);
});

test('an update overtaken by a newer one gives way to it and ends as it does', async () => {
  const first = gate();
  const h = harness({
    answers: { ...ANSWERS, 'north-sea-a': () => first.promise },
  });
  h.layer.enable();
  const slow = h.layer.update();
  h.answers['north-sea-a'] = [FISHER];
  const fast = h.layer.update();
  assert.equal(h.requests[0].signal.aborted, true);
  assert.equal(h.requests[2].signal.aborted, false);
  first.open([DOGGER]);
  assert.equal(await slow, true);
  assert.equal(await fast, true);
  assert.deepEqual(idsOf(h.layer.getFeatures()), ['a2', 'b1']);

  // However many overtake each other, and also when the last is turned down.
  const refused = harness({
    answers: {
      'north-sea-a': () => new Promise(() => {}),
      'north-sea-b': refusal('Sea data unavailable (HTTP 400)'),
    },
  });
  refused.layer.enable();
  const updates = [refused.layer.update(), refused.layer.update()];
  refused.answers['north-sea-a'] = refused.answers['north-sea-b'];
  updates.push(refused.layer.update());
  assert.deepEqual(await Promise.all(updates), [false, false, false]);
});

test('an answer that arrives after the layer was switched off draws nothing', async () => {
  for (const stop of ['disable', 'destroy']) {
    const pending = gate();
    const h = harness({
      answers: { ...ANSWERS, 'north-sea-a': () => pending.promise },
    });
    h.layer.enable();
    const update = h.layer.update();
    h.layer[stop]();
    assert.equal(h.requests[0].signal.aborted, true, stop);
    pending.open([DOGGER]);
    assert.equal(await update, false, stop);
    await flush();
    assert.deepEqual(h.primitives, [], stop);
    assert.deepEqual(h.layer.getFeatures(), [], stop);
    assert.equal(h.layer.getStats().count, 0, stop);
    assert.equal(h.layer.getStats().error, null, stop);
  }
});

test('destroying forgets the viewer, the data and the last status', async () => {
  const h = harness();
  const unsubscribed = [];
  h.layer.attachMapStackController({
    subscribe: () => () => unsubscribed.push(true),
  });
  let notified = 0;
  h.layer.setRowControlsListener(() => {
    notified += 1;
  });
  await h.start();
  assert.equal(notified, 1);
  h.layer.destroy();
  assert.deepEqual(h.primitives, []);
  assert.deepEqual(h.dataSources, []);
  assert.equal(h.owners.size, 0);
  assert.equal(h.clicks.destroyed, 1);
  assert.deepEqual(unsubscribed, [true]);
  assert.deepEqual(h.layer.getStats(), {
    count: 0,
    lastUpdate: null,
    error: null,
    stale: false,
    partial: false,
    sources: [],
  });
  assert.equal(await h.layer.update(), false);
  h.layer.setParams({ kinds: ['light'] });
  assert.equal(notified, 1, 'the panel listener is dropped');
  // A destroyed layer can be given a viewer again; its chips are as left.
  h.layer.init(h.viewer);
  assert.equal(await h.start(), true);
  assert.deepEqual(idsOf(h.points()), ['sea:sea-fixture:a1']);
  h.layer.setParams({ kinds: ['light', 'buoy', 'other'] });
  assert.equal(h.points().length, 3);
  assert.equal(h.clicks.created, 2);
  assert.equal(notified, 1);
});

// ── Several datasets, and what happens when some fail ─────────────────────

test('one dataset failing leaves the others on the globe and marks the layer partial', async () => {
  const h = harness({
    answers: {
      'north-sea-a': new Error('Sea data unavailable (HTTP 503)'),
      'north-sea-b': [SILVER],
    },
  });
  assert.equal(await h.start(), true);
  const stats = h.layer.getStats();
  assert.equal(stats.count, 1);
  assert.equal(stats.error, null);
  assert.equal(stats.partial, true);
  assert.equal(stats.stale, false);
  assert.equal(stats.lastUpdate, NOW);
  assert.deepEqual(stats.sources[0], {
    id: 'north-sea-a',
    label: 'north-sea-a',
    ok: false,
    stale: false,
    count: 0,
    error: 'Sea data unavailable (HTTP 503)',
  });
  assert.equal(stats.sources[1].ok, true);
  assert.equal(stats.sources[1].count, 1);
  assert.deepEqual(idsOf(h.points()), ['sea:sea-fixture:b1']);
  const controls = h.layer.getRowControls();
  assert.equal(
    controls.infoTitle,
    'north-sea-a: unavailable\nLabel of north-sea-b: 1',
  );
  assert.equal(controls.info, 'Credit of north-sea-b');
});

test('a first load in which every dataset fails is an error, and the layer stays on', async () => {
  const h = harness({
    answers: {
      'north-sea-a': new Error(`Upstream said: ${'x'.repeat(400)}`),
      'north-sea-b': new Error('Sea data rate limited (HTTP 429)'),
    },
  });
  assert.equal(await h.start(), true, 'on, so that it can ask again');
  const stats = h.layer.getStats();
  assert.equal(stats.error, `Upstream said: ${'x'.repeat(145)}`);
  assert.equal(stats.error.length, 160, 'a long message is cut');
  assert.equal(stats.count, 0);
  assert.equal(stats.stale, false);
  assert.equal(stats.partial, false);
  assert.equal(stats.lastUpdate, null, 'nothing has been loaded yet');
  assert.deepEqual(
    stats.sources.map((entry) => entry.error),
    [`Upstream said: ${'x'.repeat(145)}`, 'Sea data rate limited (HTTP 429)'],
  );
  assert.deepEqual(h.points(), []);
  assert.deepEqual(h.labels(), []);
  assert.deepEqual(h.layer.getFeatures(), []);
  // The next good answer clears the error.
  h.answers['north-sea-a'] = [DOGGER];
  h.answers['north-sea-b'] = [];
  assert.equal(await h.layer.update(), true);
  assert.equal(h.layer.getStats().error, null);
  assert.equal(h.layer.getStats().count, 1);
});

test('a layer that would be refused every time is turned down', async () => {
  const h = harness({
    answers: {
      'north-sea-a': refusal('Sea data unavailable (HTTP 400)'),
      'north-sea-b': refusal('Sea data unavailable (HTTP 404)'),
    },
  });
  assert.equal(await h.start(), false);
  assert.equal(h.layer.getStats().error, 'Sea data unavailable (HTTP 400)');
  // One of two refused: the other is shown without it.
  h.answers['north-sea-b'] = [SILVER];
  assert.equal(await h.layer.update(), true);
  assert.equal(h.layer.getStats().partial, true);
  assert.equal(h.layer.getStats().count, 1);
});

test('a dataset the server reports as failed counts as failed', async () => {
  const failed = { ok: false, error: 'upstream_timeout', fetchedAt: null };
  const h = harness({
    answers: { 'north-sea-a': failed, 'north-sea-b': { ok: false } },
  });
  await h.start();
  assert.equal(h.layer.getStats().error, 'upstream_timeout');
  assert.equal(h.layer.getStats().count, 0);
  // With no reason given the layer still says something.
  const silent = harness({
    answers: { 'north-sea-a': { ok: false }, 'north-sea-b': { ok: false } },
  });
  await silent.start();
  assert.equal(silent.layer.getStats().error, 'Sea data source unavailable');
});

test('a failed refresh keeps what is shown, marked as the old copy it is', async () => {
  const h = harness();
  await h.start();
  h.click({ pick: h.pickId('a1') });
  const [dot] = h.points();
  h.answers['north-sea-a'] = new Error('Sea data rate limited (HTTP 429)');
  h.answers['north-sea-b'] = {
    ok: false,
    error: 'upstream_timeout',
    fetchedAt: null,
  };
  h.state.now = NOW + 5 * MINUTE;
  assert.equal(await h.layer.update(), true);
  const { sources, ...stats } = h.layer.getStats();
  assert.deepEqual(stats, {
    count: 3,
    lastUpdate: NOW - MINUTE,
    error: null,
    stale: true,
    partial: false,
  });
  assert.deepEqual(
    sources.map(({ ok, stale, count, error }) => ({ ok, stale, count, error })),
    [
      {
        ok: false,
        stale: true,
        count: 2,
        error: 'Sea data rate limited (HTTP 429)',
      },
      { ok: false, stale: true, count: 1, error: 'upstream_timeout' },
    ],
  );
  assert.equal(
    h.layer.getRowControls().infoTitle,
    'Label of north-sea-a: stale\nLabel of north-sea-b: stale',
  );
  assert.equal(h.points().length, 3);
  assert.equal(h.points()[0], dot, 'nothing is drawn again');
  assert.equal(h.card().id, 'sea-card:sea-fixture:a1');

  // The next good answers take their place.
  h.answers['north-sea-a'] = [FISHER];
  h.answers['north-sea-b'] = [SILVER];
  assert.equal(await h.layer.update(), true);
  assert.equal(h.layer.getStats().stale, false);
  assert.equal(h.layer.getStats().lastUpdate, NOW + 5 * MINUTE);
  assert.deepEqual(idsOf(h.layer.getFeatures()), ['a2', 'b1']);
});

test('a dataset that fails while another answers keeps its features beside the new ones', async () => {
  const h = harness();
  await h.start();
  h.answers['north-sea-a'] = new Error('Sea data unavailable (HTTP 503)');
  h.answers['north-sea-b'] = [feature('b2', 'light', 54, 3)];
  assert.equal(await h.layer.update(), true);
  assert.deepEqual(idsOf(h.layer.getFeatures()), ['a1', 'a2', 'b2']);
  const stats = h.layer.getStats();
  assert.equal(stats.partial, true);
  assert.equal(stats.stale, false);
  assert.equal(stats.lastUpdate, NOW);
  assert.deepEqual(
    stats.sources.map(({ ok, stale, count }) => ({ ok, stale, count })),
    [
      { ok: false, stale: true, count: 2 },
      { ok: true, stale: false, count: 1 },
    ],
  );
});

test('what the server itself has let go of is not kept either', async () => {
  const gone = { ok: false, error: 'upstream_timeout', fetchedAt: null };
  for (const [label, first, next, partial] of [
    ['switched off', [DOGGER], { ...gone, error: 'disabled' }, false],
    [
      'an old copy grown too old',
      {
        ...gone,
        stale: true,
        fetchedAt: NOW - 90 * MINUTE,
        features: [DOGGER],
      },
      gone,
      true,
    ],
  ]) {
    const h = harness({
      answers: { 'north-sea-a': first, 'north-sea-b': [SILVER] },
    });
    await h.start();
    assert.deepEqual(idsOf(h.layer.getFeatures()), ['a1', 'b1'], label);
    h.answers['north-sea-a'] = next;
    assert.equal(await h.layer.update(), true, label);
    assert.deepEqual(idsOf(h.layer.getFeatures()), ['b1'], label);
    assert.equal(h.points().length, 1, label);
    assert.equal(h.layer.getStats().partial, partial, label);
  }
});

test('a dataset that lacks some of its sources is drawn and marked partial', async () => {
  const h = harness({
    answers: {
      'north-sea-a': { partial: true, features: [DOGGER, FISHER] },
      'north-sea-b': [SILVER],
    },
  });
  assert.equal(await h.start(), true);
  const stats = h.layer.getStats();
  assert.equal(stats.count, 3);
  assert.equal(stats.partial, true);
  assert.equal(stats.stale, false);
  assert.equal(stats.error, null);
  assert.equal(stats.lastUpdate, NOW);
  assert.equal(stats.sources[0].partial, true);
  assert.ok(!('partial' in stats.sources[1]));
  assert.equal(
    h.layer.getRowControls().infoTitle,
    'Label of north-sea-a: 2 · partial\nLabel of north-sea-b: 1',
  );
  // Whole again.
  h.answers['north-sea-a'] = [DOGGER, FISHER];
  await h.layer.update();
  assert.equal(h.layer.getStats().partial, false);
  assert.equal(
    h.layer.getRowControls().infoTitle,
    'Label of north-sea-a: 2\nLabel of north-sea-b: 1',
  );
});

test('data kept from before a failed refresh is shown as stale, dated when it was read', async () => {
  const h = harness({
    answers: {
      'north-sea-a': {
        ok: false,
        stale: true,
        error: 'upstream_timeout',
        fetchedAt: NOW - 90 * MINUTE,
        features: [DOGGER, FISHER],
      },
      'north-sea-b': {
        ok: false,
        stale: true,
        error: 'upstream_timeout',
        fetchedAt: NOW - 30 * MINUTE,
        features: [SILVER],
      },
    },
  });
  assert.equal(await h.start(), true);
  const stats = h.layer.getStats();
  assert.equal(stats.stale, true);
  assert.equal(stats.partial, false);
  assert.equal(stats.error, null);
  assert.equal(stats.count, 3);
  assert.equal(stats.lastUpdate, NOW - 30 * MINUTE, 'the newest kept answer');
  assert.deepEqual(
    stats.sources.map(({ ok, stale, count, error }) => ({
      ok,
      stale,
      count,
      error,
    })),
    [
      { ok: false, stale: true, count: 2, error: 'upstream_timeout' },
      { ok: false, stale: true, count: 1, error: 'upstream_timeout' },
    ],
  );
  assert.equal(h.points().length, 3);
  assert.equal(
    h.layer.getRowControls().infoTitle,
    'Label of north-sea-a: stale\nLabel of north-sea-b: stale',
  );
});

test('a fresh dataset beside a stale one makes the layer partial, not stale', async () => {
  const h = harness({
    answers: {
      'north-sea-a': [DOGGER],
      'north-sea-b': {
        ok: false,
        stale: true,
        error: 'upstream_timeout',
        fetchedAt: NOW - 30 * MINUTE,
        features: [SILVER],
      },
    },
  });
  assert.equal(await h.start(), true);
  const stats = h.layer.getStats();
  assert.equal(stats.stale, false);
  assert.equal(stats.partial, true);
  assert.equal(stats.count, 2);
  assert.equal(stats.lastUpdate, NOW);
});

test('a dataset that is switched off is neither a failure nor a gap', async () => {
  const off = { ok: false, error: 'disabled', fetchedAt: null };
  const h = harness({
    answers: { 'north-sea-a': [DOGGER], 'north-sea-b': off },
  });
  assert.equal(await h.start(), true);
  assert.equal(h.layer.getStats().partial, false);
  assert.equal(h.layer.getStats().error, null);
  assert.equal(h.layer.getStats().count, 1);
  // Nothing but switched-off datasets is an empty layer, not an error.
  const none = harness({ answers: { 'north-sea-a': off, 'north-sea-b': off } });
  assert.equal(await none.start(), true);
  assert.deepEqual(
    (({ count, error, stale, partial }) => ({ count, error, stale, partial }))(
      none.layer.getStats(),
    ),
    { count: 0, error: null, stale: false, partial: false },
  );
});

test('a feature two datasets both list is drawn once, from the first', async () => {
  const h = harness({
    answers: {
      'north-sea-a': [DOGGER, FISHER],
      'north-sea-b': [
        { ...DOGGER, kind: 'buoy', name: 'Dogger again' },
        SILVER,
      ],
    },
  });
  await h.start();
  assert.deepEqual(idsOf(h.layer.getFeatures()), ['a1', 'a2', 'b1']);
  assert.equal(h.layer.getFeatures()[0].name, 'Dogger Light');
  assert.deepEqual(
    h.layer.getStats().sources.map((entry) => entry.count),
    [2, 1],
  );
  assert.equal(h.layer.getStats().count, 3);
});

test('a kind the layer does not know is drawn as “other” when it has one', async () => {
  const h = harness({
    answers: {
      'north-sea-a': [
        feature('w1', 'wreck', 54, 3),
        feature('w2', 'constructor', 54.5, 3),
        feature('w3', 'toString', 54.6, 3),
        DOGGER,
      ],
      'north-sea-b': [],
    },
  });
  await h.start();
  assert.deepEqual(
    h.layer.getFeatures().map(({ id, kind }) => [id, kind]),
    [
      ['w1', 'other'],
      ['w2', 'other'],
      ['w3', 'other'],
      ['a1', 'light'],
    ],
  );
  assert.deepEqual(h.points().map(colorOf), [
    '#6b7785',
    '#6b7785',
    '#6b7785',
    '#fde047',
  ]);
  assert.equal(h.layer.getStats().sources[0].count, 4);
});

test('a kind the layer does not know is left out when it has no “other”', async () => {
  const { other: _other, ...kinds } = DESCRIPTOR.kinds;
  const h = harness({
    descriptor: { ...DESCRIPTOR, kinds },
    answers: {
      'north-sea-a': [
        feature('w1', 'wreck', 54, 3),
        feature('w2', 'constructor', 54.5, 3),
        DOGGER,
      ],
      'north-sea-b': [feature('w3', 'other', 54, 4), SILVER],
    },
  });
  await h.start();
  assert.deepEqual(idsOf(h.layer.getFeatures()), ['a1', 'b1']);
  assert.deepEqual(
    h.layer.getStats().sources.map((entry) => entry.count),
    [1, 1],
    'what was left out is not counted',
  );
  assert.equal(h.layer.getStats().count, 2);
});

test('a failure while drawing is reported on the row, not thrown at the caller', async (t) => {
  const warnings = t.mock.method(console, 'warn', () => {});
  const h = harness();
  h.layer.enable();
  h.overlay.fail = new Error('overlay host is gone');
  assert.equal(await h.layer.update(), false);
  assert.equal(h.layer.getStats().error, 'overlay host is gone');
  assert.equal(h.layer.getStats().stale, false);
  assert.equal(warnings.mock.callCount(), 1);
  assert.match(warnings.mock.calls[0].arguments[0], /\[Data:sea-fixture\]/);
  h.overlay.fail = null;
  assert.equal(await h.layer.update(), true);
  assert.equal(h.layer.getStats().error, null);
  assert.equal(h.labels().length, 3, 'what had failed to draw is drawn');
});

// ── Asking again ──────────────────────────────────────────────────────────

const DOWN = new Error('Sea data unavailable (HTTP 503)');

test('a load that missed something is made again after a minute, then not any more', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const [label, missing] of [
    ['every dataset failed', { 'north-sea-a': DOWN, 'north-sea-b': DOWN }],
    ['one failed', { ...ANSWERS, 'north-sea-a': DOWN }],
    [
      'the server has nothing for one',
      { ...ANSWERS, 'north-sea-a': { ok: false, error: 'upstream_timeout' } },
    ],
    [
      'one lacks some of its sources',
      { ...ANSWERS, 'north-sea-a': { partial: true, features: [DOGGER] } },
    ],
  ]) {
    const h = harness({ answers: missing });
    assert.equal(await h.start(), true, label);
    Object.assign(h.answers, ANSWERS);
    t.mock.timers.tick(MINUTE - 1);
    await flush();
    assert.equal(h.requests.length, 2, label);
    t.mock.timers.tick(1);
    await flush();
    assert.equal(h.requests.length, 4, label);
    assert.equal(h.points().length, 3, label);
    const { error, partial, stale } = h.layer.getStats();
    assert.deepEqual(
      { error, partial, stale },
      { error: null, partial: false, stale: false },
      label,
    );
    t.mock.timers.tick(60 * MINUTE);
    await flush();
    assert.equal(h.requests.length, 4, label);
  }
});

test('each further failure is waited out twice as long, up to a quarter of an hour', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness({ answers: { ...ANSWERS, 'north-sea-a': DOWN } });
  const askedAfter = async (minutes) => {
    const before = h.requests.length;
    t.mock.timers.tick(minutes * MINUTE - 1);
    await flush();
    assert.equal(h.requests.length, before, `before ${minutes} minutes`);
    t.mock.timers.tick(1);
    await flush();
    assert.equal(h.requests.length, before + 2, `after ${minutes} minutes`);
  };
  await h.start();
  for (const minutes of [1, 2, 4, 8, 15, 15]) await askedAfter(minutes);
  // One good load, and the count starts over.
  h.answers['north-sea-a'] = [DOGGER];
  await askedAfter(15);
  h.answers['north-sea-a'] = DOWN;
  await h.layer.update();
  await askedAfter(1);
});

test('a source that says when to ask again is asked then, within bounds', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const limited = (retryAfterMs) =>
    Object.assign(new Error('Sea data rate limited (HTTP 429)'), {
      retryable: true,
      retryAfterMs,
    });
  for (const [waits, expected] of [
    [[15_000], 15_000],
    [[15_000, 40_000], 40_000],
    [[200], 5_000],
    [[60 * MINUTE], 15 * MINUTE],
    [[0], MINUTE],
  ]) {
    const label = waits.join(' and ');
    const h = harness({
      answers: {
        'north-sea-a': limited(waits[0]),
        'north-sea-b': waits.length > 1 ? limited(waits[1]) : [SILVER],
      },
    });
    await h.start();
    t.mock.timers.tick(expected - 1);
    await flush();
    assert.equal(h.requests.length, 2, label);
    t.mock.timers.tick(1);
    await flush();
    assert.equal(h.requests.length, 4, label);
    h.layer.disable();
  }
});

test('a newer load, or the layer going off, takes the place of the one planned', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const stop of ['update', 'disable', 'destroy']) {
    const h = harness({ answers: { ...ANSWERS, 'north-sea-a': DOWN } });
    await h.start();
    h.answers['north-sea-a'] = [DOGGER];
    await h.layer[stop]();
    const asked = h.requests.length;
    t.mock.timers.tick(60 * MINUTE);
    await flush();
    assert.equal(h.requests.length, asked, stop);
  }
});

test('a dataset that would be refused every time is not asked for again', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness({
    answers: { ...ANSWERS, 'north-sea-a': refusal('Sea data unavailable') },
  });
  await h.start();
  t.mock.timers.tick(60 * MINUTE);
  await flush();
  assert.equal(h.requests.length, 2);
});

test('after a failure the manager makes the next load, so its note of the error goes too', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(console, 'warn', () => {});
  const h = harness({
    managed: true,
    answers: { 'north-sea-a': DOWN, 'north-sea-b': DOWN },
  });
  const manager = new LayerLifecycle(h.viewer);
  manager.register(h.layer);
  h.layer.attachDataManager(manager);
  const row = () => manager.getAll()[0].stats;
  assert.equal(await manager.setEnabled('sea-fixture', true), true);
  assert.equal(row().error, 'Sea data unavailable (HTTP 503)');
  assert.equal(await manager.refreshLayer('sea-fixture'), false);
  assert.equal(
    row().managerRefreshError,
    'Sea data unavailable (HTTP 503)',
    'noted by the manager as well',
  );
  Object.assign(h.answers, ANSWERS);
  t.mock.timers.tick(2 * MINUTE);
  await flush();
  assert.equal(row().error, null);
  assert.equal(row().managerRefreshError, null);
  assert.equal(row().count, 3);
  await manager.destroyAll();
});

test('a saved copy is asked after again while a newer answer is on its way, without a word', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness({
    answers: {
      ...ANSWERS,
      'north-sea-a': { refreshing: true, features: [DOGGER, FISHER] },
    },
  });
  let notified = 0;
  h.layer.setRowControlsListener(() => {
    notified += 1;
  });
  await h.start();
  const row = h.layer.getStats();
  const [dot] = h.points();
  assert.ok(!('refreshing' in row));
  for (let ask = 1; ask <= 5; ask += 1) {
    h.state.now += 15_000;
    t.mock.timers.tick(14_999);
    await flush();
    assert.equal(h.requests.length, 2 * ask, `before ask ${ask}`);
    t.mock.timers.tick(1);
    await flush();
    assert.equal(h.requests.length, 2 * ask + 2, `ask ${ask}`);
    assert.deepEqual(h.layer.getStats(), row);
    assert.equal(h.points()[0], dot);
  }
  assert.equal(notified, 1, 'for the first load only');
  // Five in a row is enough. The layer's next refresh starts them again.
  t.mock.timers.tick(60 * MINUTE);
  await flush();
  assert.equal(h.requests.length, 12);
  await h.layer.update();
  t.mock.timers.tick(15_000);
  await flush();
  assert.equal(h.requests.length, 16);

  // The newer answer is shown when it comes, and ends the asking.
  h.answers['north-sea-a'] = [FISHER];
  h.state.now += 15_000;
  t.mock.timers.tick(15_000);
  await flush();
  assert.equal(h.requests.length, 18);
  assert.deepEqual(idsOf(h.layer.getFeatures()), ['a2', 'b1']);
  assert.equal(h.layer.getStats().lastUpdate, h.state.now);
  t.mock.timers.tick(60 * MINUTE);
  await flush();
  assert.equal(h.requests.length, 18);
});

test('what is missing is still asked for once no newer answer is on its way', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness({
    answers: {
      'north-sea-a': DOWN,
      'north-sea-b': { refreshing: true, features: [SILVER] },
    },
  });
  await h.start();
  h.answers['north-sea-b'] = [SILVER];
  t.mock.timers.tick(15_000);
  await flush();
  assert.equal(h.requests.length, 4);
  // That quiet ask was no second failure: the wait is still one minute.
  t.mock.timers.tick(MINUTE);
  await flush();
  assert.equal(h.requests.length, 6);
});

test('an answer that has not changed is not drawn again', async () => {
  const h = harness();
  await h.start();
  h.click({ pick: h.pickId('a1') });
  const [dot] = h.points();
  h.state.now = NOW + 15 * MINUTE;
  assert.equal(await h.layer.update(), true);
  assert.equal(h.points()[0], dot);
  assert.equal(h.layer.getStats().lastUpdate, NOW + 15 * MINUTE);
  assert.equal(h.card().details[0], 'Observed: 27 minutes ago');
  // A newer answer is drawn, whatever it holds.
  h.answers['north-sea-a'] = [DOGGER, FISHER];
  await h.layer.update();
  assert.notEqual(h.points()[0], dot);

  // One with no date cannot be told from the last, so it is drawn too.
  h.answers['north-sea-a'] = { fetchedAt: null, features: [DOGGER] };
  await h.layer.update();
  const [undated] = h.points();
  await h.layer.update();
  assert.notEqual(h.points()[0], undated);
});

// ── Merging datasets that list the same thing ─────────────────────────────

const REGISTER = [
  feature('r1', 'light', 56, 3, { name: 'Register one' }),
  feature('r2', 'light', 56.5, 3.5, { name: 'Register two' }),
];
const MERGING = Object.freeze({
  ...DESCRIPTOR,
  id: 'sea-fixture-merge',
  datasets: ['register', 'survey', 'extra'],
  merge: { radiusKm: 1.5, drop: ['survey'] },
});
/** About 0.64 km from r1. */
const NEAR_R1 = { lat: 56.005, lon: 3.005 };
const LINE_AT_R2 = {
  type: 'lines',
  paths: [
    [
      [3.4, 56.4],
      [3.6, 56.6],
    ],
  ],
};

test('a point from a dropped dataset is left out when an earlier dataset has one close by', async () => {
  const h = harness({
    descriptor: MERGING,
    answers: {
      register: REGISTER,
      survey: [
        feature('s-dup', 'buoy', NEAR_R1.lat, NEAR_R1.lon),
        feature('s-far', 'buoy', 56.2, 3),
        // Two of its own points, a hundred metres apart.
        feature('s-x', 'buoy', 57, 4),
        feature('s-y', 'buoy', 57.0005, 4.001),
        // A line whose anchor sits exactly on r2.
        feature('s-line', 'buoy', 56.5, 3.5, { geometry: LINE_AT_R2 }),
      ],
      // Not in `drop`: kept even though it is beside s-far.
      extra: [feature('e1', 'buoy', 56.2005, 3.0005)],
    },
  });
  assert.equal(await h.start(), true);
  assert.deepEqual(idsOf(h.layer.getFeatures()), [
    'r1',
    'r2',
    's-far',
    's-x',
    's-y',
    's-line',
    'e1',
  ]);
  const stats = h.layer.getStats();
  assert.deepEqual(
    stats.sources.map(({ id, count }) => [id, count]),
    [
      ['register', 2],
      ['survey', 4],
      ['extra', 1],
    ],
    'each source counts what was kept',
  );
  assert.equal(stats.count, 7);
  assert.equal(h.layer.getRowControls().legend[1].count, 5, 'buoys kept');
});

test('a dropped dataset yields to every dataset before it, never to one after it', async () => {
  const answers = {
    register: REGISTER,
    survey: [feature('s-far', 'buoy', 56.2, 3)],
    extra: [
      feature('e-by-survey', 'buoy', 56.2005, 3.0005),
      feature('e-by-register', 'buoy', NEAR_R1.lat, NEAR_R1.lon),
      feature('e-alone', 'buoy', 58, 2),
    ],
  };
  const both = harness({
    descriptor: {
      ...MERGING,
      merge: { radiusKm: 1.5, drop: ['survey', 'extra'] },
    },
    answers: { ...answers },
  });
  await both.start();
  assert.deepEqual(idsOf(both.layer.getFeatures()), [
    'r1',
    'r2',
    's-far',
    'e-alone',
  ]);
  assert.deepEqual(
    both.layer.getStats().sources.map((entry) => entry.count),
    [2, 1, 1],
  );

  // Only `extra` yields: the survey point beside e-by-survey stays, because
  // extra comes after it.
  const last = harness({
    descriptor: { ...MERGING, merge: { radiusKm: 1.5, drop: ['extra'] } },
    answers: {
      ...answers,
      survey: [
        feature('s-far', 'buoy', 56.2, 3),
        feature('s-dup', 'buoy', NEAR_R1.lat, NEAR_R1.lon),
      ],
    },
  });
  await last.start();
  assert.deepEqual(idsOf(last.layer.getFeatures()), [
    'r1',
    'r2',
    's-far',
    's-dup',
    'e-alone',
  ]);
});

test('merging follows the order of the descriptor, whichever dataset answers first', async () => {
  const register = gate();
  const h = harness({
    descriptor: MERGING,
    answers: {
      register: () => register.promise,
      survey: [feature('s-dup', 'buoy', NEAR_R1.lat, NEAR_R1.lon)],
      extra: [],
    },
  });
  h.layer.enable();
  const update = h.layer.update();
  await flush();
  register.open(REGISTER);
  assert.equal(await update, true);
  assert.deepEqual(idsOf(h.layer.getFeatures()), ['r1', 'r2']);
});

test('only points yield, and only to points', async () => {
  const h = harness({
    descriptor: MERGING,
    answers: {
      // The register lists r2 as a line, not a point.
      register: [REGISTER[0], { ...REGISTER[1], geometry: LINE_AT_R2 }],
      survey: [
        // A point on the register's line anchor: kept, a line is not a point.
        feature('s-on-line', 'buoy', 56.5, 3.5),
        // A line anchored beside the register's point r1: kept.
        feature('s-line', 'buoy', NEAR_R1.lat, NEAR_R1.lon, {
          geometry: LINE_AT_R2,
        }),
        // A point beside its own dataset's line anchor: kept.
        feature('s-by-own-line', 'buoy', 56.0055, 3.0055),
      ],
      extra: [],
    },
  });
  await h.start();
  assert.deepEqual(idsOf(h.layer.getFeatures()), [
    'r1',
    'r2',
    's-on-line',
    's-line',
  ]);
  assert.equal(
    h.layer.getStats().sources[1].count,
    2,
    's-by-own-line is beside r1, a point of the register',
  );
});

test('a dataset that failed, or whose points the layer cannot draw, thins nothing', async () => {
  const { other: _other, ...kinds } = DESCRIPTOR.kinds;
  const h = harness({
    descriptor: { ...MERGING, kinds },
    answers: {
      register: [feature('r-unknown', 'wreck', 56, 3)],
      survey: [feature('s-dup', 'buoy', NEAR_R1.lat, NEAR_R1.lon)],
      extra: [],
    },
  });
  await h.start();
  assert.deepEqual(idsOf(h.layer.getFeatures()), ['s-dup']);

  const failed = harness({
    descriptor: MERGING,
    answers: {
      register: new Error('Sea data unavailable (HTTP 503)'),
      survey: [feature('s-dup', 'buoy', NEAR_R1.lat, NEAR_R1.lon)],
      extra: [],
    },
  });
  await failed.start();
  assert.deepEqual(idsOf(failed.layer.getFeatures()), ['s-dup']);
  assert.equal(failed.layer.getStats().partial, true);
});

test('a merge needs a radius and a list of datasets to drop from', async () => {
  for (const merge of [
    { radiusKm: 0, drop: ['survey'] },
    { radiusKm: -1, drop: ['survey'] },
    { radiusKm: 1.5 },
    { radiusKm: 1.5, drop: 'survey' },
    { drop: ['survey'] },
    { radiusKm: 1.5, drop: [] },
    { radiusKm: 1.5, drop: ['register'] },
    null,
  ]) {
    const h = harness({
      descriptor: { ...MERGING, merge },
      answers: {
        register: REGISTER,
        survey: [feature('s-dup', 'buoy', NEAR_R1.lat, NEAR_R1.lon)],
        extra: [],
      },
    });
    await h.start();
    assert.deepEqual(
      idsOf(h.layer.getFeatures()),
      ['r1', 'r2', 's-dup'],
      JSON.stringify(merge),
    );
  }
});

test('the catalog’s tide gauges drop an IOC gauge that sits on a CO-OPS station', async () => {
  const tides = seaLayerById('sea-tides');
  assert.deepEqual(tides.merge.drop, ['ioc-sea-level']);
  const [national, network] = tides.datasets;
  const kind = Object.keys(tides.kinds)[0];
  const h = harness({
    descriptor: tides,
    view: [-124.8, 36.2, -120.3, 39.6],
    camera: [-122.5, 37.8],
    answers: {
      [national]: [
        feature('coops:9414290', kind, 37.8063, -122.4659, {
          name: 'San Francisco',
          props: { station: '9414290' },
        }),
      ],
      [network]: [
        // The same tide gauge in the other network, 300 m away.
        feature('ioc:sfo', kind, 37.8085, -122.4675, {
          name: 'San Francisco (IOC)',
          props: { source: 'IOC' },
        }),
        feature('ioc:mty', kind, 36.605, -121.888, {
          name: 'Monterey (IOC)',
          props: { source: 'IOC' },
        }),
      ],
    },
  });
  assert.equal(await h.start(), true);
  assert.deepEqual(idsOf(h.layer.getFeatures()), ['coops:9414290', 'ioc:mty']);
  assert.deepEqual(
    h.layer.getStats().sources.map(({ id, count }) => [id, count]),
    [
      [national, 1],
      [network, 1],
    ],
  );
});

// ── Which feed a feature came from ────────────────────────────────────────

test('a layer that names its feeds stamps each feature with the one it came from', async () => {
  const h = harness({
    descriptor: {
      ...DESCRIPTOR,
      sourceNames: { 'north-sea-a': 'Board A', 'north-sea-b': 'Board B' },
    },
  });
  await h.start();
  assert.deepEqual(
    h.layer.getFeatures().map(({ id, dataset }) => [id, dataset]),
    [
      ['a1', 'north-sea-a'],
      ['a2', 'north-sea-a'],
      ['b1', 'north-sea-b'],
    ],
  );
  h.click({ pick: h.pickId('b1') });
  assert.equal(h.card().details.at(-1), 'Board B · 53.5000, 1.5000');
  h.click({ pick: h.pickId('a2') });
  assert.equal(h.card().details.at(-1), 'Board A · 57.0000, 5.0000');
  // The analyst record is the feature's own columns, not its bookkeeping.
  assert.ok(!('dataset' in h.layer.getAnalystRecords()[0]));
});

test('a feed the layer has no name for, and a layer with no names, show the layer’s source', async () => {
  const partial = harness({
    descriptor: { ...DESCRIPTOR, sourceNames: { 'north-sea-a': 'Board A' } },
  });
  await partial.start();
  partial.click({ pick: partial.pickId('b1') });
  assert.equal(
    partial.card().details.at(-1),
    'Fixture Hydrographic Office · 53.5000, 1.5000',
  );

  const plain = harness();
  await plain.start();
  for (const record of plain.layer.getFeatures())
    assert.ok(!('dataset' in record), record.id);
  plain.click({ pick: plain.pickId('b1') });
  assert.equal(
    plain.card().details.at(-1),
    'Fixture Hydrographic Office · 53.5000, 1.5000',
  );
});

// ── Layers that load only the area in view ────────────────────────────────

const VIEW_SCOPED = Object.freeze({
  ...DESCRIPTOR,
  id: 'sea-fixture-view',
  view: { maxAltitudeM: 1_000_000, cellDeg: 1, maxSpanDeg: 12 },
});
/** Snaps to the box -2,52,7,59. */
const NORTH_SEA_VIEW = [-1.8, 52.2, 6.7, 58.6];

test('a view-scoped layer asks every dataset for the box around the view', async () => {
  const h = harness({ descriptor: VIEW_SCOPED, view: NORTH_SEA_VIEW });
  assert.equal(await h.start(), true);
  assert.deepEqual(
    h.requests.map(({ dataset, params }) => ({ dataset, params })),
    [
      { dataset: 'north-sea-a', params: { bbox: '-2,52,7,59' } },
      { dataset: 'north-sea-b', params: { bbox: '-2,52,7,59' } },
    ],
  );
  assert.equal(h.layer.getStats().count, 3);
  assert.equal(
    h.layer.getRowControls().info,
    'Credit of north-sea-a · Credit of north-sea-b',
  );
});

test('a view too high, too wide or with the horizon in frame says “zoom in” and loads nothing', async () => {
  for (const [label, change] of [
    ['too high', { altitude: 1_000_001 }],
    ['no altitude to go by', { altitude: Number.NaN }],
    ['too wide', { view: [-20.2, 30.1, 20.3, 58.6] }],
    ['horizon in frame', { view: null }],
    ['a camera that cannot say', { view: new Error('no view rectangle') }],
  ]) {
    const h = harness({
      descriptor: VIEW_SCOPED,
      view: NORTH_SEA_VIEW,
      ...change,
    });
    assert.equal(await h.start(), true, label);
    assert.equal(h.requests.length, 0, label);
    assert.deepEqual(
      h.layer.getStats(),
      {
        count: 0,
        lastUpdate: NOW,
        error: null,
        stale: false,
        partial: false,
        sources: [],
      },
      label,
    );
    const controls = h.layer.getRowControls();
    assert.equal(controls.info, 'Zoom in to load this layer', label);
    assert.equal(controls.infoTitle, '', label);
    assert.deepEqual(h.points(), [], label);
  }
  // Exactly at the ceiling still loads.
  const edge = harness({
    descriptor: VIEW_SCOPED,
    view: NORTH_SEA_VIEW,
    altitude: 1_000_000,
  });
  await edge.start();
  assert.equal(edge.requests.length, 2);
});

test('zooming out clears a view-scoped layer; zooming back in reloads it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness({ descriptor: VIEW_SCOPED, view: NORTH_SEA_VIEW });
  await h.start();
  h.click({ pick: h.pickId('a1') });
  assert.equal(h.points().length, 3);
  assert.ok(h.card());

  h.state.altitude = 4_000_000;
  h.viewer.camera.moveEnd.raiseEvent();
  t.mock.timers.tick(350);
  await flush();
  assert.equal(h.requests.length, 2, 'nothing is asked for from up there');
  assert.deepEqual(h.points(), []);
  assert.deepEqual(h.layer.getFeatures(), []);
  assert.equal(h.card(), null, 'the selected feature went with the rest');
  assert.equal(h.layer.getStats().count, 0);
  assert.equal(h.layer.getRowControls().info, 'Zoom in to load this layer');
  assert.deepEqual(
    h.layer.getRowControls().legend.map((entry) => entry.count),
    [0, 0, 0],
  );

  h.state.altitude = 600_000;
  h.viewer.camera.moveEnd.raiseEvent();
  t.mock.timers.tick(350);
  await flush();
  assert.equal(h.requests.length, 4);
  assert.equal(h.points().length, 3);
  assert.notEqual(h.layer.getRowControls().info, 'Zoom in to load this layer');
});

test('the camera coming to rest reloads a view-scoped layer only when its box changed', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness({ descriptor: VIEW_SCOPED, view: NORTH_SEA_VIEW });
  await h.start();
  assert.equal(h.requests.length, 2);

  // A nudge inside the same grid cells: the answer already held is reused.
  h.state.view = [-1.6, 52.4, 6.9, 58.9];
  h.viewer.camera.moveEnd.raiseEvent();
  t.mock.timers.tick(350);
  await flush();
  assert.equal(h.requests.length, 2);

  // A pan into new cells, once the camera has been still for 350 ms.
  h.state.view = [1.2, 53.2, 9.7, 59.6];
  h.viewer.camera.moveEnd.raiseEvent();
  t.mock.timers.tick(349);
  await flush();
  assert.equal(h.requests.length, 2, 'not before the camera has settled');
  t.mock.timers.tick(1);
  await flush();
  assert.deepEqual(
    h.requests.slice(2).map(({ dataset, params }) => ({ dataset, params })),
    [
      { dataset: 'north-sea-a', params: { bbox: '1,53,10,60' } },
      { dataset: 'north-sea-b', params: { bbox: '1,53,10,60' } },
    ],
  );
});

test('a moving camera is waited out: one reload after it has been still', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness({ descriptor: VIEW_SCOPED, view: NORTH_SEA_VIEW });
  await h.start();
  for (const west of [0.2, 1.2, 2.2]) {
    h.state.view = [west, 53.2, west + 8.5, 59.6];
    h.viewer.camera.moveEnd.raiseEvent();
    t.mock.timers.tick(200);
  }
  await flush();
  assert.equal(h.requests.length, 2, 'still moving');
  t.mock.timers.tick(150);
  await flush();
  assert.equal(h.requests.length, 4, 'one reload, for where it stopped');
  assert.deepEqual(h.requests[2].params, { bbox: '2,53,11,60' });
});

test('a layer switched off while the camera settles does not reload', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness({ descriptor: VIEW_SCOPED, view: NORTH_SEA_VIEW });
  await h.start();
  h.state.view = [1.2, 53.2, 9.7, 59.6];
  h.viewer.camera.moveEnd.raiseEvent();
  h.layer.disable();
  t.mock.timers.tick(1000);
  await flush();
  assert.equal(h.requests.length, 2);
  assert.deepEqual(h.primitives, []);
});

test('a camera that rests while its area is still loading leaves that load alone', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const answer = gate();
  const h = harness({
    descriptor: VIEW_SCOPED,
    view: NORTH_SEA_VIEW,
    answers: { ...ANSWERS, 'north-sea-a': () => answer.promise },
  });
  h.layer.enable();
  const update = h.layer.update();
  for (let rest = 0; rest < 3; rest += 1) {
    h.viewer.camera.moveEnd.raiseEvent();
    t.mock.timers.tick(350);
    await flush();
  }
  assert.equal(h.requests.length, 2);
  assert.equal(h.requests[0].signal.aborted, false);
  answer.open([DOGGER]);
  assert.equal(await update, true);
  assert.deepEqual(idsOf(h.layer.getFeatures()), ['a1', 'b1']);
});

test('a layer switched on while the camera moves stays on and loads where it stops', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const answers = [];
  const h = harness({
    managed: true,
    descriptor: VIEW_SCOPED,
    view: NORTH_SEA_VIEW,
    answers: {
      'north-sea-a': () => {
        answers.push(gate());
        return answers.at(-1).promise;
      },
      'north-sea-b': [],
    },
  });
  const manager = new LayerLifecycle(h.viewer);
  manager.register(h.layer);
  h.layer.attachDataManager(manager);
  const refused = [];
  manager.subscribe((change) => {
    if (change.type === 'visibility-failed') refused.push(change);
  });
  const switched = manager.setEnabled('sea-fixture-view', true);
  await flush();
  assert.equal(answers.length, 1);
  h.state.view = [1.2, 53.2, 9.7, 59.6];
  h.viewer.camera.moveEnd.raiseEvent();
  t.mock.timers.tick(350);
  await flush();
  assert.equal(h.requests[0].signal.aborted, true);
  assert.deepEqual(h.requests.at(-1).params, { bbox: '1,53,10,60' });
  answers[0].open([DOGGER]);
  answers[1].open([FISHER]);
  assert.equal(await switched, true);
  assert.equal(manager.isEnabled('sea-fixture-view'), true);
  assert.deepEqual(refused, []);
  assert.deepEqual(idsOf(h.layer.getFeatures()), ['a2']);

  // The manager's own refresh can be overtaken as well: that is no failure.
  const refresh = manager.refreshLayer('sea-fixture-view');
  h.state.view = NORTH_SEA_VIEW;
  h.viewer.camera.moveEnd.raiseEvent();
  t.mock.timers.tick(350);
  await flush();
  answers[3].open([DOGGER]);
  assert.equal(await refresh, true);
  assert.equal(manager.getAll()[0].stats.managerRefreshError, null);
  assert.deepEqual(idsOf(h.layer.getFeatures()), ['a1']);
  await manager.destroyAll();
});

test('zooming out, or going back, while another area loads leaves its answer unused', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const rest = async (change) => {
    Object.assign(h.state, change);
    h.viewer.camera.moveEnd.raiseEvent();
    t.mock.timers.tick(350);
    await flush();
  };
  const late = [];
  const h = harness({
    descriptor: VIEW_SCOPED,
    view: NORTH_SEA_VIEW,
    answers: {
      'north-sea-a': ({ params }) => {
        if (params.bbox === '-2,52,7,59') return [DOGGER];
        late.push(gate());
        return late.at(-1).promise;
      },
      'north-sea-b': [],
    },
  });
  await h.start();
  // To the next area and back before it has answered.
  await rest({ view: [1.2, 53.2, 9.7, 59.6] });
  await rest({ view: NORTH_SEA_VIEW });
  late[0].open([FISHER]);
  await flush();
  assert.deepEqual(idsOf(h.layer.getFeatures()), ['a1']);

  // To the next area, then out to where nothing is loaded.
  await rest({ view: [1.2, 53.2, 9.7, 59.6] });
  await rest({ altitude: 4_000_000 });
  late[1].open([FISHER]);
  await flush();
  assert.deepEqual(h.layer.getFeatures(), []);
  assert.deepEqual(h.points(), []);
  assert.equal(h.layer.getRowControls().info, 'Zoom in to load this layer');
});

test('“zoom in” goes as soon as an area is asked for, not once it has answered', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const answer = gate();
  const h = harness({
    descriptor: VIEW_SCOPED,
    view: NORTH_SEA_VIEW,
    altitude: 4_000_000,
    answers: { ...ANSWERS, 'north-sea-a': () => answer.promise },
  });
  await h.start();
  assert.equal(h.layer.getRowControls().info, 'Zoom in to load this layer');
  let notified = 0;
  h.layer.setRowControlsListener(() => {
    notified += 1;
  });
  h.state.altitude = 600_000;
  h.viewer.camera.moveEnd.raiseEvent();
  t.mock.timers.tick(350);
  await flush();
  assert.equal(h.requests.length, 2);
  assert.equal(h.layer.getRowControls().info, '');
  assert.equal(notified, 1);
  answer.open([DOGGER]);
  await flush();
  assert.equal(h.points().length, 2);
});

test('an area that cannot be loaded is an error, not the last area’s features', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness({ descriptor: VIEW_SCOPED, view: NORTH_SEA_VIEW });
  await h.start();
  Object.assign(h.answers, { 'north-sea-a': DOWN, 'north-sea-b': DOWN });
  h.state.view = [1.2, 53.2, 9.7, 59.6];
  h.viewer.camera.moveEnd.raiseEvent();
  t.mock.timers.tick(350);
  await flush();
  assert.equal(h.requests.length, 4);
  assert.deepEqual(h.layer.getFeatures(), []);
  assert.deepEqual(h.points(), []);
  assert.equal(h.layer.getStats().error, 'Sea data unavailable (HTTP 503)');
  assert.equal(h.layer.getStats().count, 0);

  // Resting over it again does not hurry it. A minute does.
  h.viewer.camera.moveEnd.raiseEvent();
  t.mock.timers.tick(350);
  await flush();
  assert.equal(h.requests.length, 4);
  Object.assign(h.answers, ANSWERS);
  t.mock.timers.tick(MINUTE - 350);
  await flush();
  assert.equal(h.requests.length, 6);
  assert.deepEqual(h.requests.at(-1).params, { bbox: '1,53,10,60' });
  assert.equal(h.layer.getStats().error, null);
  assert.equal(h.points().length, 3);

  // A failed refresh of the area on show keeps it.
  Object.assign(h.answers, { 'north-sea-a': DOWN, 'north-sea-b': DOWN });
  await h.layer.update();
  assert.equal(h.points().length, 3);
  assert.equal(h.layer.getStats().stale, true);

  // Zoomed out there is nothing to ask for again.
  h.state.altitude = 4_000_000;
  h.viewer.camera.moveEnd.raiseEvent();
  t.mock.timers.tick(350);
  const asked = h.requests.length;
  t.mock.timers.tick(60 * MINUTE);
  await flush();
  assert.equal(h.requests.length, asked);
  assert.equal(h.layer.getStats().error, null);
});

test('a layer that loads the whole world never reloads because the camera moved', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness();
  await h.start();
  h.state.view = [100.2, -9.6, 108.7, 5.4];
  h.viewer.camera.moveEnd.raiseEvent();
  t.mock.timers.tick(350);
  await flush();
  assert.equal(h.requests.length, 2);
});

// ── Row controls: chips, legend and credits ───────────────────────────────

test('the row offers a chip per kind and a legend that counts what is loaded', async () => {
  const h = harness();
  await h.start();
  assert.deepEqual(h.layer.getParams(), { kinds: ['light', 'buoy', 'other'] });
  assert.deepEqual(h.layer.getRowControls(), {
    chips: [
      {
        id: 'light',
        label: 'Light',
        active: true,
        params: { kinds: ['buoy', 'other'] },
      },
      {
        id: 'buoy',
        label: 'Buoy',
        active: true,
        params: { kinds: ['light', 'other'] },
      },
      {
        id: 'other',
        label: 'Other aid',
        active: true,
        params: { kinds: ['light', 'buoy'] },
      },
    ],
    legend: [
      {
        label: 'Light',
        color: '#fde047',
        count: 1,
        blurb: 'Lights and buoys of a made-up North Sea.',
      },
      { label: 'Buoy', color: '#f87171', count: 2 },
      { label: 'Other aid', color: '#6b7785', count: 0 },
    ],
    info: 'Credit of north-sea-a · Credit of north-sea-b',
    infoTitle: 'Label of north-sea-a: 2\nLabel of north-sea-b: 1',
  });
});

test('before anything has loaded the row still has its chips and an empty legend', () => {
  const { layer } = harness();
  const controls = layer.getRowControls();
  assert.equal(controls.chips.length, 3);
  assert.deepEqual(
    controls.legend.map((entry) => entry.count),
    [0, 0, 0],
  );
  assert.equal(controls.info, '');
  assert.equal(controls.infoTitle, '');
});

test('a chip hides its kind on the globe; the legend and the count still say what is loaded', async () => {
  const h = harness();
  await h.start();
  // What the "Light" chip sends when it is switched off.
  h.layer.setParams(h.layer.getRowControls().chips[0].params);
  assert.deepEqual(h.layer.getParams(), { kinds: ['buoy', 'other'] });
  assert.deepEqual(idsOf(h.layer.getFeatures()), ['a2', 'b1']);
  assert.deepEqual(idsOf(h.points()), [
    'sea:sea-fixture:a2',
    'sea:sea-fixture:b1',
  ]);
  assert.deepEqual(
    h.labels().map((label) => label.title),
    ['Fisher Bank', 'Silver Pit'],
  );
  assert.equal(h.layer.getStats().count, 3, 'hidden is not unloaded');
  const controls = h.layer.getRowControls();
  assert.deepEqual(
    controls.chips.map(({ id, active, params }) => [id, active, params.kinds]),
    [
      ['light', false, ['buoy', 'other', 'light']],
      ['buoy', true, ['other']],
      ['other', true, ['buoy']],
    ],
  );
  assert.deepEqual(
    controls.legend.map((entry) => entry.count),
    [1, 2, 0],
  );
  assert.deepEqual(
    h.layer.getAnalystRecords().map((record) => record.id),
    ['a2', 'b1'],
  );
  // Switched back on with the chip's own params.
  h.layer.setParams(controls.chips[0].params);
  assert.deepEqual(idsOf(h.layer.getFeatures()), ['a1', 'a2', 'b1']);
  assert.equal(h.points().length, 3);
});

test('setParams lists the kinds left visible and ignores what it does not understand', async () => {
  const h = harness();
  await h.start();
  h.layer.setParams({ kinds: ['buoy', 'wreck', 'constructor', 7] });
  assert.deepEqual(h.layer.getParams(), { kinds: ['buoy'] });
  for (const params of [
    undefined,
    {},
    { kinds: 'light' },
    { kinds: null },
    { kinds: { light: true } },
    { opacity: 0.4 },
  ]) {
    h.layer.setParams(params);
    assert.deepEqual(h.layer.getParams(), { kinds: ['buoy'] });
  }
  h.layer.setParams({ kinds: [] });
  assert.deepEqual(h.layer.getParams(), { kinds: [] });
  assert.deepEqual(h.layer.getFeatures(), []);
  assert.deepEqual(h.points(), []);
  assert.equal(h.layer.getStats().count, 3);
  // The order asked for does not matter: kinds come back in legend order.
  h.layer.setParams({ kinds: ['other', 'light'] });
  assert.deepEqual(h.layer.getParams(), { kinds: ['light', 'other'] });
});

test('hidden kinds are remembered across a reload and while the layer is off', async () => {
  const h = harness();
  h.layer.setParams({ kinds: ['light'] });
  assert.deepEqual(
    h.primitives,
    [],
    'nothing is drawn for a layer that is off',
  );
  await h.start();
  assert.deepEqual(idsOf(h.layer.getFeatures()), ['a1']);
  assert.equal(await h.layer.update(), true);
  assert.deepEqual(idsOf(h.layer.getFeatures()), ['a1']);
  h.layer.disable();
  await h.start();
  assert.deepEqual(h.layer.getParams(), { kinds: ['light'] });
  assert.deepEqual(idsOf(h.points()), ['sea:sea-fixture:a1']);
});

test('a layer with one kind, or with chips switched off, offers no chips', async () => {
  const single = harness({
    descriptor: { ...DESCRIPTOR, kinds: { light: DESCRIPTOR.kinds.light } },
  });
  assert.deepEqual(single.layer.getRowControls().chips, []);
  assert.equal(single.layer.getRowControls().legend.length, 1);
  const fixed = harness({ descriptor: { ...DESCRIPTOR, kindChips: false } });
  assert.deepEqual(fixed.layer.getRowControls().chips, []);
  assert.equal(fixed.layer.getRowControls().legend.length, 3);
  // Kinds can still be set from a share link or a tool.
  await fixed.start();
  fixed.layer.setParams({ kinds: ['buoy'] });
  assert.deepEqual(idsOf(fixed.layer.getFeatures()), ['a2', 'b1']);
});

test('the legend needs no blurb, and credits are listed once each', async () => {
  const { blurb: _blurb, ...plain } = DESCRIPTOR;
  const h = harness({
    descriptor: plain,
    answers: {
      'north-sea-a': { features: [DOGGER], attribution: 'Shared board' },
      'north-sea-b': { features: [SILVER], attribution: 'Shared board' },
    },
  });
  await h.start();
  const controls = h.layer.getRowControls();
  assert.ok(controls.legend.every((entry) => !('blurb' in entry)));
  assert.equal(controls.info, 'Shared board');
  const uncredited = harness({
    answers: {
      'north-sea-a': { features: [DOGGER], attribution: null },
      'north-sea-b': { features: [], attribution: null },
    },
  });
  await uncredited.start();
  assert.equal(uncredited.layer.getRowControls().info, '');
});

test('the source list names each dataset in the reader’s language, also one that did not answer', async () => {
  const cables = harness({
    descriptor: seaLayerById('sea-seabed-cables'),
    answers: {
      'emodnet-telecom-cables': [],
      'emodnet-power-cables': new Error('Sea data unavailable (HTTP 503)'),
    },
  });
  const gauges = harness({
    descriptor: seaLayerById('sea-tides'),
    answers: {
      'coops-stations': { features: [], partial: true },
      'ioc-sea-level': new Error('Sea data unavailable (HTTP 503)'),
    },
  });
  await cables.start();
  await gauges.start();
  const list = (h) => h.layer.getRowControls().infoTitle.split('\n');
  assert.deepEqual(list(cables), [
    'Telecom cables: 0',
    'Power cables: unavailable',
  ]);
  // An agency keeps its own name in every language.
  assert.deepEqual(list(gauges), [
    'NOAA CO-OPS: 0 · partial',
    'IOC Sea Level Monitoring: unavailable',
  ]);
  setLocale('de');
  try {
    assert.deepEqual(list(cables), [
      'Telekommunikationskabel: 0',
      'Stromkabel: nicht verfügbar',
    ]);
    assert.deepEqual(list(gauges), [
      'NOAA CO-OPS: 0 · teilweise',
      'IOC Sea Level Monitoring: nicht verfügbar',
    ]);
  } finally {
    setLocale('en');
  }
});

test('large counts are written the way the reader’s locale groups them', async () => {
  const many = Array.from({ length: 1234 }, (_, index) =>
    feature(`m${index}`, 'buoy', 54 + (index % 40) * 0.05, 2 + index * 0.001),
  );
  const h = harness({ answers: { 'north-sea-a': many, 'north-sea-b': [] } });
  await h.start();
  assert.equal(
    h.layer.getRowControls().infoTitle,
    'Label of north-sea-a: 1,234\nLabel of north-sea-b: 0',
  );
  assert.equal(h.layer.getRowControls().legend[1].count, 1234);
});

test('the panel is told when the row changes, and cannot break the layer', async () => {
  const h = harness();
  let calls = 0;
  h.layer.setRowControlsListener(() => {
    calls += 1;
  });
  await h.start();
  assert.equal(calls, 1, 'after a load');
  h.layer.setParams({ kinds: ['light'] });
  assert.equal(calls, 2, 'after a chip');
  h.layer.setParams({ kinds: 'nonsense' });
  assert.equal(calls, 2, 'not for a change that was ignored');
  h.layer.setRowControlsListener(() => {
    throw new Error('panel is gone');
  });
  assert.equal(await h.layer.update(), true);
  h.layer.setParams({ kinds: ['buoy'] });
  assert.deepEqual(h.layer.getParams(), { kinds: ['buoy'] });
  h.layer.setRowControlsListener('not a function');
  h.layer.setParams({ kinds: ['light'] });
  assert.deepEqual(h.layer.getParams(), { kinds: ['light'] });
});

// ── Ambient labels ────────────────────────────────────────────────────────

test('named features in view are labelled, the most important first', async () => {
  const h = harness();
  await h.start();
  const labels = h.labels();
  assert.deepEqual(
    labels.map((label) => label.title),
    ['Dogger Light', 'Fisher Bank', 'Silver Pit'],
    'the light outranks the buoys; buoys tie and go by id',
  );
  const [first] = labels;
  assert.ok(
    Cesium.Cartesian3.equalsEpsilon(
      first.position,
      Cesium.Cartesian3.fromDegrees(2, 55),
      1e-9,
    ),
  );
  const { position: _position, ...rest } = first;
  assert.deepEqual(rest, {
    id: 'sea:sea-fixture:a1',
    variant: 'label',
    title: 'Dogger Light',
    accent: '#fde047',
    priority: 3 + (NOW - 12 * MINUTE) / 4e12,
    collisionGroup: 'ambient-label',
    paintLane: 'ambient-label',
    interactive: false,
    edgeFade: 'keyhole',
    horizonCull: true,
    terrainOcclusion: false,
    gapPx: 12,
    verticalOnly: true,
    placement: 'above',
  });
  assert.deepEqual(h.overlay.options.get(h.labelSource), {
    cohortLimit: 10,
    collisionCapacity: 5,
    moving: false,
  });
});

test('a feature with no name, or outside the view, gets no label', async () => {
  const h = harness({
    answers: {
      'north-sea-a': [
        DOGGER,
        feature('nameless', 'light', 55.5, 2.5),
        feature('west', 'light', 55, -4.9, { name: 'Outside to the west' }),
        feature('south', 'light', 50.1, 2, { name: 'Outside to the south' }),
        feature('edge', 'light', 59.6, 9.7, { name: 'On the corner' }),
      ],
      'north-sea-b': [],
    },
  });
  await h.start();
  assert.deepEqual(
    h
      .labels()
      .map((label) => label.title)
      .sort(),
    ['Dogger Light', 'On the corner'],
  );
  assert.equal(h.points().length, 5, 'all five are still drawn');
});

test('the label budget keeps the top few and is passed to the overlay', async () => {
  const lights = Array.from({ length: 7 }, (_, index) =>
    feature(`l${index}`, index < 2 ? 'light' : 'buoy', 54 + index * 0.5, 3, {
      name: `Aid ${index}`,
    }),
  );
  const h = harness({
    descriptor: { ...DESCRIPTOR, labelLimit: 3 },
    answers: { 'north-sea-a': lights, 'north-sea-b': [] },
  });
  await h.start();
  assert.deepEqual(
    h.labels().map((label) => label.title),
    ['Aid 0', 'Aid 1', 'Aid 2'],
  );
  assert.deepEqual(h.overlay.options.get(h.labelSource), {
    cohortLimit: 3,
    collisionCapacity: 2,
    moving: false,
  });
});

test('a layer that sets no label budget gets forty', async () => {
  const { labelLimit: _labelLimit, ...unlimited } = DESCRIPTOR;
  const lights = Array.from({ length: 45 }, (_, index) =>
    feature(
      `l${String(index).padStart(2, '0')}`,
      'light',
      51 + index * 0.1,
      3,
      {
        name: `Aid ${index}`,
      },
    ),
  );
  const h = harness({
    descriptor: unlimited,
    answers: { 'north-sea-a': lights, 'north-sea-b': [] },
  });
  await h.start();
  assert.equal(h.labels().length, 40);
  assert.equal(h.labels().at(-1).title, 'Aid 39');
  assert.deepEqual(h.overlay.options.get(h.labelSource), {
    cohortLimit: 40,
    collisionCapacity: 20,
    moving: false,
  });
  assert.equal(h.points().length, 45);
});

test('a layer’s own ranking and wording decide its labels', async () => {
  const h = harness({
    descriptor: {
      ...DESCRIPTOR,
      labelLimit: 2,
      priorityOf: (record) => record.props.range ?? 0,
      labelOf: (record) =>
        record.props.range ? `${record.name} · ${record.props.range} nm` : null,
    },
    answers: {
      'north-sea-a': [
        feature('x1', 'buoy', 55, 2, { name: 'Near', props: { range: 4 } }),
        feature('x2', 'buoy', 56, 3, { name: 'Far', props: { range: 22 } }),
        feature('x3', 'light', 57, 4, { name: 'Unranked' }),
        feature('x4', 'buoy', 58, 5, { name: 'Middle', props: { range: 9 } }),
      ],
      'north-sea-b': [],
    },
  });
  await h.start();
  assert.deepEqual(
    h.labels().map(({ title, priority }) => [title, priority]),
    [
      ['Far · 22 nm', 22],
      ['Middle · 9 nm', 9],
    ],
  );
});

test('a long name is cut to fit a label', async () => {
  const h = harness({
    answers: {
      'north-sea-a': [
        feature('long', 'light', 55, 2, { name: 'N'.repeat(90) }),
      ],
      'north-sea-b': [],
    },
  });
  await h.start();
  assert.equal(h.labels()[0].title, 'N'.repeat(60));
});

test('labels are dropped from too high up, or when the layer wants none', async () => {
  const high = harness({ altitude: 6_000_001 });
  await high.start();
  assert.deepEqual(high.labels(), []);
  assert.deepEqual(high.overlay.options.get(high.labelSource), {
    cohortLimit: 1,
    collisionCapacity: 1,
    moving: false,
  });
  assert.equal(high.points().length, 3, 'the dots stay');

  const ceiling = harness({ altitude: 6_000_000 });
  await ceiling.start();
  assert.equal(
    ceiling.labels().length,
    3,
    'the default ceiling itself is fine',
  );

  const own = harness({
    descriptor: { ...DESCRIPTOR, labelMaxAltitudeM: 500_000 },
    altitude: 500_001,
  });
  await own.start();
  assert.deepEqual(own.labels(), []);

  const none = harness({ descriptor: { ...DESCRIPTOR, labelLimit: 0 } });
  await none.start();
  assert.deepEqual(none.labels(), []);
  assert.equal(none.points().length, 3);
});

test('with the horizon in frame every named feature may be labelled', async () => {
  const h = harness({ view: null });
  await h.start();
  assert.equal(h.labels().length, 3);
});

test('a view across the antimeridian labels both sides of it', async () => {
  const h = harness({
    view: [170.2, -20.4, -170.3, -10.2],
    camera: [180, -15],
    answers: {
      'north-sea-a': [
        feature('fj', 'light', -17, 178.5, { name: 'West of the line' }),
        feature('to', 'light', -16, -173.5, { name: 'East of the line' }),
        feature('nc', 'light', -16, 166, { name: 'Out of view' }),
      ],
      'north-sea-b': [],
    },
  });
  await h.start();
  assert.deepEqual(
    h
      .labels()
      .map((label) => label.title)
      .sort(),
    ['East of the line', 'West of the line'],
  );
});

test('labels follow the camera once it has come to rest', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness();
  await h.start();
  assert.equal(h.labels().length, 3);
  // Pan so that only Fisher Bank (57°N 5°E) is still in view.
  h.state.view = [4.2, 56.1, 12.3, 62.4];
  h.viewer.camera.moveEnd.raiseEvent();
  assert.equal(h.labels().length, 3, 'not while the camera may still move');
  t.mock.timers.tick(350);
  assert.deepEqual(
    h.labels().map((label) => label.title),
    ['Fisher Bank'],
  );
  // Climb above the label ceiling.
  h.state.altitude = 9_000_000;
  h.viewer.camera.moveEnd.raiseEvent();
  t.mock.timers.tick(350);
  assert.deepEqual(h.labels(), []);
});

// ── Lines and areas ───────────────────────────────────────────────────────

const SHAPED = Object.freeze({
  ...DESCRIPTOR,
  id: 'sea-fixture-shapes',
  datasets: ['north-sea-a'],
  kinds: {
    cable: { label: 'Cable', color: '#38bdf8', size: 9, width: 3, alpha: 0.5 },
    zone: { label: 'Zone', color: '#f97316', size: 5 },
    lane: { label: 'Lane', color: '#a3e635', width: 1.5, anchor: false },
  },
});
const CABLE = feature('c1', 'cable', 55.5, 2.5, {
  name: 'Fixture interconnector',
  geometry: {
    type: 'lines',
    paths: [
      [
        [1, 55],
        [2, 55.5],
        [3, 56],
      ],
      // Too short to draw.
      [[3, 56]],
      [
        [3, 56],
        [4, 56.5],
      ],
    ],
  },
});
const ZONE = feature('z1', 'zone', 54.5, 4.5, {
  name: 'Fixture exercise area',
  geometry: {
    type: 'areas',
    rings: [
      [
        [4, 54],
        [5, 54],
        [5, 55],
        [4, 55],
      ],
    ],
  },
});
const LANE = feature('l1', 'lane', 53, 3, {
  name: 'Fixture lane',
  geometry: {
    type: 'lines',
    paths: [
      [
        [2, 53],
        [4, 53],
      ],
    ],
  },
});

const polylineOf = (entity) => ({
  width: entity.polyline.width.getValue(AT),
  vertices: entity.polyline.positions.getValue(AT).length,
  color: entity.polyline.material.color
    .getValue(AT)
    .withAlpha(1)
    .toCssHexString(),
  alpha: entity.polyline.material.color.getValue(AT).alpha,
  clampToGround: entity.polyline.clampToGround.getValue(AT),
  classification: entity.polyline.classificationType.getValue(AT),
  geodesic: entity.polyline.arcType.getValue(AT) === Cesium.ArcType.GEODESIC,
});

test('lines and area outlines are draped on the surface, one entity per part', async () => {
  const h = harness({
    descriptor: SHAPED,
    answers: { 'north-sea-a': [CABLE, ZONE, LANE] },
  });
  await h.start();
  assert.deepEqual(idsOf(h.shapes()), [
    'sea:sea-fixture-shapes:c1#0',
    'sea:sea-fixture-shapes:c1#1',
    'sea:sea-fixture-shapes:z1#0',
    'sea:sea-fixture-shapes:l1#0',
  ]);
  const [cableA, cableB, zone, lane] = h.shapes().map(polylineOf);
  assert.deepEqual(cableA, {
    width: 3,
    vertices: 3,
    color: '#38bdf8',
    alpha: 0.5,
    clampToGround: true,
    classification: Cesium.ClassificationType.TERRAIN,
    geodesic: true,
  });
  assert.equal(cableB.vertices, 2);
  assert.deepEqual(
    { width: zone.width, alpha: zone.alpha, vertices: zone.vertices },
    { width: 2, alpha: 0.9, vertices: 5 },
    'default width and opacity; the ring is closed',
  );
  assert.equal(lane.width, 1.5);
});

test('a shape keeps a small anchor dot unless its kind says otherwise', async () => {
  const h = harness({
    descriptor: SHAPED,
    answers: {
      'north-sea-a': [CABLE, ZONE, LANE, feature('p1', 'cable', 56, 6)],
    },
  });
  await h.start();
  assert.deepEqual(
    h.points().map((point) => [point.id, point.pixelSize]),
    [
      ['sea:sea-fixture-shapes:c1', 6],
      ['sea:sea-fixture-shapes:z1', 4],
      ['sea:sea-fixture-shapes:p1', 9],
    ],
    'three less than a plain dot, never under four; the lane has none',
  );
  assert.equal(h.layer.getStats().count, 4, 'the lane is still a feature');
  assert.deepEqual(idsOf(h.layer.getFeatures()), ['c1', 'z1', 'l1', 'p1']);
});

test('a view with more lines than it can drape keeps the longest and says so', async () => {
  const segment = (index, vertices) =>
    Array.from({ length: vertices }, (_, step) => [
      2 + index * 0.001 + step * 0.0005,
      54 + index * 0.001,
    ]);
  const cableOf = (id, parts, vertices) =>
    feature(id, 'cable', 55, 2, {
      geometry: {
        type: 'lines',
        paths: Array.from({ length: parts }, (_, index) =>
          segment(index, vertices),
        ),
      },
    });
  // 2700 parts where 2600 are affordable: the short one goes, wherever it is.
  const cables = [
    cableOf('short', 100, 2),
    ...Array.from({ length: 26 }, (_, index) =>
      cableOf(`long${index}`, 100, 3),
    ),
  ];
  const h = harness({
    descriptor: SHAPED,
    answers: { 'north-sea-a': cables },
  });
  await h.start();
  assert.equal(h.shapes().length, 2600);
  assert.ok(
    h.shapes().every((entity) => !entity.id.includes(':short#')),
    'the shortest feature is the one left out',
  );
  assert.equal(h.points().length, 27, 'its anchor dot still marks it');
  assert.equal(h.layer.getStats().count, 27);
  assert.equal(
    h.layer.getRowControls().info,
    'Showing the longest lines in view. Zoom in for the rest.',
  );

  // Exactly at the budget nothing is left out and nothing is said.
  h.answers['north-sea-a'] = cables.slice(1);
  await h.layer.update();
  assert.equal(h.shapes().length, 2600);
  assert.equal(h.layer.getRowControls().info, 'Credit of north-sea-a');

  // A feature too big for what is left is passed over, and a smaller one
  // after it still gets in.
  h.answers['north-sea-a'] = [
    cableOf('second', 700, 3),
    cableOf('third', 500, 2),
    cableOf('first', 2000, 3),
  ];
  await h.layer.update();
  const drawn = (id) =>
    h.shapes().filter((entity) => entity.id.includes(`:${id}#`)).length;
  assert.deepEqual(
    [drawn('first'), drawn('second'), drawn('third')],
    [2000, 0, 500],
  );
  assert.equal(
    h.layer.getRowControls().info,
    'Showing the longest lines in view. Zoom in for the rest.',
  );

  // Hiding the kind draws nothing, so nothing is trimmed either.
  h.layer.setParams({ kinds: ['zone', 'lane'] });
  assert.deepEqual(h.shapes(), []);
  assert.equal(h.layer.getRowControls().info, 'Credit of north-sea-a');
});

test('a view the server had more for than it gave says so, until an answer that is whole', async () => {
  const cut = { truncated: true };
  const longest = 'Showing the longest lines in view. Zoom in for the rest.';
  const part = 'Showing part of what is in view. Zoom in for the rest.';
  for (const [label, features, hint] of [
    ['lines', [CABLE], longest],
    ['areas', [ZONE], part],
    ['points', [{ ...LANE, geometry: null }], part],
  ]) {
    const h = harness({
      descriptor: { ...SHAPED, view: VIEW_SCOPED.view },
      view: NORTH_SEA_VIEW,
      answers: { 'north-sea-a': { meta: cut, features } },
    });
    await h.start();
    assert.equal(h.layer.getRowControls().info, hint, label);
    // What a failed refresh keeps on show is still only a part.
    h.answers['north-sea-a'] = new Error('Sea data unavailable (HTTP 503)');
    await h.layer.update();
    assert.equal(h.layer.getRowControls().info, hint, label);
    h.answers['north-sea-a'] = { meta: { truncated: false }, features };
    await h.layer.update();
    assert.equal(h.layer.getRowControls().info, 'Credit of north-sea-a', label);
  }
  // A layer that loads the whole world has nothing to zoom in for.
  const whole = harness({
    descriptor: SHAPED,
    answers: { 'north-sea-a': { meta: cut, features: [CABLE] } },
  });
  await whole.start();
  assert.equal(whole.layer.getRowControls().info, 'Credit of north-sea-a');
});

test('draped lines follow the map surface that is showing', async () => {
  const globe = { show: true, ellipsoid: Cesium.Ellipsoid.WGS84 };
  const h = harness({
    descriptor: SHAPED,
    globe,
    answers: { 'north-sea-a': [CABLE, ZONE] },
  });
  const listeners = [];
  const controller = {
    subscribe(listener) {
      listeners.push(listener);
      return () => listeners.splice(listeners.indexOf(listener), 1);
    },
  };
  h.layer.attachMapStackController(controller);
  h.layer.attachMapStackController(controller);
  assert.equal(listeners.length, 1, 'subscribed once');
  await h.start();
  const classifications = () => [
    ...new Set(h.shapes().map((entity) => polylineOf(entity).classification)),
  ];
  assert.deepEqual(classifications(), [Cesium.ClassificationType.TERRAIN]);

  // A 3D-tiles map source hides the globe.
  globe.show = false;
  listeners[0]();
  assert.deepEqual(classifications(), [
    Cesium.ClassificationType.CESIUM_3D_TILE,
  ]);
  // Lines drawn after the switch use the new surface too.
  h.answers['north-sea-a'] = [CABLE, ZONE, LANE];
  await h.layer.update();
  assert.deepEqual(classifications(), [
    Cesium.ClassificationType.CESIUM_3D_TILE,
  ]);

  globe.show = true;
  listeners[0]();
  assert.deepEqual(classifications(), [Cesium.ClassificationType.TERRAIN]);

  // A change made while the layer was off is picked up when it comes back.
  h.layer.disable();
  globe.show = false;
  await h.start();
  assert.deepEqual(classifications(), [
    Cesium.ClassificationType.CESIUM_3D_TILE,
  ]);

  h.layer.destroy();
  assert.equal(listeners.length, 0);
  // Anything that is not a controller is ignored.
  for (const value of [null, undefined, {}, { subscribe: 'yes' }])
    h.layer.attachMapStackController(value);
});

test('with no globe at all, lines drape on whatever is there', async () => {
  const h = harness({
    descriptor: SHAPED,
    globe: null,
    answers: { 'north-sea-a': [CABLE] },
  });
  await h.start();
  assert.equal(
    polylineOf(h.shapes()[0]).classification,
    Cesium.ClassificationType.BOTH,
  );
});

// ── Points behind the globe ───────────────────────────────────────────────

const ANTIPODE = feature('far', 'light', -56, -177, { name: 'Far side' });

test('a dot on the far side of the globe is hidden; it draws without a depth test', async () => {
  const h = harness({
    answers: { 'north-sea-a': [DOGGER, ANTIPODE], 'north-sea-b': [] },
  });
  await h.start();
  assert.deepEqual(
    h.points().map((point) => [point.id, point.show]),
    [
      ['sea:sea-fixture:a1', true],
      ['sea:sea-fixture:far', false],
    ],
  );
  assert.equal(
    h.layer.getStats().count,
    2,
    'hidden behind the globe, not gone',
  );
});

test('the horizon is re-checked as the camera moves, but not on every frame', async () => {
  const h = harness({
    answers: { 'north-sea-a': [DOGGER, ANTIPODE], 'north-sea-b': [] },
  });
  await h.start();
  const shown = () => h.points().map((point) => point.show);
  assert.deepEqual(shown(), [true, false]);

  // Fly to the other side of the world.
  h.state.camera = [-177, -56];
  h.state.now += 100;
  h.viewer.scene.preRender.raiseEvent();
  assert.deepEqual(shown(), [true, false], 'checked at most every 120 ms');
  h.state.now += 20;
  h.viewer.scene.preRender.raiseEvent();
  assert.deepEqual(shown(), [false, true]);

  // A camera that has not moved is not checked again.
  h.points()[0].show = true;
  h.state.now += 1000;
  h.viewer.scene.preRender.raiseEvent();
  assert.equal(h.points()[0].show, true, 'left as it was');

  // Once the camera settles the check is forced.
  h.state.camera = [3, 56];
  h.viewer.scene.preRender.raiseEvent();
  assert.deepEqual(shown(), [true, false]);
});

// ── Selection and the card ────────────────────────────────────────────────

test('clicking a feature opens its card', async () => {
  const h = harness();
  await h.start();
  assert.equal(h.card(), null);
  h.click({ pick: h.pickId('a1') });
  const card = h.card();
  assert.ok(
    Cesium.Cartesian3.equalsEpsilon(
      card.position,
      Cesium.Cartesian3.fromDegrees(2, 55),
      1e-9,
    ),
  );
  assert.equal(typeof card.activate, 'function');
  const { position: _position, activate: _activate, ...rest } = card;
  assert.deepEqual(rest, {
    id: 'sea-card:sea-fixture:a1',
    selected: true,
    interactive: true,
    accessibilityLabel: 'Open Dogger Light · Light at its source',
    title: 'Dogger Light · Light',
    details: [
      'Observed: 12 minutes ago',
      'Range: 15 nm',
      'Operated by: Fixture Lights Board',
      'Fixture Hydrographic Office · 55.0000, 2.0000',
      'Click card to open the source',
    ],
    accent: '#fde047',
    priority: Number.MAX_SAFE_INTEGER,
    gapPx: 15,
    placement: 'above',
    slides: true,
    edgeFade: 'none',
  });
  assert.deepEqual(h.overlay.options.get(h.cardSource), {
    cohortLimit: 1,
    collisionCapacity: 1,
    moving: false,
  });
  assert.equal(h.overlay.entries.get(h.cardSource).length, 1);
});

test('a card with a source opens it, by its own action or a click on it', async () => {
  const h = harness();
  await h.start();
  h.click({ pick: h.pickId('a1') });
  assert.equal(h.card().activate(), true);
  assert.deepEqual(h.opened, ['https://example.test/lights/a1']);

  // A click that lands on the card itself.
  h.state.hit = { entryId: 'sea-card:sea-fixture:a1' };
  h.click({ at: { x: 400, y: 120 } });
  assert.deepEqual(h.opened, [
    'https://example.test/lights/a1',
    'https://example.test/lights/a1',
  ]);
  assert.deepEqual(h.overlay.hitTests.at(-1), {
    x: 400,
    y: 120,
    options: undefined,
  });
  assert.equal(h.card().id, 'sea-card:sea-fixture:a1', 'still selected');

  // Whatever the card covers stays unpicked.
  h.click({ pick: h.pickId('b1') });
  assert.equal(h.card().id, 'sea-card:sea-fixture:a1');
  assert.equal(h.opened.length, 3);
});

test('a click on what another layer painted is left to that layer', async () => {
  const h = harness();
  await h.start();
  h.click({ pick: h.pickId('a1') });
  for (const hit of [
    { sourceId: 'sea:sea-other:selected', entryId: 'sea-card:sea-other:z9' },
    { sourceId: 'ais-live-vessels', entryId: 'vessel:367000001' },
  ]) {
    h.state.hit = hit;
    // Over a feature of this layer, over open water, and over another's.
    h.click({ pick: h.pickId('b1') });
    h.click();
    h.click({ pick: 'sea:sea-other:z9' });
    assert.equal(h.card().id, 'sea-card:sea-fixture:a1', hit.entryId);
  }
  assert.deepEqual(h.opened, []);
  h.state.hit = null;
  h.click({ pick: h.pickId('b1') });
  assert.equal(h.card().id, 'sea-card:sea-fixture:b1');
});

test('a feature with no source has a plain card', async () => {
  const h = harness();
  await h.start();
  h.click({ pick: h.pickId('a2') });
  const card = h.card();
  assert.equal(card.title, 'Fisher Bank · Buoy');
  assert.equal(card.interactive, true, 'a click on it stops there');
  assert.ok(!('accessibilityLabel' in card));
  assert.ok(!('activate' in card));
  assert.deepEqual(card.details, [
    'Fixture Hydrographic Office · 57.0000, 5.0000',
  ]);
  assert.equal(card.accent, '#f87171');
  // A click on a card that leads nowhere does nothing, and keeps it open.
  h.state.hit = { entryId: card.id };
  h.click();
  assert.deepEqual(h.opened, []);
  assert.equal(h.card().id, card.id);
});

test('without a way to open links, a source is not offered', async () => {
  const h = harness({ external: false });
  await h.start();
  h.click({ pick: h.pickId('a1') });
  const card = h.card();
  assert.ok(!('activate' in card));
  assert.ok(!('accessibilityLabel' in card));
  assert.ok(!card.details.includes('Click card to open the source'));
  h.state.hit = { entryId: card.id };
  h.click();
  assert.equal(h.card().id, card.id);
});

test('a card’s title is the name and the kind, the kind alone, or a long name cut short', async () => {
  const h = harness({
    answers: {
      'north-sea-a': [
        feature('nameless', 'buoy', 55, 2),
        feature('long', 'light', 56, 3, { name: 'L'.repeat(120) }),
        feature('odd', 'wreck', 57, 4, { name: 'Unknown thing' }),
      ],
      'north-sea-b': [],
    },
  });
  await h.start();
  h.click({ pick: h.pickId('nameless') });
  assert.equal(h.card().title, 'Buoy');
  h.click({ pick: h.pickId('long') });
  assert.equal(h.card().title, 'L'.repeat(80));
  h.click({ pick: h.pickId('odd') });
  assert.equal(h.card().title, 'Unknown thing · Other aid');
});

test('a feature named for its own kind says so once', async () => {
  const h = harness({
    answers: {
      'north-sea-a': [
        feature('g1', 'light', 55, 2, {
          name: 'Light vessel Fixture',
          url: 'https://example.test/lights/g1',
        }),
        feature('g2', 'light', 55.5, 2.5, { name: 'LIGHT FLOAT NINE' }),
        feature('g3', 'buoy', 56, 3, { name: 'Light float buoy' }),
        feature('g4', 'light', 56.5, 3.5, { name: 'Fixture Light' }),
        feature('g5', 'light', 57, 4, { name: 'Light' }),
      ],
      'north-sea-b': [],
    },
  });
  await h.start();
  const titleOf = (id) => {
    h.click({ pick: h.pickId(id) });
    return h.card().title;
  };
  assert.equal(titleOf('g1'), 'Light vessel Fixture');
  assert.equal(
    h.card().accessibilityLabel,
    'Open Light vessel Fixture at its source',
  );
  assert.equal(titleOf('g2'), 'LIGHT FLOAT NINE', 'whatever its case');
  assert.equal(titleOf('g3'), 'Light float buoy · Buoy', 'another kind’s word');
  assert.equal(titleOf('g4'), 'Fixture Light · Light', 'only at the start');
  assert.equal(titleOf('g5'), 'Light');
});

test('a military area, which has no name on record, is titled by its kind', async () => {
  const h = harness({
    descriptor: seaLayerById('sea-restricted-areas'),
    answers: {
      'emodnet-military-areas': [
        feature('m1', 'military', 54.5, 4.5, {
          geometry: ZONE.geometry,
          url: 'https://example.test/areas/m1',
          props: {
            country: 'Germany, Netherlands',
            use: 'Firing Area, Surface Exercise',
            status: 'In use',
            source: 'EMODnet',
          },
        }),
      ],
      'us-danger-zones': [],
    },
  });
  await h.start();
  h.click({ pick: 'sea:sea-restricted-areas:m1#0' });
  assert.equal(h.card().title, 'Military area');
  assert.equal(h.card().accessibilityLabel, 'Open Military area at its source');
  assert.deepEqual(h.card().details, [
    'Country: Germany, Netherlands',
    'Use: Firing Area, Surface Exercise',
    'Status: In use',
    'Record: EMODnet',
    'EMODnet · 54.5000, 4.5000',
    'Click card to open the source',
  ]);
});

test('a card label is translated in its sea meaning where it has one', async () => {
  // English is the key: nothing changes.
  assert.equal(seaLabel('Country'), 'Country');
  assert.equal(seaLabel('Operated by'), 'Operated by');
  assert.equal(seaLabel('constructor'), 'constructor');

  const german = getCatalog('de');
  assert.equal(typeof german['sea|Country'], 'string');
  assert.notEqual(
    german['sea|Country'],
    german.Country,
    'elsewhere in the app the word is a radio genre',
  );
  const h = harness({
    descriptor: {
      ...DESCRIPTOR,
      fields: [
        { key: 'flag', label: 'Country' },
        { key: 'owner', label: 'A fixture label nobody has translated' },
      ],
    },
    answers: {
      'north-sea-a': [
        feature('n1', 'light', 58, 6, {
          name: 'Fixture rock',
          props: { flag: 'Norway', owner: 'Fixture Lights Board' },
        }),
      ],
      'north-sea-b': [],
    },
  });
  await h.start();
  setLocale('de');
  try {
    assert.equal(seaLabel('Country'), german['sea|Country']);
    assert.equal(
      seaLabel('A fixture label nobody has translated'),
      'A fixture label nobody has translated',
    );
    h.click({ pick: h.pickId('n1') });
    assert.deepEqual(h.card().details.slice(0, 2), [
      `${german['sea|Country']}: Norway`,
      'A fixture label nobody has translated: Fixture Lights Board',
    ]);
  } finally {
    setLocale('en');
  }
  h.click({ pick: h.pickId('n1') });
  assert.equal(h.card().details[0], 'Country: Norway');
});

test('clicking any part of a line selects the feature it belongs to', async () => {
  const h = harness({
    descriptor: SHAPED,
    answers: { 'north-sea-a': [CABLE, ZONE] },
  });
  await h.start();
  h.click({ pick: 'sea:sea-fixture-shapes:c1#1' });
  assert.equal(h.card().id, 'sea-card:sea-fixture-shapes:c1');
  assert.equal(h.card().title, 'Fixture interconnector · Cable');
  h.click({ pick: 'sea:sea-fixture-shapes:z1#0' });
  assert.equal(h.card().id, 'sea-card:sea-fixture-shapes:z1');
  h.click({ pick: 'sea:sea-fixture-shapes:c1' });
  assert.equal(h.card().id, 'sea-card:sea-fixture-shapes:c1', 'its anchor dot');
});

test('a click on open water, or on something nobody owns, closes the card', async () => {
  const h = harness();
  await h.start();
  h.click({ pick: h.pickId('a1') });
  assert.ok(h.card());
  h.click();
  assert.equal(h.card(), null);
  assert.deepEqual(h.overlay.entries.get(h.cardSource), []);

  h.click({ pick: h.pickId('a1') });
  h.click({ pick: 'terrain-tile-17' });
  assert.equal(h.card(), null);

  // A pick that carries this layer's prefix but names nothing it has loaded.
  h.click({ pick: h.pickId('a1') });
  h.click({ pick: h.pickId('ghost') });
  assert.equal(h.card(), null);
  // Closing nothing is harmless.
  h.click();
  assert.equal(h.card(), null);
});

test('a click that belongs to another layer leaves this layer’s card alone', async () => {
  const h = harness();
  await h.start();
  h.click({ pick: h.pickId('a1') });
  h.click({ pick: 'other:vessel:367000001' });
  assert.equal(h.card().id, 'sea-card:sea-fixture:a1');
});

test('picking a feature of another sea layer closes this layer’s card', async () => {
  const h = harness();
  await h.start();
  h.click({ pick: h.pickId('a1') });
  h.click({ pick: 'sea:sea-other:z9' });
  assert.equal(h.card(), null);
  // Ours again, then the other layer's once more: one card at a time.
  h.click({ pick: h.pickId('b1') });
  assert.equal(h.card().id, 'sea-card:sea-fixture:b1');
  h.click({ pick: 'sea:sea-other:z9' });
  assert.equal(h.card(), null);
});

test('clicks are ignored while another tool holds the pointer', async () => {
  const h = harness();
  await h.start();
  h.state.pointerFree = false;
  h.click({ pick: h.pickId('a1') });
  assert.equal(h.card(), null);
  assert.equal(h.overlay.hitTests.length, 0, 'not even a hit test');
  h.state.pointerFree = true;
  h.click({ pick: h.pickId('a1') });
  assert.ok(h.card());
  h.state.pointerFree = false;
  h.click();
  assert.ok(h.card(), 'nor does a busy pointer close a card');
});

test('a layer given no click handling selects nothing and owns no picks', async () => {
  const h = harness({ selectable: false });
  await h.start();
  assert.equal(h.clicks.created, 0);
  assert.equal(h.owners.size, 0);
  assert.equal(h.points().length, 3, 'it still draws');
  assert.equal(h.labels().length, 3);
  h.layer.disable();
  assert.equal(h.clicks.destroyed, 0);
});

test('the card follows its feature through a reload and goes when the feature does', async () => {
  const h = harness();
  await h.start();
  h.click({ pick: h.pickId('a1') });
  h.answers['north-sea-a'] = [
    { ...DOGGER, props: { ...DOGGER.props, range: 22 } },
    FISHER,
  ];
  h.state.now = NOW + 10 * MINUTE;
  await h.layer.update();
  assert.deepEqual(h.card().details.slice(0, 2), [
    'Observed: 22 minutes ago',
    'Range: 22 nm',
  ]);
  h.answers['north-sea-a'] = [FISHER];
  await h.layer.update();
  assert.equal(h.card(), null);
  // It does not come back by itself when the feature returns.
  h.answers['north-sea-a'] = [DOGGER, FISHER];
  await h.layer.update();
  assert.equal(h.card(), null);
});

test('hiding a kind closes the card of a feature of that kind', async () => {
  const h = harness();
  await h.start();
  h.click({ pick: h.pickId('a1') });
  h.layer.setParams({ kinds: ['buoy', 'other'] });
  assert.equal(h.card(), null);
  h.layer.setParams({ kinds: ['light', 'buoy', 'other'] });
  assert.equal(h.card(), null, 'and showing it again does not reopen it');
});

// ── Live detail for the selected feature ──────────────────────────────────

const DETAILED = Object.freeze({
  ...DESCRIPTOR,
  id: 'sea-fixture-detail',
  datasets: ['north-sea-a'],
  detail: {
    dataset: 'station-detail',
    params: (record) => ({ id: record.props.station ?? null }),
  },
});
const READING = feature('reading', 'light', 55, 2, {
  time: NOW - 2 * MINUTE,
  props: { level: 1.25, owner: 'Fixture Tide Office' },
});

test('selecting a feature asks for its live readings and shows them when they arrive', async () => {
  const reading = gate();
  const h = harness({
    descriptor: DETAILED,
    answers: {
      'north-sea-a': [DOGGER, FISHER],
      'station-detail': () => reading.promise,
    },
  });
  await h.start();
  h.click({ pick: h.pickId('a1') });
  assert.deepEqual(
    h.requests.slice(1).map(({ dataset, params }) => ({ dataset, params })),
    [{ dataset: 'station-detail', params: { id: 'S1' } }],
  );
  assert.deepEqual(h.card().details, [
    'Loading live readings…',
    'Observed: 12 minutes ago',
    'Range: 15 nm',
    'Operated by: Fixture Lights Board',
    'Fixture Hydrographic Office · 55.0000, 2.0000',
    'Click card to open the source',
  ]);

  reading.open([READING]);
  await flush();
  assert.deepEqual(h.card().details, [
    'Observed: 2 minutes ago',
    'Range: 15 nm',
    'Operated by: Fixture Tide Office',
    'Water level: 1.25 m',
    'Fixture Hydrographic Office · 55.0000, 2.0000',
    'Click card to open the source',
  ]);
  assert.equal(h.card().title, 'Dogger Light · Light', 'still the feature');
  // The readings dress the card only: the feature itself is unchanged.
  assert.deepEqual(h.layer.getFeatures()[0].props, DOGGER.props);
  assert.equal(h.layer.getFeatures()[0].time, DOGGER.time);
});

test('readings are reused for five minutes, then asked for again', async () => {
  const h = harness({
    descriptor: DETAILED,
    answers: { 'north-sea-a': [DOGGER, FISHER], 'station-detail': [READING] },
  });
  await h.start();
  const detailRequests = () =>
    h.requests.filter((request) => request.dataset === 'station-detail').length;
  h.click({ pick: h.pickId('a1') });
  await flush();
  assert.equal(detailRequests(), 1);

  h.click();
  h.state.now = NOW + 5 * MINUTE - 1;
  h.click({ pick: h.pickId('a1') });
  await flush();
  assert.equal(detailRequests(), 1);
  assert.ok(h.card().details.includes('Water level: 1.25 m'), 'kept readings');
  assert.ok(!h.card().details.includes('Loading live readings…'));

  h.state.now = NOW + 5 * MINUTE;
  h.click({ pick: h.pickId('a1') });
  assert.equal(detailRequests(), 2);
  await flush();
  assert.ok(h.card().details.includes('Water level: 1.25 m'));
});

test('readings are kept for sixty features: the oldest make room', async () => {
  const stations = Array.from({ length: 61 }, (_, index) =>
    feature(`s${index}`, 'light', 51 + index * 0.1, 3, {
      props: { station: `S${index}` },
    }),
  );
  const h = harness({
    descriptor: DETAILED,
    answers: { 'north-sea-a': stations, 'station-detail': [READING] },
  });
  await h.start();
  const asked = () =>
    h.requests
      .filter((request) => request.dataset === 'station-detail')
      .map((request) => request.params.id);
  for (const station of stations) {
    h.click({ pick: h.pickId(station.id) });
    await flush();
  }
  assert.equal(asked().length, 61);
  // The second is still held; the first made room for the sixty-first.
  h.click({ pick: h.pickId('s1') });
  await flush();
  assert.equal(asked().length, 61);
  h.click({ pick: h.pickId('s0') });
  await flush();
  assert.deepEqual(asked().slice(61), ['S0']);
  assert.ok(h.card().details.includes('Water level: 1.25 m'));
});

test('a feature with nothing to ask for is not asked about', async () => {
  const h = harness({
    descriptor: DETAILED,
    answers: {
      'north-sea-a': [
        FISHER,
        feature('empty', 'buoy', 56, 3, { props: { station: '' } }),
      ],
      'station-detail': [READING],
    },
  });
  await h.start();
  h.click({ pick: h.pickId('a2') });
  h.click({ pick: h.pickId('empty') });
  await flush();
  assert.equal(h.requests.length, 1, 'only the layer’s own dataset');
  assert.ok(!h.card().details.includes('Loading live readings…'));

  // A parameter builder that throws is treated the same way.
  const broken = harness({
    descriptor: {
      ...DETAILED,
      detail: {
        dataset: 'station-detail',
        params: () => {
          throw new Error('no station');
        },
      },
    },
    answers: { 'north-sea-a': [DOGGER], 'station-detail': [READING] },
  });
  await broken.start();
  broken.click({ pick: broken.pickId('a1') });
  await flush();
  assert.equal(broken.requests.length, 1);
  assert.equal(broken.card().title, 'Dogger Light · Light');
});

test('readings that cannot be had leave the card as it was, and are not asked for again at once', async () => {
  const h = harness({
    descriptor: DETAILED,
    answers: {
      'north-sea-a': [DOGGER],
      'station-detail': new Error('Sea data unavailable (HTTP 502)'),
    },
  });
  await h.start();
  h.click({ pick: h.pickId('a1') });
  assert.equal(h.card().details[0], 'Loading live readings…');
  await flush();
  assert.deepEqual(h.card().details, [
    'Observed: 12 minutes ago',
    'Range: 15 nm',
    'Operated by: Fixture Lights Board',
    'Fixture Hydrographic Office · 55.0000, 2.0000',
    'Click card to open the source',
  ]);
  h.click();
  h.click({ pick: h.pickId('a1') });
  await flush();
  assert.equal(h.requests.length, 2, 'one load, one failed detail request');

  // An answer with nothing in it is the same: no readings, no retry.
  const empty = harness({
    descriptor: DETAILED,
    answers: { 'north-sea-a': [DOGGER], 'station-detail': [] },
  });
  await empty.start();
  empty.click({ pick: empty.pickId('a1') });
  await flush();
  assert.equal(empty.card().details[0], 'Observed: 12 minutes ago');
  empty.click({ pick: empty.pickId('a1') });
  await flush();
  assert.equal(empty.requests.length, 2);
});

test('selecting something else gives up the readings still on their way', async () => {
  const first = gate();
  const h = harness({
    descriptor: DETAILED,
    answers: {
      'north-sea-a': [
        DOGGER,
        feature('a3', 'light', 56, 3, {
          name: 'Second light',
          props: { station: 'S2' },
        }),
      ],
      'station-detail': ({ params }) =>
        params.id === 'S1' ? first.promise : [READING],
    },
  });
  await h.start();
  h.click({ pick: h.pickId('a1') });
  const firstRequest = h.requests.at(-1);
  h.click({ pick: h.pickId('a3') });
  assert.equal(firstRequest.signal.aborted, true);
  await flush();
  assert.equal(h.card().id, 'sea-card:sea-fixture-detail:a3');
  assert.ok(h.card().details.includes('Water level: 1.25 m'));
  // The first one was given up, not failed: selecting it again asks again.
  h.click({ pick: h.pickId('a1') });
  assert.equal(h.requests.at(-1).params.id, 'S1');
  assert.notEqual(h.requests.at(-1), firstRequest);
});

test('readings that arrive after the card closed, or the layer went off, draw nothing', async () => {
  const reading = gate();
  const h = harness({
    descriptor: DETAILED,
    answers: {
      'north-sea-a': [DOGGER],
      'station-detail': () => reading.promise,
    },
  });
  await h.start();
  h.click({ pick: h.pickId('a1') });
  h.click();
  reading.open([READING]);
  await flush();
  assert.equal(h.card(), null);

  const late = gate();
  h.answers['station-detail'] = () => late.promise;
  h.state.now = NOW + 6 * MINUTE;
  h.click({ pick: h.pickId('a1') });
  const request = h.requests.at(-1);
  h.layer.disable();
  assert.equal(request.signal.aborted, true);
  late.open([READING]);
  await flush();
  assert.equal(h.card(), null);
});

// ── A layer whose points the operator drops ───────────────────────────────

const PROBE = Object.freeze({
  id: 'sea-fixture-probe',
  name: 'Fixture soundings',
  icon: '⌖',
  source: 'Fixture Ocean Model',
  blurb: 'Drop a point to read the sea there.',
  datasets: [],
  updateInterval: 0,
  labelLimit: 4,
  labelMaxAltitudeM: 40_000_000,
  probe: {
    max: 2,
    pendingKind: 'pending',
    emptyKind: 'unknown',
    failedKind: 'failed',
    hint: 'Click the sea to read it.',
  },
  detail: {
    dataset: 'fixture-point',
    params: (record) => ({ lat: record.lat, lon: record.lon }),
  },
  labelOf: (record) =>
    Number.isFinite(record.props?.waveHeight)
      ? `${record.props.waveHeight.toFixed(1)} m`
      : record.name,
  kinds: {
    pending: { label: 'Reading the sea', color: '#e2e8f0', size: 8 },
    calm: { label: 'Calm', color: '#7dd3fc', size: 9 },
    rough: { label: 'Rough', color: '#facc15', size: 11 },
    unknown: { label: 'No sea data', color: '#6b7785', size: 7 },
    failed: { label: 'No answer', color: '#6b7785', size: 7 },
  },
  kindChips: false,
  fields: [{ key: 'waveHeight', label: 'Waves', format: 'm' }],
});
/** Mid-Atlantic. */
const ATLANTIC = [12.3456, -45.678];
const ATLANTIC_ID = 'probe:12.35,-45.68';
const roughSea = feature('reading', 'rough', 12.35, -45.68, {
  time: NOW - 30 * MINUTE,
  props: { waveHeight: 3.1 },
});

const probeHarness = (answers = {}) =>
  harness({
    descriptor: PROBE,
    answers: { 'fixture-point': [roughSea], ...answers },
    view: [-60.2, -5.4, -30.3, 30.2],
    camera: [-45, 12],
    altitude: 3_000_000,
  });

test('a probe layer loads nothing and says how to use it', async () => {
  const h = probeHarness();
  assert.equal(h.layer.getRowControls().info, '', 'not before it is on');
  assert.equal(await h.start(), true);
  assert.equal(h.requests.length, 0);
  assert.deepEqual(h.layer.getStats(), {
    count: 0,
    lastUpdate: NOW,
    error: null,
    stale: false,
    partial: false,
    sources: [],
  });
  assert.equal(h.layer.getRowControls().info, 'Click the sea to read it.');
  assert.deepEqual(h.layer.getRowControls().chips, []);
});

test('a click on the sea drops a point there, selects it and asks for its reading', async () => {
  const reading = gate();
  const h = probeHarness({ 'fixture-point': () => reading.promise });
  let rowChanges = 0;
  h.layer.setRowControlsListener(() => {
    rowChanges += 1;
  });
  await h.start();
  h.click({ ground: ATLANTIC });

  // Rounded to two decimals: about a kilometre.
  assert.deepEqual(h.layer.getFeatures(), [
    {
      id: ATLANTIC_ID,
      kind: 'pending',
      name: '12.35°N 45.68°W',
      lat: 12.35,
      lon: -45.68,
      time: null,
      props: {},
    },
  ]);
  assert.deepEqual(
    h.requests.map(({ dataset, params }) => ({ dataset, params })),
    [{ dataset: 'fixture-point', params: { lat: 12.35, lon: -45.68 } }],
  );
  assert.deepEqual(
    h.points().map((point) => [point.id, colorOf(point), point.pixelSize]),
    [['sea:sea-fixture-probe:probe:12.35,-45.68', '#e2e8f0', 8]],
  );
  assert.equal(h.card().id, `sea-card:sea-fixture-probe:${ATLANTIC_ID}`);
  assert.equal(h.card().title, '12.35°N 45.68°W · Reading the sea');
  assert.deepEqual(h.card().details, [
    'Loading live readings…',
    'Fixture Ocean Model · 12.3500, -45.6800',
  ]);
  assert.deepEqual(
    h.labels().map((label) => label.title),
    ['12.35°N 45.68°W'],
  );
  assert.equal(h.layer.getStats().count, 1);
  assert.equal(h.layer.getRowControls().info, '', 'the hint has done its job');
  assert.equal(rowChanges, 2, 'after the load and after the drop');

  reading.open([roughSea]);
  await flush();
  // The point becomes its reading: dot, label, legend and card.
  const [point] = h.layer.getFeatures();
  assert.equal(point.kind, 'rough');
  assert.deepEqual(point.props, { waveHeight: 3.1 });
  assert.equal(point.time, NOW - 30 * MINUTE);
  assert.equal(point.name, '12.35°N 45.68°W');
  assert.deepEqual(
    h.points().map((dot) => [colorOf(dot), dot.pixelSize]),
    [['#facc15', 11]],
  );
  assert.deepEqual(
    h.labels().map((label) => [label.title, label.accent]),
    [['3.1 m', '#facc15']],
  );
  assert.deepEqual(
    h.layer.getRowControls().legend.map(({ label, count }) => [label, count]),
    [
      ['Reading the sea', 0],
      ['Calm', 0],
      ['Rough', 1],
      ['No sea data', 0],
      ['No answer', 0],
    ],
  );
  assert.equal(h.card().title, '12.35°N 45.68°W · Rough');
  assert.deepEqual(h.card().details, [
    'Waves: 3.1 m',
    'Fixture Ocean Model · 12.3500, -45.6800',
  ]);
  assert.equal(rowChanges, 3, 'and when the reading arrived');
});

test('a dropped point is named for its hemisphere', async () => {
  const h = probeHarness();
  await h.start();
  const nameAt = (ground) => {
    h.click({ ground });
    return h.layer.getFeatures().at(-1).name;
  };
  assert.equal(nameAt([-33.861, 151.209]), '33.86°S 151.21°E');
  assert.equal(nameAt([0, 0]), '0.00°N 0.00°E');
  assert.equal(nameAt([50.7749, -1.2951]), '50.77°N 1.30°W');
});

test('a point with no sea under it, or a reading the layer cannot name, is marked as having none', async () => {
  const dry = probeHarness({ 'fixture-point': [] });
  await dry.start();
  dry.click({ ground: ATLANTIC });
  await flush();
  assert.equal(dry.layer.getFeatures()[0].kind, 'unknown');
  assert.deepEqual(dry.layer.getFeatures()[0].props, {});
  assert.equal(dry.card().title, '12.35°N 45.68°W · No sea data');
  assert.deepEqual(dry.card().details, [
    'Fixture Ocean Model · 12.3500, -45.6800',
  ]);

  const odd = probeHarness({
    'fixture-point': [{ ...roughSea, kind: 'phenomenal' }],
  });
  await odd.start();
  odd.click({ ground: ATLANTIC });
  await flush();
  assert.equal(odd.layer.getFeatures()[0].kind, 'unknown');
  assert.deepEqual(
    odd.layer.getFeatures()[0].props,
    { waveHeight: 3.1 },
    'what was read is still shown',
  );
});

test('clicking the same spot again selects the point already there', async () => {
  const h = probeHarness();
  await h.start();
  h.click({ ground: ATLANTIC });
  await flush();
  // Close its card (a click off the globe), then click a hair to one side:
  // that rounds to the same point.
  h.click();
  assert.equal(h.card(), null);
  h.click({ ground: [12.3512, -45.6791] });
  await flush();
  assert.equal(h.card().id, `sea-card:sea-fixture-probe:${ATLANTIC_ID}`);
  assert.equal(h.layer.getFeatures().length, 1);
  assert.equal(h.requests.length, 1, 'its reading is still fresh');
  assert.equal(h.layer.getFeatures()[0].kind, 'rough');

  // Clicking the dot itself selects it like any feature.
  h.click({ ground: [40, -30] });
  h.click({ pick: h.pickId(ATLANTIC_ID), ground: ATLANTIC });
  assert.equal(h.card().id, `sea-card:sea-fixture-probe:${ATLANTIC_ID}`);
  assert.equal(h.layer.getFeatures().length, 2);
});

test('only so many points are kept: the oldest makes room', async () => {
  const h = probeHarness();
  await h.start();
  for (const ground of [
    [10, -40],
    [20, -40],
    [30, -40],
  ]) {
    h.click({ ground });
    await flush();
  }
  assert.deepEqual(idsOf(h.layer.getFeatures()), [
    'probe:20,-40',
    'probe:30,-40',
  ]);
  assert.equal(h.points().length, 2);
  assert.equal(h.layer.getStats().count, 2);
  assert.equal(h.card().id, 'sea-card:sea-fixture-probe:probe:30,-40');
});

test('a probe layer that says nothing more keeps eight points and calls them “other”', async () => {
  const h = harness({
    descriptor: {
      ...PROBE,
      probe: {},
      kinds: {
        rough: PROBE.kinds.rough,
        other: { label: 'Sounding', color: '#94a3b8', size: 6 },
      },
    },
    answers: { 'fixture-point': [{ ...roughSea, kind: 'phenomenal' }] },
    view: [-60.2, -5.4, -30.3, 30.2],
    camera: [-45, 12],
    altitude: 3_000_000,
  });
  await h.start();
  assert.equal(h.layer.getRowControls().info, '', 'no hint to show');
  h.click({ ground: [1, -40] });
  assert.equal(h.layer.getFeatures()[0].kind, 'other');
  assert.equal(h.card().title, '1.00°N 40.00°W · Sounding');
  await flush();
  // A reading of a kind the layer cannot name leaves the point as it was.
  assert.equal(h.layer.getFeatures()[0].kind, 'other');
  assert.deepEqual(h.layer.getFeatures()[0].props, { waveHeight: 3.1 });
  for (let lat = 2; lat <= 9; lat += 1) {
    h.click({ ground: [lat, -40] });
    await flush();
  }
  assert.deepEqual(
    idsOf(h.layer.getFeatures()),
    [2, 3, 4, 5, 6, 7, 8, 9].map((lat) => `probe:${lat},-40`),
  );

  // A limit of nothing still keeps the point just dropped.
  const single = harness({
    descriptor: { ...PROBE, probe: { ...PROBE.probe, max: 0 } },
    answers: { 'fixture-point': [roughSea] },
  });
  await single.start();
  single.click({ ground: [1, -40] });
  single.click({ ground: [2, -40] });
  assert.deepEqual(idsOf(single.layer.getFeatures()), ['probe:2,-40']);
});

test('a click that misses the globe drops nothing and closes the card', async () => {
  const h = probeHarness();
  await h.start();
  h.click({ ground: ATLANTIC });
  await flush();
  h.click({ ground: null });
  assert.equal(h.card(), null);
  assert.equal(h.layer.getFeatures().length, 1, 'the point stays');
  assert.equal(h.requests.length, 1);
});

test('a click that is not this layer’s to take drops nothing', async () => {
  const h = probeHarness();
  await h.start();
  h.click({ pick: 'other:vessel:367000001', ground: ATLANTIC });
  h.state.pointerFree = false;
  h.click({ ground: ATLANTIC });
  assert.deepEqual(h.layer.getFeatures(), []);
  assert.equal(h.requests.length, 0);
  assert.equal(h.layer.getRowControls().info, 'Click the sea to read it.');
});

test('a click on a card drops no point behind it, whether or not the card leads anywhere', async () => {
  const h = probeHarness();
  await h.start();
  h.click({ ground: ATLANTIC });
  await flush();
  // The overlay can only be hit on entries that say so.
  assert.equal(h.card().interactive, true);
  h.state.hit = { entryId: h.card().id };
  h.click({ ground: [14, -44] });
  assert.deepEqual(idsOf(h.layer.getFeatures()), [ATLANTIC_ID]);
  assert.equal(h.card().id, `sea-card:sea-fixture-probe:${ATLANTIC_ID}`);
  assert.deepEqual(h.opened, []);
});

test('dropped points survive a refresh and are cleared when the layer goes off', async () => {
  const h = probeHarness();
  await h.start();
  h.click({ ground: ATLANTIC });
  await flush();
  assert.equal(await h.layer.update(), true);
  assert.deepEqual(idsOf(h.layer.getFeatures()), [ATLANTIC_ID]);
  assert.equal(h.layer.getFeatures()[0].kind, 'rough');
  assert.equal(h.layer.getStats().count, 1);
  assert.equal(h.layer.getRowControls().info, '');
  assert.equal(h.card().title, '12.35°N 45.68°W · Rough', 'still selected');

  h.layer.disable();
  assert.deepEqual(h.layer.getFeatures(), []);
  await h.start();
  assert.deepEqual(h.layer.getFeatures(), []);
  assert.equal(h.layer.getStats().count, 0);
  assert.equal(h.layer.getRowControls().info, 'Click the sea to read it.');
});

test('every dropped point gets its reading, however quickly the next one is dropped', async () => {
  const gates = { '10,-40': gate(), '20,-40': gate() };
  const h = probeHarness({
    'fixture-point': ({ params }) =>
      gates[`${params.lat},${params.lon}`].promise,
  });
  await h.start();
  h.click({ ground: [10, -40] });
  h.click({ ground: [20, -40] });
  gates['10,-40'].open([{ ...roughSea, kind: 'calm' }]);
  gates['20,-40'].open([roughSea]);
  await flush();
  assert.deepEqual(
    h.layer.getFeatures().map(({ id, kind }) => [id, kind]),
    [
      ['probe:10,-40', 'calm'],
      ['probe:20,-40', 'rough'],
    ],
  );
});

test('a point whose reading failed does not go on saying it is being read', async () => {
  const h = probeHarness({
    'fixture-point': new Error('Sea data unavailable (HTTP 503)'),
  });
  await h.start();
  h.click({ ground: ATLANTIC });
  await flush();
  assert.notEqual(h.layer.getFeatures()[0].kind, 'pending');
});

test('a point that got no answer is asked for again when it is clicked', async () => {
  let up = false;
  const h = probeHarness({
    'fixture-point': () => {
      if (!up) throw new Error('Sea data unavailable (HTTP 503)');
      return [roughSea];
    },
  });
  await h.start();
  h.click({ ground: ATLANTIC });
  await flush();
  assert.equal(h.layer.getFeatures()[0].kind, 'failed');
  assert.equal(h.card().title, '12.35°N 45.68°W · No answer');
  assert.equal(h.requests.length, 1, 'it does not ask by itself');

  up = true;
  h.click({ ground: ATLANTIC });
  assert.equal(h.layer.getFeatures()[0].kind, 'pending');
  await flush();
  assert.equal(h.requests.length, 2);
  assert.equal(h.layer.getFeatures()[0].kind, 'rough');
  assert.equal(h.card().title, '12.35°N 45.68°W · Rough');
});

test('readings still on their way are given up with their points and with the layer', async () => {
  const h = probeHarness({ 'fixture-point': () => new Promise(() => {}) });
  await h.start();
  for (const lat of [10, 20, 30]) h.click({ ground: [lat, -40] });
  // Two points are kept, so the third took the place of the first.
  assert.deepEqual(
    h.requests.map((request) => request.signal.aborted),
    [true, false, false],
  );
  h.layer.disable();
  assert.deepEqual(
    h.requests.map((request) => request.signal.aborted),
    [true, true, true],
  );
});

test('the catalog’s own probe layer drops a point and turns it into its reading', async () => {
  const descriptor = seaLayerById('sea-probe');
  const [seaState] = Object.keys(descriptor.kinds).filter(
    (kind) =>
      ![
        descriptor.probe.pendingKind,
        descriptor.probe.emptyKind,
        descriptor.probe.failedKind,
      ].includes(kind),
  );
  const h = harness({
    descriptor,
    answers: {
      [descriptor.detail.dataset]: [
        feature('sea-point', seaState, 37.75, -122.84, {
          time: NOW - 20 * MINUTE,
          props: { waveHeight: 0.3, depth: 87.4 },
        }),
      ],
    },
    view: [-126.2, 35.4, -120.3, 40.2],
    camera: [-123, 37.8],
  });
  assert.equal(await h.start(), true);
  assert.equal(h.layer.getRowControls().info, descriptor.probe.hint);
  h.click({ ground: [37.7512, -122.8391] });
  assert.equal(h.layer.getFeatures()[0].kind, descriptor.probe.pendingKind);
  assert.deepEqual(h.requests.at(-1).params, { lat: 37.75, lon: -122.84 });
  assert.equal(h.requests.at(-1).dataset, 'sea-point');
  await flush();
  const [point] = h.layer.getFeatures();
  assert.equal(point.id, 'probe:37.75,-122.84');
  assert.equal(point.kind, seaState);
  assert.equal(h.labels()[0].title, '0.3 m · ▾ 87 m');
  assert.ok(h.card().details.includes('Water depth: 87.4 m'));
  assert.ok(h.card().details.includes('Waves: 0.3 m'));
  assert.ok(h.card().details.length <= 10);
});

// ── What tools and the analyst read ───────────────────────────────────────

test('analyst records are the visible features as flat rows, up to a limit', async () => {
  const h = harness();
  assert.deepEqual(h.layer.getAnalystRecords(), [], 'nothing while off');
  await h.start();
  const records = h.layer.getAnalystRecords();
  assert.deepEqual(records, [
    {
      id: 'a1',
      layer: 'sea-fixture',
      kind: 'light',
      name: 'Dogger Light',
      lat: 55,
      lon: 2,
      timeMs: NOW - 12 * MINUTE,
      range: 15,
      owner: 'Fixture Lights Board',
      level: null,
    },
    {
      id: 'a2',
      layer: 'sea-fixture',
      kind: 'buoy',
      name: 'Fisher Bank',
      lat: 57,
      lon: 5,
      timeMs: null,
      range: null,
      owner: null,
      level: null,
    },
    {
      id: 'b1',
      layer: 'sea-fixture',
      kind: 'buoy',
      name: 'Silver Pit',
      lat: 53.5,
      lon: 1.5,
      timeMs: null,
      range: null,
      owner: null,
      level: null,
    },
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(records)), records);
  assert.equal(h.layer.getAnalystRecords(2).length, 2);
  assert.equal(h.layer.getAnalystRecords(1.9).length, 1);
  assert.equal(h.layer.getAnalystRecords(0).length, 1, 'never fewer than one');
  assert.equal(h.layer.getAnalystRecords(-5).length, 1);
  assert.equal(h.layer.getAnalystRecords(Number.NaN).length, 3);
  assert.equal(h.layer.getAnalystRecords(Number.POSITIVE_INFINITY).length, 3);
});

test('the analyst limit defaults to two thousand rows', async () => {
  const many = Array.from({ length: 2005 }, (_, index) =>
    feature(`m${index}`, 'buoy', 54 + (index % 50) * 0.05, 2 + index * 0.0005),
  );
  const h = harness({ answers: { 'north-sea-a': many, 'north-sea-b': [] } });
  await h.start();
  assert.equal(h.layer.getFeatures().length, 2005);
  assert.equal(h.layer.getAnalystRecords().length, 2000);
  assert.equal(h.layer.getAnalystRecords(Number.NaN).length, 2000);
  assert.equal(h.layer.getAnalystRecords(5000).length, 2005);
});

// ── Every layer in the catalog ────────────────────────────────────────────

test('every feature layer of the catalog can be built, switched on, loaded and switched off', async () => {
  const { SEA_FEATURE_LAYERS } = await import('./catalog.js');
  for (const descriptor of SEA_FEATURE_LAYERS) {
    const kinds = Object.keys(descriptor.kinds);
    const answers = Object.fromEntries(
      descriptor.datasets.map((dataset, slot) => [
        dataset,
        kinds.map((kind, index) =>
          feature(
            `${dataset}:${kind}`,
            kind,
            54 + slot + index * 0.2,
            2 + index * 0.3,
            {
              name: `${descriptor.id} ${kind}`,
            },
          ),
        ),
      ]),
    );
    const h = harness({
      descriptor,
      answers,
      // Low and narrow enough for every view-scoped layer.
      altitude: 50_000,
      view: [2.21, 54.21, 3.69, 55.69],
    });
    assert.equal(h.layer.id, descriptor.id);
    assert.equal(await h.start(), true, descriptor.id);
    const stats = h.layer.getStats();
    assert.equal(stats.error, null, descriptor.id);
    assert.equal(
      h.requests.length,
      descriptor.datasets.length,
      `${descriptor.id} asks each dataset once`,
    );
    for (const request of h.requests)
      assert.equal(
        typeof request.params?.bbox,
        descriptor.view ? 'string' : 'undefined',
        `${descriptor.id} ${request.dataset}`,
      );
    assert.ok(
      stats.count <= descriptor.datasets.length * kinds.length,
      descriptor.id,
    );
    if (descriptor.datasets.length && !descriptor.merge)
      assert.equal(
        stats.count,
        descriptor.datasets.length * kinds.length,
        `${descriptor.id} draws every kind it declares`,
      );
    const controls = h.layer.getRowControls();
    assert.equal(controls.legend.length, kinds.length, descriptor.id);
    assert.equal(
      controls.chips.length,
      kinds.length > 1 && descriptor.kindChips !== false ? kinds.length : 0,
      descriptor.id,
    );
    h.layer.disable();
    assert.deepEqual(h.primitives, [], descriptor.id);
    assert.deepEqual(h.dataSources, [], descriptor.id);
    h.layer.destroy();
  }
});
