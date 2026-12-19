import assert from 'node:assert/strict';
import test from 'node:test';
import { fakeMarine, feature, httpError } from './seaTestDoubles.mjs';

// Sea layers exist only in the sea edition, which the layer registry reads
// as it loads: name the edition before loading anything that reaches it.
process.env.GEV_EDITION = 'poseidon';
const { SEA_FEATURE_LAYERS, SEA_LAYERS, seaLayerById } =
  await import('../../layers/marine/catalog.js');
const { REGISTERED_LAYER_IDS } = await import('../../data/layerState.js');
const { composeCatalog } = await import('../catalog.js');
const { findSeaFeatures, listSeaLayers, seaTools } = await import('./sea.js');

const catalog = composeCatalog({
  tools: seaTools,
  services: { marine: fakeMarine() },
});

test('the sea layer list is the catalog: every layer with what it shows', async () => {
  const result = await catalog.call('list_sea_layers', {});
  const { rows, total, truncated } = result.data;
  assert.equal(total, SEA_LAYERS.length);
  assert.equal(truncated, false);
  assert.deepEqual(
    rows.map((row) => row.id),
    SEA_LAYERS.map((layer) => layer.id),
  );
  const imagery = SEA_LAYERS.filter((layer) => layer.imagery).length;
  assert.equal(
    result.summary,
    `${SEA_LAYERS.length} sea layers: ${SEA_LAYERS.length - imagery} of ` +
      `features and ${imagery} of imagery.`,
  );
  const ports = seaLayerById('sea-ports');
  assert.deepEqual(
    rows.find((row) => row.id === 'sea-ports'),
    {
      id: 'sea-ports',
      name: ports.name,
      group: ports.group,
      type: 'features',
      source: ports.source,
      shows: ports.blurb,
      kinds: Object.keys(ports.kinds),
    },
  );
  // Plain words an assistant can read, not message descriptors.
  for (const row of rows)
    for (const field of ['id', 'name', 'group', 'source', 'shows'])
      assert.ok(
        typeof row[field] === 'string' && row[field].length > 0,
        `${row.id} has no ${field}`,
      );
  assert.ok(rows.some((row) => row.type === 'imagery'));
  // A picture has no kinds to choose between.
  for (const row of rows)
    assert.equal(Object.hasOwn(row, 'kinds'), row.type === 'features', row.id);
  // Every id is one a view can carry.
  for (const row of rows)
    assert.ok(REGISTERED_LAYER_IDS.includes(row.id), `${row.id} is unknown`);
});

test('a layer that loads what is in view says how low the camera must be', async () => {
  const { rows } = (await catalog.call('list_sea_layers', {})).data;
  const scoped = SEA_LAYERS.filter(
    (layer) => layer.view?.maxAltitudeM && !layer.view.adaptive,
  );
  assert.ok(scoped.length > 0);
  for (const layer of scoped)
    assert.equal(
      rows.find((row) => row.id === layer.id).draws_below_altitude_m,
      layer.view.maxAltitudeM,
    );
  // The rest draw from any height, the sea state grid included.
  const anyHeight = rows.filter(
    (row) => !scoped.some((layer) => layer.id === row.id),
  );
  assert.ok(anyHeight.some((row) => row.id === 'sea-state'));
  for (const row of anyHeight)
    assert.equal(Object.hasOwn(row, 'draws_below_altitude_m'), false);
});

test('layers are listed by group, up to a limit', async () => {
  const { group } = seaLayerById('sea-ports');
  const inGroup = SEA_LAYERS.filter((layer) => layer.group === group);
  const grouped = await catalog.call('list_sea_layers', { group });
  assert.deepEqual(
    grouped.data.rows.map((row) => row.id),
    inGroup.map((layer) => layer.id),
  );
  assert.match(
    grouped.summary,
    new RegExp(`^${inGroup.length} sea layers? in the ${group} group: `),
  );
  const first = await catalog.call('list_sea_layers', { limit: 3 });
  assert.deepEqual(
    [first.data.returned, first.data.total, first.data.truncated],
    [3, SEA_LAYERS.length, true],
  );
  await assert.rejects(
    catalog.call('list_sea_layers', { group: 'no-such-group' }),
    (error) => error.code === 'invalid_arguments',
  );
});

// ── What any layer holds ──────────────────────────────────────────────────

/** The datasets of the two layers asked for, each answering from a table. */
const lightsAndMarinas = (overrides = {}) =>
  fakeMarine({
    'wikidata-lighthouses': [
      feature({
        id: 'lighthouse:Q1',
        kind: 'lighthouse',
        name: 'Pigeon Point Light',
        lat: 37.18,
        lon: -122.39,
        props: { height: 35 },
      }),
      feature({
        id: 'lighthouse:Q2',
        kind: 'lighthouse',
        name: 'Fastnet Light',
        lat: 51.39,
        lon: -9.6,
      }),
    ],
    'emodnet-marinas': [
      feature({
        id: 'emodnet-marina:3',
        kind: 'marina',
        name: 'Fixture Yacht Harbour',
        lat: 37.5,
        lon: -122.48,
      }),
    ],
    ...overrides,
  });
const finder = (marine) =>
  composeCatalog({ tools: [findSeaFeatures], services: { marine } });

test('any feature layer can be read in an area, nearest first, each row naming its layer', async () => {
  const marine = lightsAndMarinas();
  const result = await finder(marine).call('find_sea_features', {
    layers: ['sea-lighthouses', 'sea-marinas'],
    area: { lat: 37.5, lon: -122.5, radius_km: 60 },
  });
  assert.equal(
    result.summary,
    '2 sea features in 60 km around 37.500, -122.500; ' +
      'most by layer: sea-lighthouses (1), sea-marinas (1).',
  );
  assert.deepEqual(
    result.data.rows.map((row) => [row.layer, row.id]),
    [
      ['sea-marinas', 'emodnet-marina:3'],
      ['sea-lighthouses', 'lighthouse:Q1'],
    ],
  );
  const [near, far] = result.data.rows;
  assert.ok(near.distance_km < far.distance_km);
  assert.equal(far.name, 'Pigeon Point Light');
  assert.deepEqual(result.data.by_layer.groups, [
    { value: 'sea-lighthouses', count: 1 },
    { value: 'sea-marinas', count: 1 },
  ]);
  assert.deepEqual([...result.data.view.layers].sort(), [
    'sea-lighthouses',
    'sea-marinas',
  ]);
  // Each dataset is asked once, for the area's own box.
  const asked = marine.calls.map((call) => call.dataset);
  assert.equal(new Set(asked).size, asked.length);
  assert.ok(marine.calls.every((call) => call.params?.bbox));
});

test('features are found by part of a name, or by kind, anywhere', async () => {
  const byName = await finder(lightsAndMarinas()).call('find_sea_features', {
    layers: ['sea-lighthouses'],
    name: 'fastnet',
  });
  assert.equal(byName.summary, '1 sea feature matching "fastnet" worldwide.');
  assert.equal(byName.data.rows[0].id, 'lighthouse:Q2');
  assert.equal(Object.hasOwn(byName.data.rows[0], 'distance_km'), false);

  const byKind = await finder(lightsAndMarinas()).call('find_sea_features', {
    layers: ['sea-lighthouses', 'sea-marinas'],
    kinds: ['marina'],
  });
  assert.deepEqual(
    byKind.data.rows.map((row) => row.kind),
    ['marina'],
  );
  // Both layers were read, so both stay in the view and the sources.
  assert.equal(byKind.data.sources.length, 2);
  assert.match(
    byKind.summary,
    /^1 sea feature of kind marina worldwide; most by layer/,
  );
});

test('a kind the chosen layers do not have is refused, with the ones they do', async () => {
  const marine = lightsAndMarinas();
  const [light] = Object.keys(seaLayerById('sea-lighthouses').kinds);
  await assert.rejects(
    finder(marine).call('find_sea_features', {
      layers: ['sea-lighthouses', 'sea-marinas'],
      kinds: [light, 'banana'],
    }),
    (error) =>
      error.code === 'invalid_arguments' &&
      error.message.startsWith(
        'No such kind here: banana; sea-lighthouses has ',
      ) &&
      /; sea-marinas has marina$/.test(error.message),
  );
  assert.equal(marine.calls.length, 0, 'nothing is read for it');
});

test('a military area is looked up by its use, as it has no name', async () => {
  const area = (id, use, lat) =>
    feature({
      id,
      kind: 'military',
      lat,
      lon: 3,
      props: { use, country: 'Denmark, Sweden', status: 'In use' },
    });
  const marine = fakeMarine({
    'emodnet-military-areas': [
      area('mil:1', 'Firing Area, Surface Exercise', 55),
      area('mil:2', 'Submarine Exercise Area', 56),
    ],
    'us-danger-zones': [],
  });
  const result = await finder(marine).call('find_sea_features', {
    layers: ['sea-restricted-areas'],
    name: 'firing',
  });
  assert.equal(result.summary, '1 sea feature matching "firing" worldwide.');
  assert.deepEqual(result.data.rows, [
    {
      layer: 'sea-restricted-areas',
      id: 'mil:1',
      name: null,
      kind: 'military',
      lat: 55,
      lon: 3,
      country: 'Denmark, Sweden',
      use: 'Firing Area, Surface Exercise',
      status: 'In use',
      source: 'emodnet-military-areas',
    },
  ]);
});

test('only layers that hold features can be read, and only so many at once', async () => {
  const { enum: offered } = findSeaFeatures.inputSchema.properties.layers.items;
  for (const layer of SEA_LAYERS)
    assert.equal(
      offered.includes(layer.id),
      SEA_FEATURE_LAYERS.includes(layer) && layer.datasets.length > 0,
      layer.id,
    );
  const refuse = (args) =>
    assert.rejects(
      finder(lightsAndMarinas()).call('find_sea_features', args),
      (error) => error.code === 'invalid_arguments',
    );
  await refuse({});
  await refuse({ layers: [] });
  await refuse({ layers: ['sea-bathymetry'] });
  await refuse({ layers: ['sea-probe'] });
  await refuse({ layers: offered.slice(0, 7) });
});

test('a layer that does not answer is named, and the other still lists', async () => {
  const result = await finder(
    lightsAndMarinas({ 'emodnet-marinas': httpError(502) }),
  ).call('find_sea_features', {
    layers: ['sea-lighthouses', 'sea-marinas'],
  });
  assert.equal(
    result.summary,
    'At least 2 sea features worldwide; most by layer: sea-lighthouses (2). ' +
      'Unknown: sea-marinas. No answer from emodnet-marinas.',
  );
  // Nor is a layer with nothing to show the same as one that did not answer.
  const none = await finder(
    lightsAndMarinas({ 'emodnet-marinas': httpError(502) }),
  ).call('find_sea_features', {
    layers: ['sea-lighthouses', 'sea-marinas'],
    area: { lat: 0, lon: -30, radius_km: 60 },
  });
  assert.match(
    none.summary,
    /^0 sea features in 60 km around 0\.000, -30\.000 from the sources that answered\./,
  );
  assert.equal(none.data.total, null);
  await assert.rejects(
    finder(fakeMarine({})).call('find_sea_features', {
      layers: ['sea-lighthouses'],
    }),
    (error) => error.code === 'unavailable',
  );
});

test('the sea tools are read-only queries over the marine service, each named once', () => {
  assert.deepEqual(
    seaTools.map((tool) => tool.name),
    [
      'find_ports',
      'get_chokepoints',
      'find_offshore_infrastructure',
      'find_wrecks',
      'find_undersea_features',
      'get_buoy_observations',
      'get_tides',
      'get_sea_conditions',
      'get_navigational_warnings',
      'get_marine_hazards',
      'find_sea_features',
      'list_sea_layers',
    ],
  );
  assert.equal(seaTools.at(-1), listSeaLayers);
  for (const tool of seaTools) {
    assert.equal(tool.kind, 'query', tool.name);
    assert.equal(tool.annotations.readOnlyHint, true, tool.name);
    assert.ok(tool.requires.includes('marine'), tool.name);
    assert.equal(tool.inputSchema.additionalProperties, false, tool.name);
    assert.match(tool.description, /^[A-Z].*\.$/s, tool.name);
  }
  assert.deepEqual(
    catalog.list().map((tool) => tool.name),
    seaTools.map((tool) => tool.name),
  );
});

test('without the marine service no sea tool is offered', async () => {
  const without = composeCatalog({ tools: seaTools, services: {} });
  assert.deepEqual(without.list(), []);
  await assert.rejects(without.call('find_ports', {}));
});
