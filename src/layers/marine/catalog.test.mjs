import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SEA_FEATURE_LAYERS,
  SEA_IMAGERY_LAYERS,
  SEA_LAYERS,
  SEA_LAYER_IDS,
  seaLayerById,
} from './catalog.js';
import {
  featureDetailLines,
  featureLabel,
  featurePriority,
  formatFieldValue,
  mapMarineAnalystRecord,
} from './model.js';

// Contract tests: every rule below is checked against EVERY descriptor, so a
// layer added to the catalog is held to it without a test of its own.

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const isText = (value) =>
  typeof value === 'string' && value.length > 0 && value.trim() === value;
const GRAPHEMES = new Intl.Segmenter('en', { granularity: 'grapheme' });
const isPlainObject = (value) =>
  value !== null &&
  typeof value === 'object' &&
  Object.getPrototypeOf(value) === Object.prototype;

/**
 * A format the card formatter knows changes what a number looks like; one it
 * has never heard of is shown as a plain number.
 */
const PROBE_VALUE = 1234.5678;
const isKnownFormat = (format) =>
  formatFieldValue(PROBE_VALUE, format) !== formatFieldValue(PROBE_VALUE);

const everyField = (descriptor) =>
  descriptor.fields.flatMap((field) => [field, ...(field.also || [])]);

/** A feature of the layer's first kind with every card field filled in. */
function fullFeature(descriptor) {
  const props = {};
  for (const { key, format } of everyField(descriptor)) {
    if (key === '@time') continue;
    props[key] = !format
      ? `value of ${key}`
      : format === 'yesno'
        ? true
        : format === 'date' || format === 'ago'
          ? Date.UTC(2026, 10, 2, 9, 30)
          : format === 'year'
            ? 1987
            : format === 'id'
              ? 'ID-0042'
              : 12.5;
  }
  return {
    id: `${descriptor.id}:fixture`,
    kind: Object.keys(descriptor.kinds)[0],
    name: 'North Sea fixture',
    lat: 56.5,
    lon: 3.25,
    time: Date.UTC(2026, 10, 2, 9, 30),
    url: null,
    geometry: null,
    props,
  };
}

test('the catalog is the feature layers followed by the imagery layers', () => {
  assert.ok(SEA_FEATURE_LAYERS.length > 0);
  assert.ok(SEA_IMAGERY_LAYERS.length > 0);
  assert.equal(
    SEA_LAYERS.length,
    SEA_FEATURE_LAYERS.length + SEA_IMAGERY_LAYERS.length,
  );
  [...SEA_FEATURE_LAYERS, ...SEA_IMAGERY_LAYERS].forEach((layer, index) =>
    assert.equal(SEA_LAYERS[index], layer),
  );
  assert.deepEqual(
    SEA_LAYER_IDS,
    SEA_LAYERS.map((layer) => layer.id),
  );
  for (const list of [
    SEA_FEATURE_LAYERS,
    SEA_IMAGERY_LAYERS,
    SEA_LAYERS,
    SEA_LAYER_IDS,
  ])
    assert.ok(Object.isFrozen(list));
});

test('every layer has its own id in the sea- namespace', () => {
  for (const id of SEA_LAYER_IDS) {
    assert.ok(id.startsWith('sea-'), id);
    assert.match(id, SLUG, id);
    assert.ok(id.length > 'sea-'.length, id);
  }
  assert.equal(new Set(SEA_LAYER_IDS).size, SEA_LAYER_IDS.length);
});

test('a layer is found by its id and nothing else is', () => {
  for (const layer of SEA_LAYERS) assert.equal(seaLayerById(layer.id), layer);
  for (const id of [
    'earthquakes',
    'ais-live-vessels',
    'sea-',
    'sea-atlantis',
    'SEA-PORTS',
    ' sea-ports',
    '',
    undefined,
    null,
    0,
    'constructor',
    '__proto__',
  ])
    assert.equal(seaLayerById(id), null, String(id));
});

test('every layer says what it is and where its data comes from', () => {
  for (const layer of SEA_LAYERS) {
    for (const key of ['group', 'name', 'icon', 'source', 'blurb'])
      assert.ok(isText(layer[key]), `${layer.id} ${key}`);
    assert.match(layer.group, SLUG, `${layer.id} group`);
    assert.equal(
      [...GRAPHEMES.segment(layer.icon)].length,
      1,
      `${layer.id} icon is one glyph, not a word`,
    );
  }
  const names = SEA_LAYERS.map((layer) => layer.name);
  assert.equal(new Set(names).size, names.length, 'no two layers share a name');
});

/** Every option the feature layer, the card model or the tools read. */
const FEATURE_KEYS = [
  'id',
  'group',
  'name',
  'icon',
  'source',
  'blurb',
  'datasets',
  'updateInterval',
  'labelLimit',
  'labelMaxAltitudeM',
  'labelOf',
  'priorityOf',
  'kinds',
  'kindChips',
  'fields',
  'maxCardLines',
  'view',
  'merge',
  'sourceNames',
  'datasetNames',
  'detail',
  'probe',
];

test('a layer is a feature layer or an imagery layer, never both', () => {
  for (const layer of SEA_FEATURE_LAYERS) {
    assert.deepEqual(
      Object.keys(layer).filter((key) => !FEATURE_KEYS.includes(key)),
      [],
      `${layer.id} has an option the feature layer does not read`,
    );
    assert.ok(Array.isArray(layer.datasets), `${layer.id} datasets`);
    assert.ok(isPlainObject(layer.kinds), `${layer.id} kinds`);
    assert.ok(Array.isArray(layer.fields), `${layer.id} fields`);
    assert.equal(layer.imagery, undefined, `${layer.id} has no imagery`);
  }
  for (const layer of SEA_IMAGERY_LAYERS) {
    assert.ok(isPlainObject(layer.imagery), `${layer.id} imagery`);
    for (const key of ['datasets', 'kinds', 'fields', 'detail', 'probe'])
      assert.equal(layer[key], undefined, `${layer.id} has no ${key}`);
  }
});

test('the boundary layers share one group', () => {
  const groups = ['sea-eez', 'sea-ocean-names', 'sea-protected-areas'].map(
    (id) => seaLayerById(id).group,
  );
  assert.equal(new Set(groups).size, 1, groups.join(', '));
});

// ── Feature layers ────────────────────────────────────────────────────────

test('a feature layer names the datasets it reads; only a probe layer has none', () => {
  for (const layer of SEA_FEATURE_LAYERS) {
    for (const dataset of layer.datasets)
      assert.match(dataset, SLUG, `${layer.id} dataset ${dataset}`);
    assert.equal(
      new Set(layer.datasets).size,
      layer.datasets.length,
      `${layer.id} lists a dataset twice`,
    );
    assert.equal(
      layer.datasets.length === 0,
      Boolean(layer.probe),
      `${layer.id}: an empty dataset list is for a probe layer only`,
    );
  }
});

test('every kind has a legend label and a colour the globe can draw', () => {
  for (const layer of SEA_FEATURE_LAYERS) {
    const kinds = Object.entries(layer.kinds);
    assert.ok(kinds.length > 0, `${layer.id} has no kinds`);
    for (const [kind, style] of kinds) {
      const where = `${layer.id} kind ${kind}`;
      assert.match(kind, SLUG, where);
      assert.ok(!(kind in Object.prototype), `${where} shadows a built-in`);
      assert.ok(isText(style.label), `${where} label`);
      assert.match(style.color, HEX_COLOR, `${where} colour`);
      for (const [key, value] of Object.entries(style)) {
        if (key === 'label' || key === 'color') continue;
        if (key === 'anchor') {
          assert.equal(typeof value, 'boolean', `${where} anchor`);
          continue;
        }
        assert.ok(
          ['size', 'priority', 'width', 'alpha'].includes(key),
          `${where} has an unknown style key ${key}`,
        );
        assert.ok(Number.isFinite(value), `${where} ${key}`);
      }
      if (style.size !== undefined)
        assert.ok(style.size > 0 && style.size <= 32, `${where} size`);
      if (style.width !== undefined)
        assert.ok(style.width > 0 && style.width <= 12, `${where} width`);
      if (style.alpha !== undefined)
        assert.ok(style.alpha > 0 && style.alpha <= 1, `${where} alpha`);
      if (style.priority !== undefined)
        assert.ok(style.priority >= 0, `${where} priority`);
      // A kind is drawn as a dot unless it is a line with no anchor.
      if (style.anchor !== false)
        assert.ok(style.size > 0, `${where} needs a dot size`);
    }
    const labels = kinds.map(([, style]) => style.label);
    assert.equal(
      new Set(labels).size,
      labels.length,
      `${layer.id}: two kinds read the same in the legend`,
    );
  }
});

test('every card field is well formed and uses a format the card knows', () => {
  for (const layer of SEA_FEATURE_LAYERS) {
    for (const field of layer.fields) {
      const where = `${layer.id} field ${field.key}`;
      assert.ok(isText(field.key), where);
      assert.ok(isText(field.label), `${where} label`);
      assert.deepEqual(
        Object.keys(field).filter(
          (key) => !['key', 'label', 'format', 'also'].includes(key),
        ),
        [],
        `${where} has an unknown key`,
      );
      if (field.format !== undefined)
        assert.ok(isKnownFormat(field.format), `${where} format`);
      if (field.also === undefined) continue;
      assert.ok(
        Array.isArray(field.also) && field.also.length > 0,
        `${where} companions`,
      );
      for (const extra of field.also) {
        const whereExtra = `${where} companion ${extra.key}`;
        assert.ok(isText(extra.key), whereExtra);
        assert.notEqual(extra.key, '@time', `${whereExtra}: read from props`);
        assert.deepEqual(
          Object.keys(extra).filter(
            (key) => !['key', 'label', 'format'].includes(key),
          ),
          [],
          `${whereExtra} has an unknown key`,
        );
        if (extra.label !== undefined)
          assert.ok(isText(extra.label), `${whereExtra} label`);
        if (extra.format !== undefined)
          assert.ok(isKnownFormat(extra.format), `${whereExtra} format`);
      }
    }
  }
  assert.ok(!isKnownFormat('furlongs'), 'the probe tells a known format');
  assert.ok(!isKnownFormat(undefined));
});

test('a layer reads each property once and never shadows the record’s own columns', () => {
  const reserved = ['id', 'layer', 'kind', 'name', 'lat', 'lon', 'timeMs'];
  for (const layer of SEA_FEATURE_LAYERS) {
    const keys = everyField(layer).map((field) => field.key);
    assert.equal(
      new Set(keys).size,
      keys.length,
      `${layer.id} lists a field twice: ${keys.filter((key, index) => keys.indexOf(key) !== index)}`,
    );
    for (const key of keys) {
      assert.ok(!reserved.includes(key), `${layer.id} field ${key}`);
      assert.match(
        key,
        /^(?:@time|[A-Za-z][A-Za-z0-9]*)$/,
        `${layer.id} field ${key}`,
      );
    }
  }
});

test('a card never asks for more than nine lines', () => {
  for (const layer of SEA_FEATURE_LAYERS) {
    if (layer.maxCardLines === undefined) continue;
    assert.ok(Number.isInteger(layer.maxCardLines), layer.id);
    assert.ok(layer.maxCardLines >= 1 && layer.maxCardLines <= 9, layer.id);
  }
});

test('the card model can draw every layer: a full feature fits the card', () => {
  const helpers = {
    nowMs: Date.UTC(2026, 10, 2, 12),
    formatRelativeTime: (value, unit) => `${value} ${unit}`,
    formatNumber: (value, options) =>
      value.toFixed(options?.maximumFractionDigits ?? 0),
    t: (text) => text,
  };
  for (const layer of SEA_FEATURE_LAYERS) {
    const feature = fullFeature(layer);
    const lines = featureDetailLines(layer, feature, helpers);
    assert.ok(
      lines.length <= 10,
      `${layer.id}: nine lines and the position, got ${lines.length}`,
    );
    assert.equal(
      lines.length,
      Math.min(layer.fields.length, layer.maxCardLines ?? 9) + 1,
      `${layer.id}: every filled field is shown up to the budget`,
    );
    for (const line of lines) {
      assert.ok(isText(line), `${layer.id}: ${JSON.stringify(line)}`);
      assert.ok(!/undefined|null|NaN|\[object/.test(line), line);
    }
    assert.ok(lines.at(-1).endsWith('56.5000, 3.2500'), lines.at(-1));

    const record = mapMarineAnalystRecord(layer, feature);
    assert.deepEqual(JSON.parse(JSON.stringify(record)), record, layer.id);
    for (const { key } of everyField(layer))
      if (key !== '@time') assert.ok(Object.hasOwn(record, key), key);
    assert.equal(record.layer, layer.id);
  }
});

test('a layer’s own ranking and labelling survive a feature with nothing in it', () => {
  for (const layer of SEA_FEATURE_LAYERS) {
    for (const key of ['priorityOf', 'labelOf'])
      if (layer[key] !== undefined)
        assert.equal(typeof layer[key], 'function', `${layer.id} ${key}`);
    const bare = {
      id: `${layer.id}:bare`,
      kind: Object.keys(layer.kinds)[0],
      name: 'Mid-Atlantic fixture',
      lat: 30,
      lon: -38,
      time: null,
      geometry: null,
      props: {},
    };
    for (const feature of [bare, fullFeature(layer)]) {
      assert.ok(
        Number.isFinite(featurePriority(layer, feature)),
        `${layer.id} priority`,
      );
      const label = featureLabel(layer, feature);
      assert.ok(label === null || isText(label), `${layer.id} label`);
    }
  }
});

test('labels, refresh and chips are configured with sane values', () => {
  for (const layer of SEA_FEATURE_LAYERS) {
    assert.ok(
      Number.isInteger(layer.labelLimit) && layer.labelLimit >= 0,
      `${layer.id} labelLimit`,
    );
    if (layer.labelMaxAltitudeM !== undefined)
      assert.ok(
        Number.isFinite(layer.labelMaxAltitudeM) && layer.labelMaxAltitudeM > 0,
        `${layer.id} labelMaxAltitudeM`,
      );
    assert.ok(Number.isFinite(layer.updateInterval), `${layer.id} interval`);
    // A layer that reloads does so no more than once a minute.
    assert.ok(
      layer.updateInterval === 0 || layer.updateInterval >= 60_000,
      `${layer.id} interval`,
    );
    if (layer.datasets.length === 0)
      assert.equal(
        layer.updateInterval,
        0,
        `${layer.id} has nothing to reload`,
      );
    if (layer.kindChips !== undefined)
      assert.equal(typeof layer.kindChips, 'boolean', `${layer.id} kindChips`);
  }
});

test('a view-scoped layer asks for an area the camera can frame', () => {
  const scoped = SEA_FEATURE_LAYERS.filter((layer) => layer.view);
  assert.ok(scoped.length > 0);
  for (const layer of scoped) {
    const { view } = layer;
    assert.deepEqual(
      Object.keys(view).filter(
        (key) =>
          !['maxAltitudeM', 'cellDeg', 'maxSpanDeg', 'adaptive'].includes(key),
      ),
      [],
      `${layer.id} view has an unknown key`,
    );
    assert.ok(
      Number.isFinite(view.maxAltitudeM) && view.maxAltitudeM > 0,
      `${layer.id} maxAltitudeM`,
    );
    if (view.adaptive !== undefined)
      assert.equal(view.adaptive, true, `${layer.id} adaptive`);
    if (view.adaptive) continue;
    assert.ok(
      Number.isFinite(view.cellDeg) && view.cellDeg > 0,
      `${layer.id} cellDeg`,
    );
    assert.ok(
      Number.isFinite(view.maxSpanDeg) && view.maxSpanDeg <= 180,
      `${layer.id} maxSpanDeg`,
    );
    assert.ok(
      view.maxSpanDeg >= view.cellDeg * 2,
      `${layer.id}: a box snapped outward to the grid must still fit`,
    );
  }
});

test('a layer with live detail names a dataset and builds its parameters from the feature', () => {
  const detailed = SEA_FEATURE_LAYERS.filter((layer) => layer.detail);
  assert.ok(detailed.length > 0);
  for (const layer of detailed) {
    assert.match(layer.detail.dataset, SLUG, layer.id);
    assert.equal(typeof layer.detail.params, 'function', layer.id);
    for (const feature of [
      { id: 'a', lat: 37.8, lon: -122.47, props: { station: '9414290' } },
      { id: 'b', lat: 1.2, lon: 103.9, props: {} },
    ]) {
      const params = layer.detail.params(feature);
      assert.ok(isPlainObject(params), `${layer.id} params`);
      assert.ok(Object.keys(params).length > 0, `${layer.id} params`);
    }
  }
});

test('a tide station asks for its own readings; a gauge with none asks for nothing', () => {
  const { detail } = seaLayerById('sea-tides');
  assert.deepEqual(
    detail.params({ props: { station: '9414290', source: 'CO-OPS' } }),
    { id: '9414290' },
  );
  assert.deepEqual(detail.params({ props: { station: '9414290' } }), {
    id: '9414290',
  });
  // A null parameter is how a layer says "no request for this one".
  assert.deepEqual(
    detail.params({ props: { station: 'sing', source: 'IOC' } }),
    { id: null },
  );
  assert.equal(detail.params({ props: {} }).id ?? null, null);
  assert.equal(detail.params({}).id ?? null, null);
});

test('a merging layer drops only from datasets that come after another', () => {
  const merging = SEA_FEATURE_LAYERS.filter((layer) => layer.merge);
  assert.ok(merging.length > 0);
  for (const layer of merging) {
    const { merge, datasets } = layer;
    assert.deepEqual(
      Object.keys(merge).sort(),
      ['drop', 'radiusKm'],
      `${layer.id} merge`,
    );
    assert.ok(
      Number.isFinite(merge.radiusKm) && merge.radiusKm > 0,
      `${layer.id} radiusKm`,
    );
    assert.ok(merge.radiusKm <= 50, `${layer.id}: a merge radius is local`);
    assert.ok(
      Array.isArray(merge.drop) && merge.drop.length > 0,
      `${layer.id} drop`,
    );
    assert.equal(new Set(merge.drop).size, merge.drop.length, layer.id);
    for (const dataset of merge.drop) {
      assert.ok(
        datasets.includes(dataset),
        `${layer.id} drops from ${dataset}, which it does not read`,
      );
      assert.notEqual(
        dataset,
        datasets[0],
        `${layer.id}: the first dataset has nothing before it to yield to`,
      );
    }
  }
  assert.ok(seaLayerById('sea-tides').merge, 'tide gauges merge two networks');
  assert.ok(seaLayerById('sea-platforms').merge, 'platforms merge registers');
});

test('a layer that names its feeds names only feeds it reads', () => {
  const naming = SEA_FEATURE_LAYERS.filter((layer) => layer.sourceNames);
  assert.ok(naming.length > 0);
  for (const layer of naming) {
    assert.ok(isPlainObject(layer.sourceNames), layer.id);
    const named = Object.keys(layer.sourceNames);
    assert.ok(named.length > 0, layer.id);
    for (const dataset of named) {
      assert.ok(
        layer.datasets.includes(dataset),
        `${layer.id} names ${dataset}, which it does not read`,
      );
      assert.ok(isText(layer.sourceNames[dataset]), `${layer.id} ${dataset}`);
    }
    // With one feed there is nothing to tell apart.
    assert.ok(layer.datasets.length > 1, layer.id);
    // The card's last line is the feature's own feed.
    const feature = { ...fullFeature(layer), dataset: named[0] };
    assert.ok(
      featureDetailLines(layer, feature)
        .at(-1)
        .startsWith(`${layer.sourceNames[named[0]]} · `),
      layer.id,
    );
  }
});

test('a layer with several datasets has a name for each in its source list', () => {
  const several = SEA_FEATURE_LAYERS.filter(
    (layer) => layer.datasets.length > 1,
  );
  assert.ok(several.length > 0);
  for (const layer of several) {
    const names = layer.datasets.map(
      (dataset) =>
        layer.datasetNames?.[dataset] ?? layer.sourceNames?.[dataset],
    );
    names.forEach((name, index) =>
      assert.ok(isText(name), `${layer.id} ${layer.datasets[index]}`),
    );
    assert.equal(
      new Set(names).size,
      names.length,
      `${layer.id}: two datasets read the same: ${names.join(', ')}`,
    );
  }
  for (const layer of SEA_FEATURE_LAYERS.filter(
    (entry) => entry.datasetNames,
  )) {
    assert.ok(isPlainObject(layer.datasetNames), layer.id);
    assert.deepEqual(
      Object.keys(layer.datasetNames).sort(),
      [...layer.datasets].sort(),
      `${layer.id} names each dataset it reads and no other`,
    );
  }
});

test('air pressure has a line of its own, shown without an air temperature too', () => {
  const reporting = SEA_FEATURE_LAYERS.filter((layer) =>
    everyField(layer).some((field) => field.key === 'pressure'),
  );
  assert.deepEqual(reporting.map((layer) => layer.id).sort(), [
    'sea-buoys',
    'sea-observing',
    'sea-probe',
    'sea-tides',
  ]);
  for (const layer of reporting) {
    const station = { lat: 56.5, lon: 3.25, props: { pressure: 1012.4 } };
    assert.equal(
      featureDetailLines(layer, station)[0],
      'Pressure: 1012 hPa',
      layer.id,
    );
  }
});

test('a buoy’s wind is in knots on its label as on its card', () => {
  const layer = seaLayerById('sea-buoys');
  const buoy = { lat: 56.5, lon: 3.25, props: { windSpeed: 10 } };
  assert.equal(featureLabel(layer, buoy), '19 kn');
  assert.equal(featureDetailLines(layer, buoy)[0], 'Wind: 19.4 kn');
});

test('the year a wreck sank is written as a year, and a vaguer date as it was given', () => {
  const layer = seaLayerById('sea-wrecks');
  const sunk = (value) =>
    featureDetailLines(
      layer,
      { lat: 56.5, lon: 3.25, props: { sunk: value } },
      { formatNumber: (number) => number.toLocaleString('en-US') },
    )[0];
  assert.equal(sunk(1943), 'Sunk: 1943');
  assert.equal(sunk('1943'), 'Sunk: 1943');
  assert.equal(sunk('17th century'), 'Sunk: 17th century');
});

test('the probe layer drops points, reads them from sea-point and knows every state a point can be in', () => {
  const probes = SEA_FEATURE_LAYERS.filter((layer) => layer.probe);
  assert.deepEqual(
    probes.map((layer) => layer.id),
    ['sea-probe'],
  );
  const layer = seaLayerById('sea-probe');
  const { probe } = layer;
  assert.deepEqual(Object.keys(probe).sort(), [
    'emptyKind',
    'failedKind',
    'hint',
    'max',
    'pendingKind',
  ]);
  assert.ok(Number.isInteger(probe.max) && probe.max >= 1 && probe.max <= 50);
  assert.ok(isText(probe.hint));
  assert.ok(Object.hasOwn(layer.kinds, probe.pendingKind), 'pending kind');
  assert.ok(Object.hasOwn(layer.kinds, probe.emptyKind), 'empty kind');
  assert.ok(Object.hasOwn(layer.kinds, probe.failedKind), 'failed kind');
  assert.equal(
    new Set([probe.pendingKind, probe.emptyKind, probe.failedKind]).size,
    3,
  );
  assert.deepEqual(layer.datasets, []);
  assert.equal(layer.detail.dataset, 'sea-point');
  assert.deepEqual(layer.detail.params({ lat: 37.75, lon: -122.84 }), {
    lat: 37.75,
    lon: -122.84,
  });
  assert.deepEqual(
    layer.detail.params({ lat: 0, lon: 0 }),
    { lat: 0, lon: 0 },
    'the equator and the prime meridian are real coordinates',
  );
  // A point's kind is its state, not something to filter by.
  assert.equal(layer.kindChips, false);
  assert.ok(layer.labelLimit >= probe.max, 'every dropped point can be named');
  assert.ok((layer.maxCardLines ?? 9) <= 9);
});

test('a dropped point is labelled with its reading once it has one', () => {
  const layer = seaLayerById('sea-probe');
  const point = (props) => ({
    id: 'probe:37.75,-122.84',
    kind: 'moderate',
    name: '37.75°N 122.84°W',
    lat: 37.75,
    lon: -122.84,
    props,
  });
  assert.equal(featureLabel(layer, point({})), '37.75°N 122.84°W');
  assert.equal(
    featureLabel(layer, point({ waveHeight: 2.345, depth: 87.4 })),
    '2.3 m · ▾ 87 m',
  );
  assert.equal(featureLabel(layer, point({ depth: 87.4 })), '▾ 87 m');
  assert.equal(
    featureLabel(layer, point({ waveHeight: 0 })),
    '0.0 m',
    'a flat calm is a reading',
  );
});

// ── Imagery layers ────────────────────────────────────────────────────────

const IMAGERY_KEYS = [
  'url',
  'kind',
  'layers',
  'parameters',
  'subdomains',
  'bounds',
  'scheme',
  'minimumLevel',
  'maximumLevel',
  'tileSize',
  'time',
  'alpha',
  'opaque',
  'order',
  'credit',
  'creditText',
];
/** What Cesium's URL template understands, and the day the layer fills in. */
const TEMPLATE_TAGS = [
  'x',
  'y',
  'z',
  's',
  'reverseX',
  'reverseY',
  'reverseZ',
  'westDegrees',
  'southDegrees',
  'eastDegrees',
  'northDegrees',
  'westProjected',
  'southProjected',
  'eastProjected',
  'northProjected',
  'width',
  'height',
  'sea_time',
];

/** Check one provider definition: a descriptor's imagery, or it with a variant applied. */
function assertImagery(imagery, where) {
  assert.deepEqual(
    Object.keys(imagery).filter((key) => !IMAGERY_KEYS.includes(key)),
    [],
    `${where} has a key the provider factory does not read`,
  );
  const url = new URL(imagery.url);
  assert.equal(url.protocol, 'https:', `${where}: tiles load on an https page`);
  assert.ok(isText(imagery.credit), `${where} credit`);
  assert.ok(isText(imagery.creditText), `${where} creditText`);
  assert.ok(imagery.alpha > 0 && imagery.alpha <= 1, `${where} alpha`);
  assert.ok(Number.isFinite(imagery.order), `${where} order`);
  assert.ok(
    Number.isInteger(imagery.maximumLevel) &&
      imagery.maximumLevel >= 1 &&
      imagery.maximumLevel <= 22,
    `${where} maximumLevel`,
  );
  if (imagery.minimumLevel !== undefined)
    assert.ok(
      Number.isInteger(imagery.minimumLevel) &&
        imagery.minimumLevel >= 0 &&
        imagery.minimumLevel <= imagery.maximumLevel,
      `${where} minimumLevel`,
    );
  if (imagery.opaque !== undefined)
    assert.equal(typeof imagery.opaque, 'boolean', `${where} opaque`);
  if (imagery.tileSize !== undefined)
    assert.ok([256, 512].includes(imagery.tileSize), `${where} tileSize`);
  if (imagery.scheme !== undefined)
    assert.equal(imagery.scheme, 'geographic', `${where} scheme`);
  if (imagery.parameters !== undefined)
    assert.ok(isPlainObject(imagery.parameters), `${where} parameters`);
  if (imagery.bounds !== undefined) {
    assert.equal(imagery.bounds.length, 4, `${where} bounds`);
    const [west, south, east, north] = imagery.bounds;
    assert.ok(imagery.bounds.every(Number.isFinite), `${where} bounds`);
    assert.ok(west >= -180 && east <= 180 && west < east, `${where} bounds`);
    assert.ok(south >= -90 && north <= 90 && south < north, `${where} bounds`);
  }
  if (imagery.time !== undefined)
    assert.ok(
      ['default', 'yesterday', 'two-days-ago'].includes(imagery.time),
      `${where} time`,
    );
  const tags = [...imagery.url.matchAll(/\{([^{}]*)\}/g)].map(
    (match) => match[1],
  );
  if (imagery.kind === 'wms') {
    assert.ok(isText(imagery.layers), `${where} WMS layers`);
    assert.deepEqual(tags, [], `${where}: a WMS endpoint is not a template`);
    assert.equal(url.search, '', `${where}: the provider adds the query`);
    assert.equal(imagery.time, undefined, `${where}: WMS takes no day`);
    return;
  }
  assert.ok(
    imagery.kind === undefined || imagery.kind === 'template',
    `${where} kind ${imagery.kind}`,
  );
  for (const tag of tags)
    assert.ok(TEMPLATE_TAGS.includes(tag), `${where} unknown tag {${tag}}`);
  const has = (...wanted) => wanted.every((tag) => tags.includes(tag));
  assert.ok(
    has('x', 'y', 'z') ||
      has('westProjected', 'southProjected', 'eastProjected', 'northProjected'),
    `${where}: the URL addresses a tile`,
  );
  // Only the first {sea_time} is filled in.
  assert.ok(
    tags.filter((tag) => tag === 'sea_time').length <= 1,
    `${where}: one day per URL`,
  );
  if (imagery.time !== undefined)
    assert.ok(has('sea_time'), `${where}: a day with nowhere to go`);
}

test('every imagery layer names a public raster service the provider factory understands', () => {
  for (const layer of SEA_IMAGERY_LAYERS) {
    assert.deepEqual(
      Object.keys(layer).filter(
        (key) =>
          ![
            'id',
            'group',
            'name',
            'icon',
            'source',
            'blurb',
            'imagery',
            'legend',
            'variants',
          ].includes(key),
      ),
      [],
      `${layer.id} has a key the imagery layer does not read`,
    );
    assertImagery(layer.imagery, layer.id);
  }
});

test('every variant is a choice with its own name that still makes a valid service', () => {
  const withVariants = SEA_IMAGERY_LAYERS.filter((layer) => layer.variants);
  assert.ok(withVariants.length > 0);
  for (const layer of withVariants) {
    assert.ok(
      Array.isArray(layer.variants) && layer.variants.length >= 2,
      `${layer.id}: one variant is no choice`,
    );
    const ids = layer.variants.map((variant) => variant.id);
    const labels = layer.variants.map((variant) => variant.label);
    assert.equal(new Set(ids).size, ids.length, `${layer.id} variant ids`);
    assert.equal(new Set(labels).size, labels.length, `${layer.id} labels`);
    for (const variant of layer.variants) {
      const where = `${layer.id} variant ${variant.id}`;
      assert.match(variant.id, SLUG, where);
      assert.ok(isText(variant.label), `${where} label`);
      const { id: _id, label: _label, also = [], ...overrides } = variant;
      assert.ok(Object.keys(overrides).length > 0, `${where} changes nothing`);
      const main = { ...layer.imagery, ...overrides };
      assertImagery(main, where);
      for (const extra of also) {
        // A second service is drawn at the layer's own opacity and place.
        assert.ok(!('alpha' in extra) && !('order' in extra), where);
        assertImagery(
          { ...extra, alpha: main.alpha, order: main.order },
          `${where}, its second service`,
        );
        const [west, south, east, north] = extra.bounds;
        const [mainWest, mainSouth, mainEast, mainNorth] = main.bounds;
        assert.ok(
          east <= mainWest ||
            west >= mainEast ||
            north <= mainSouth ||
            south >= mainNorth,
          `${where}: its services cover different waters`,
        );
      }
    }
    // The layer opens on its first variant, which must be what the
    // descriptor's own imagery block shows.
    const { id: _id, label: _label, also: _also, ...first } = layer.variants[0];
    assert.deepEqual(
      { ...layer.imagery, ...first },
      layer.imagery,
      `${layer.id}: the first variant is the default`,
    );
  }
});

test('a legend entry is a colour with one caption', () => {
  const withLegend = SEA_IMAGERY_LAYERS.filter((layer) => layer.legend);
  assert.ok(withLegend.length > 0);
  for (const layer of withLegend) {
    assert.ok(
      Array.isArray(layer.legend) && layer.legend.length > 0,
      `${layer.id} legend`,
    );
    for (const entry of layer.legend) {
      const where = `${layer.id} legend ${JSON.stringify(entry)}`;
      assert.match(entry.color, HEX_COLOR, where);
      // `text` is a value shown as written; `label` is translated.
      assert.equal(
        Number(entry.text !== undefined) + Number(entry.label !== undefined),
        1,
        where,
      );
      assert.ok(isText(entry.text ?? entry.label), where);
      assert.deepEqual(
        Object.keys(entry).filter(
          (key) => !['text', 'label', 'color'].includes(key),
        ),
        [],
        where,
      );
    }
    const captions = layer.legend.map((entry) => entry.text ?? entry.label);
    assert.equal(new Set(captions).size, captions.length, `${layer.id} legend`);
  }
});

test('no two imagery layers share a place in the draw order', () => {
  const byOrder = new Map();
  for (const layer of SEA_IMAGERY_LAYERS)
    byOrder.set(layer.imagery.order, [
      ...(byOrder.get(layer.imagery.order) || []),
      layer.id,
    ]);
  assert.deepEqual(
    [...byOrder.values()].filter((ids) => ids.length > 1),
    [],
  );
});

test('reference overlays draw above the data rasters, and the seabed below them all', () => {
  const order = (id) => seaLayerById(id).imagery.order;
  const orders = SEA_IMAGERY_LAYERS.map((layer) => layer.imagery.order);
  assert.equal(order('sea-bathymetry'), Math.min(...orders));
  assert.equal(order('sea-ocean-names'), Math.max(...orders));
  for (const raster of [
    'sea-surface-temperature',
    'sea-ice',
    'sea-currents',
    'sea-wave-height',
  ]) {
    assert.ok(order(raster) > order('sea-depth-contours'), raster);
    for (const reference of ['sea-eez', 'sea-seamarks', 'sea-ocean-names'])
      assert.ok(order(reference) > order(raster), `${reference} > ${raster}`);
  }
  // Only the seabed base is opaque; anything else would hide what is under it.
  assert.deepEqual(
    SEA_IMAGERY_LAYERS.filter((layer) => layer.imagery.opaque === true).map(
      (layer) => layer.id,
    ),
    ['sea-bathymetry'],
  );
});
