// The browser's sea layer catalog and the server's dataset registry are two
// lists kept by hand. This file holds them together: every dataset a layer
// asks for is served, and every request a layer can build is one its dataset
// accepts.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SEA_FEATURE_LAYERS,
  seaLayerById,
} from '../../../src/layers/marine/catalog.js';
import { parseBbox } from './common.js';
import { marineDatasets } from './datasets/index.js';
import { seaStateKind } from './datasets/seastate.js';

const DATASETS = marineDatasets();
const byId = new Map(DATASETS.map((dataset) => [dataset.id, dataset]));
const isKeyed = (dataset) => typeof dataset.query === 'function';

/** A request's query string as the browser's source client sends it. */
const queryOf = (params) =>
  new URLSearchParams(
    Object.entries(params)
      .filter(([, value]) => value !== null && value !== undefined)
      .map(([key, value]) => [key, String(value)]),
  );

/** What the dataset answers a query with, or the code it refuses it with. */
function ask(dataset, params) {
  try {
    return { args: dataset.query(queryOf(params)) };
  } catch (error) {
    return { refused: error?.code ?? String(error) };
  }
}

test('the server serves each dataset under one id', () => {
  assert.ok(DATASETS.length > 0);
  const ids = DATASETS.map((dataset) => dataset.id);
  assert.deepEqual(
    ids.filter((id, index) => ids.indexOf(id) !== index),
    [],
  );
});

test('every dataset a sea layer reads is one the server serves', () => {
  const missing = [];
  for (const layer of SEA_FEATURE_LAYERS)
    for (const dataset of layer.datasets)
      if (!byId.has(dataset)) missing.push(`${layer.id} reads ${dataset}`);
  assert.deepEqual(missing, []);
});

test('every live-detail dataset is served and answers for one feature at a time', () => {
  const detailed = SEA_FEATURE_LAYERS.filter((layer) => layer.detail);
  assert.ok(detailed.length > 0);
  for (const layer of detailed) {
    const dataset = byId.get(layer.detail.dataset);
    assert.ok(dataset, `${layer.id} asks ${layer.detail.dataset} for detail`);
    // The layer shows the FIRST feature of the answer, so the dataset must
    // be asked for one thing: a whole-world dataset would answer with all.
    assert.ok(isKeyed(dataset), `${dataset.id} takes a query`);
    assert.ok(
      'refused' in ask(dataset, {}),
      `${dataset.id} refuses a request that names nothing`,
    );
  }
});

test('a layer that loads the whole world reads only whole-world datasets', () => {
  // Such a layer sends no query; a dataset that needs one would answer 400.
  const broken = [];
  for (const layer of SEA_FEATURE_LAYERS) {
    if (layer.view) continue;
    for (const id of layer.datasets)
      if (byId.has(id) && isKeyed(byId.get(id)))
        broken.push(`${layer.id} reads ${id} without a view`);
  }
  assert.deepEqual(broken, []);
});

/** Deterministic pseudo-random numbers in [0, 1): a small LCG. */
function sequence(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

/** View rectangles of every size and place, some across the antimeridian. */
function sampleViews(maxSpanDeg, count = 1500) {
  const random = sequence(20261102);
  const wrap = (lon) => ((((lon + 180) % 360) + 360) % 360) - 180;
  const views = [
    // Grid-aligned and widest-allowed views.
    { west: 0, east: maxSpanDeg, south: 0, north: Math.min(maxSpanDeg, 90) },
    { west: -maxSpanDeg, east: 0, south: -Math.min(maxSpanDeg, 90), north: 0 },
    { west: -180, east: -180 + maxSpanDeg / 2, south: -90, north: -80 },
    { west: 180 - maxSpanDeg / 2, east: 180, south: 80, north: 90 },
    { west: -0.01, east: 0.01, south: -0.01, north: 0.01 },
    { west: 179.9, east: -179.9, south: -1, north: 1 },
    { west: 170, east: -150, south: -30, north: 20 },
    { west: -180, east: 180, south: -90, north: 90 },
  ];
  for (let index = 0; index < count; index += 1) {
    const width = 0.02 + random() ** 3 * Math.min(360, maxSpanDeg * 1.5);
    const height = 0.02 + random() ** 3 * Math.min(180, maxSpanDeg * 1.5);
    const lon = random() * 360 - 180;
    const lat = random() * 180 - 90;
    views.push({
      west: wrap(lon - width / 2),
      east: wrap(lon + width / 2),
      south: Math.max(-90, lat - height / 2),
      north: Math.min(90, lat + height / 2),
    });
  }
  return views
    .filter((view) => view.north > view.south)
    .map((view) => ({ ...view, crossesDateLine: view.west > view.east }));
}

test('a view-scoped layer never asks for an area one of its datasets refuses', async () => {
  // The real box builder, so what is checked is what the browser sends.
  const { viewQueryBox } =
    await import('../../../src/layers/marine/featureLayer.js');
  const scoped = SEA_FEATURE_LAYERS.filter((layer) => layer.view);
  assert.ok(scoped.length > 0);
  for (const layer of scoped) {
    const maxSpan = layer.view.adaptive ? 360 : layer.view.maxSpanDeg;
    let asked = 0;
    for (const view of sampleViews(maxSpan)) {
      const box = viewQueryBox(view, layer.view);
      if (!box) continue;
      asked += 1;
      const bbox = box.join(',');
      for (const id of layer.datasets) {
        const dataset = byId.get(id);
        if (!dataset) continue;
        if (isKeyed(dataset)) {
          const answer = ask(dataset, { bbox });
          assert.equal(
            answer.refused,
            undefined,
            `${layer.id}: ${id} refuses bbox=${bbox} (${answer.refused}) for view ${JSON.stringify(view)}`,
          );
          assert.ok(
            typeof answer.args?.key === 'string' && answer.args.key,
            `${id} keys bbox=${bbox}`,
          );
        } else {
          // The store narrows a whole-world answer to the box, and sends
          // everything when it cannot read the box.
          assert.ok(
            parseBbox(bbox),
            `${layer.id}: ${id} cannot narrow to bbox=${bbox} for view ${JSON.stringify(view)}`,
          );
        }
      }
    }
    assert.ok(asked > 50, `${layer.id}: only ${asked} of the views loaded`);
  }
});

/** One feature each detail dataset can be asked about. */
const DETAIL_SAMPLES = {
  'coops-station': [
    { lat: 37.8063, lon: -122.4659, props: { station: '9414290' } },
    { lat: 50.7, lon: -1.1, props: { station: '8443970', source: 'CO-OPS' } },
  ],
  'sea-point': [
    { lat: 37.75, lon: -122.84, props: {} },
    { lat: 0, lon: 0, props: {} },
    { lat: -89.99, lon: 180, props: {} },
    { lat: 1.23, lon: -180, props: {} },
  ],
  'nws-alert': [
    {
      lat: 37.8,
      lon: -122.9,
      props: { alertId: 'urn:oid:2.49.0.1.840.0.0123456789abcdef.001.1' },
    },
  ],
};

test('the detail request a layer builds from a feature is one its dataset accepts', () => {
  for (const layer of SEA_FEATURE_LAYERS.filter((entry) => entry.detail)) {
    const dataset = byId.get(layer.detail.dataset);
    const samples = DETAIL_SAMPLES[layer.detail.dataset];
    assert.ok(
      samples,
      `add a sample feature for ${layer.detail.dataset} (${layer.id}) to DETAIL_SAMPLES`,
    );
    for (const sample of samples) {
      const params = layer.detail.params({
        id: 'fixture',
        kind: Object.keys(layer.kinds)[0],
        name: null,
        time: null,
        ...sample,
      });
      const answer = ask(dataset, params);
      assert.equal(
        answer.refused,
        undefined,
        `${layer.id}: ${dataset.id} refuses ${JSON.stringify(params)} (${answer.refused})`,
      );
      assert.ok(
        typeof answer.args.key === 'string' && answer.args.key,
        `${dataset.id} keys ${JSON.stringify(params)}`,
      );
    }
  }
});

test('a point dropped on the sea is asked for at the precision the server keys it by', () => {
  const { detail } = seaLayerById('sea-probe');
  const dataset = byId.get(detail.dataset);
  // The layer rounds a dropped point to two decimals; the server must not
  // round it to anything else, or the reading would be for another place.
  for (const [lat, lon] of [
    [37.75, -122.84],
    [-33.86, 151.21],
    [0.01, -0.01],
    [89.99, 179.99],
  ]) {
    const { args } = ask(dataset, detail.params({ lat, lon }));
    assert.equal(args.lat, lat);
    assert.equal(args.lon, lon);
    assert.equal(args.key, `${lat},${lon}`);
  }
});

test('every sea state the server can name is one the grid and a dropped point can draw', () => {
  const kinds = new Set(
    [
      undefined,
      null,
      Number.NaN,
      0,
      0.49,
      0.5,
      1.24,
      1.25,
      2.49,
      2.5,
      3.99,
      4,
      5.99,
      6,
      14,
      30,
    ].map((waveHeight) => seaStateKind(waveHeight)),
  );
  assert.ok(kinds.size >= 7, [...kinds].join(', '));
  for (const id of ['sea-state', 'sea-probe']) {
    const layer = seaLayerById(id);
    for (const kind of kinds)
      assert.ok(Object.hasOwn(layer.kinds, kind), `${id} cannot draw ${kind}`);
  }
  // What the server calls a point with no sea under it is the probe's
  // "nothing here" state.
  assert.equal(
    seaStateKind(Number.NaN),
    seaLayerById('sea-probe').probe.emptyKind,
  );
});
