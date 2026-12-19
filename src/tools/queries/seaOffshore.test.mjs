import assert from 'node:assert/strict';
import test from 'node:test';
import { fakeMarine, feature, httpError } from './seaTestDoubles.mjs';

// Sea layers exist only in the sea edition, which the layer registry reads
// as it loads: name the edition before loading anything that reaches it.
process.env.GEV_EDITION = 'poseidon';
const { composeCatalog } = await import('../catalog.js');
const { seaLayerById } = await import('../../layers/marine/catalog.js');
const { layerDatasets, layerSpanLimit } = await import('./seaData.js');
const { findOffshoreInfrastructure, findUnderseaFeatures, findWrecks } =
  await import('./seaOffshore.js');

const catalogOver = (marine) =>
  composeCatalog({
    tools: [findOffshoreInfrastructure, findWrecks, findUnderseaFeatures],
    services: { marine },
  });

/**
 * Every dataset of these layers answering with nothing, so a test lists only
 * the ones it gives features and a dataset added to a layer later stays
 * quiet rather than unserved.
 */
const quiet = (layers) =>
  Object.fromEntries(layerDatasets(layers).map((dataset) => [dataset, []]));

const OFFSHORE_LAYERS = [
  'sea-platforms',
  'sea-wind-farms',
  'sea-pipelines',
  'sea-seabed-cables',
];
const northSea = { bbox: [0, 52, 6, 58] };

const offshore = (overrides = {}) =>
  fakeMarine({
    ...quiet(OFFSHORE_LAYERS),
    'emodnet-platforms': {
      label: 'EMODnet platforms',
      features: [
        feature({
          id: 'emodnet:p1',
          kind: 'platform',
          name: 'Alpha',
          lat: 55.005,
          lon: 3.1055,
          props: {
            country: 'United Kingdom',
            status: 'Operational',
            operator: 'Northern Energy',
          },
        }),
        feature({
          id: 'emodnet:p2',
          kind: 'decommissioned',
          name: 'Gamma',
          lat: 56.5,
          lon: 2,
          props: { country: 'Norway', status: 'Decommissioned', removed: 2019 },
        }),
        // Inside the box the app was asked for, outside nothing: the fake
        // answers with everything, as a whole-world dataset may.
        feature({ id: 'emodnet:p3', name: 'Far Field', lat: 61, lon: 2 }),
      ],
    },
    // The national register EMODnet took Alpha from: thirty meters apart,
    // inside the radius the layer catalog merges platforms at.
    'nsta-surface': {
      label: 'NSTA surface infrastructure',
      features: [
        feature({
          id: 'nsta:1',
          kind: 'platform',
          name: 'ALPHA',
          lat: 55.005,
          lon: 3.105,
          props: {
            country: 'United Kingdom',
            status: 'Operational',
            operator: 'Northern Energy',
            structure: 'Fixed steel',
            waterDepth: 92,
          },
        }),
      ],
    },
    'nga-modu': {
      label: 'NGA mobile drilling units',
      features: [
        feature({
          id: 'modu:1',
          kind: 'mobile',
          name: 'Rig Seven',
          lat: 54.2,
          lon: 2.4,
          props: { mmsi: '232001234', reported: Date.UTC(2026, 4, 28) },
        }),
      ],
    },
    'emodnet-wind-farms': {
      label: 'EMODnet wind farms',
      features: [
        feature({
          id: 'wind:1',
          kind: 'operational',
          name: 'North Farm',
          lat: 53.9,
          lon: 1.8,
          geometry: {
            type: 'areas',
            rings: [
              [
                [1.6, 53.8],
                [2, 53.8],
                [2, 54],
                [1.6, 54],
                [1.6, 53.8],
              ],
            ],
          },
          props: {
            country: 'United Kingdom',
            status: 'Production',
            capacityMw: 1200,
            turbines: 174,
            operator: 'Northern Energy',
          },
        }),
      ],
    },
    'emodnet-pipelines': {
      label: 'EMODnet pipelines',
      features: [
        // Labelled outside the area, and crossing it between two vertices
        // that are outside it too.
        feature({
          id: 'pipe:1',
          kind: 'gas',
          name: 'Trunk Line',
          lat: 59,
          lon: 1,
          geometry: {
            type: 'lines',
            paths: [
              [
                [-1, 57],
                [7, 57],
              ],
            ],
          },
          props: { medium: 'Gas', operator: 'Gasline', diameterIn: 44 },
        }),
      ],
    },
    'emodnet-power-cables': {
      label: 'EMODnet power cables',
      features: [
        feature({
          id: 'cable:1',
          kind: 'power',
          name: 'Link Cable',
          lat: 55.8,
          lon: 4.5,
          geometry: {
            type: 'lines',
            paths: [
              [
                [3.5, 55.2],
                [5.5, 56.5],
              ],
            ],
          },
          props: { voltageKv: 525, status: 'In use' },
        }),
      ],
    },
    ...overrides,
  });

test('offshore infrastructure of every kind is listed once, nearest first', async () => {
  const marine = offshore();
  const result = await catalogOver(marine).call(
    'find_offshore_infrastructure',
    { area: northSea, group_by: 'operator' },
  );
  assert.equal(
    result.summary,
    '3 platforms and rigs; 1 wind farm, lease or turbine; 1 pipeline; ' +
      '1 power or telecom cable in the requested box; ' +
      'most by operator: Northern Energy (2), Gasline (1); 3 unknown.',
  );
  assert.deepEqual(
    result.data.rows.map((row) => [row.category, row.name, row.id]),
    [
      // The register's record of Alpha; EMODnet's copy of it is left out.
      ['platforms', 'ALPHA', 'nsta:1'],
      ['cables', 'Link Cable', 'cable:1'],
      ['platforms', 'Rig Seven', 'modu:1'],
      ['wind', 'North Farm', 'wind:1'],
      ['platforms', 'Gamma', 'emodnet:p2'],
      ['pipelines', 'Trunk Line', 'pipe:1'],
    ],
  );
  assert.deepEqual(result.data.rows[0], {
    category: 'platforms',
    id: 'nsta:1',
    name: 'ALPHA',
    kind: 'platform',
    lat: 55.005,
    lon: 3.105,
    distance_km: 6.7,
    country: 'United Kingdom',
    status: 'Operational',
    operator: 'Northern Energy',
    structure: 'Fixed steel',
    water_depth_m: 92,
    source: 'NSTA surface infrastructure',
  });
  const farm = result.data.rows[3];
  assert.deepEqual(
    [farm.shape, farm.capacity_mw, farm.turbines],
    ['area', 1200, 174],
  );
  const pipeline = result.data.rows[5];
  assert.deepEqual(
    [pipeline.shape, pipeline.carries, pipeline.diameter_in],
    ['line', 'Gas', 44],
  );
  // Two degrees of latitude north of the center, where the line passes.
  assert.ok(Math.abs(pipeline.distance_km - 222.4) < 0.5);
  assert.equal(
    result.data.rows[2].position_reported,
    '2026-05-28T00:00:00.000Z',
  );
  assert.deepEqual(result.data.counts, {
    platforms: 3,
    wind: 1,
    pipelines: 1,
    cables: 1,
  });
  assert.deepEqual(result.data.breakdown, {
    field: 'operator',
    groups: [
      { value: 'Northern Energy', count: 2 },
      { value: 'Gasline', count: 1 },
    ],
    other_count: 0,
    unknown_count: 3,
  });
  assert.deepEqual(result.data.view.layers, OFFSHORE_LAYERS);
  // Every register of every layer is asked: the server knows what each holds.
  assert.deepEqual(
    marine.calls.map((call) => call.dataset),
    layerDatasets(OFFSHORE_LAYERS),
  );
  // Counts are of what was kept: EMODnet's Alpha gave way to the register's.
  assert.equal(
    result.data.sources.find((source) => source.dataset === 'emodnet-platforms')
      .count,
    1,
  );
});

test('kinds narrow what is asked for and what a view turns on', async () => {
  const marine = offshore();
  const result = await catalogOver(marine).call(
    'find_offshore_infrastructure',
    { area: northSea, kinds: ['wind'] },
  );
  assert.equal(
    result.summary,
    '1 wind farm, lease or turbine in the requested box.',
  );
  assert.deepEqual(
    marine.calls.map((call) => call.dataset),
    layerDatasets(['sea-wind-farms']),
  );
  assert.deepEqual(result.data.counts, { wind: 1 });
  assert.deepEqual(result.data.view.layers, ['sea-wind-farms']);
  assert.equal(result.data.breakdown, undefined);
});

test('an area too wide for a register still answers from the others, and says so', async () => {
  // The server refuses a register that answers only for a smaller box.
  const marine = offshore({
    'boem-pipelines': httpError(400),
    'nsta-pipelines': httpError(400),
  });
  const result = await catalogOver(marine).call(
    'find_offshore_infrastructure',
    { area: { bbox: [-20, 40, 30, 70] }, kinds: ['pipelines'] },
  );
  const span = layerSpanLimit(seaLayerById('sea-pipelines'));
  assert.equal(
    result.summary,
    'At least 1 pipeline in the requested box.' +
      ' The area is too wide for boem-pipelines, nsta-pipelines' +
      ` (up to ${span} degrees on a side is sure to work).`,
  );
  assert.deepEqual(
    result.data.sources.find((source) => source.dataset === 'boem-pipelines'),
    {
      dataset: 'boem-pipelines',
      name: 'boem-pipelines',
      skipped: 'area_too_wide',
      max_span_deg: span,
    },
  );
});

test('a kind no source answered for is unknown, not none', async () => {
  const marine = offshore({
    'emodnet-telecom-cables': httpError(502),
    'emodnet-power-cables': httpError(502),
    'emodnet-platforms': httpError(502),
    'nsta-surface': [],
    'nga-modu': [],
  });
  const result = await catalogOver(marine).call(
    'find_offshore_infrastructure',
    { area: northSea },
  );
  assert.equal(
    result.summary,
    '0 platforms and rigs from the sources that answered; ' +
      '1 wind farm, lease or turbine; 1 pipeline; ' +
      'power and telecom cables unknown in the requested box. ' +
      'No answer from emodnet-platforms, emodnet-telecom-cables, emodnet-power-cables.',
  );
  assert.deepEqual(result.data.counts, {
    platforms: null,
    wind: 1,
    pipelines: 1,
    cables: null,
  });
  assert.deepEqual(
    [result.data.total, result.data.total_is_minimum],
    [2, true],
  );
});

test('a register that never answers does not hold the others back', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const answering = offshore();
  const marine = {
    getDataset: (dataset, options) =>
      dataset === 'boem-pipelines'
        ? new Promise(() => {})
        : answering.getDataset(dataset, options),
  };
  const reading = catalogOver(marine).call('find_offshore_infrastructure', {
    area: northSea,
    kinds: ['wind', 'pipelines'],
  });
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(30_000);
  const result = await reading;
  assert.equal(
    result.summary,
    '1 wind farm, lease or turbine; at least 1 pipeline in the requested ' +
      'box. boem-pipelines did not answer in time: ask again shortly.',
  );
  assert.deepEqual(result.data.counts, { wind: 1, pipelines: 1 });
  assert.equal(result.data.total_is_minimum, true);
});

test('pipelines a register held back are "at least" that many', async () => {
  const lines = Array.from({ length: 3 }, (_, index) =>
    feature({
      id: `boem:${index}`,
      kind: 'oil',
      lat: 55 + index / 10,
      lon: 3,
      props: { status: 'In service' },
    }),
  );
  const result = await catalogOver(
    offshore({
      'emodnet-pipelines': [],
      'boem-pipelines': {
        label: 'BOEM pipelines',
        features: lines,
        meta: { truncated: true },
      },
    }),
  ).call('find_offshore_infrastructure', {
    area: northSea,
    kinds: ['pipelines', 'cables'],
    group_by: 'status',
  });
  assert.equal(
    result.summary,
    'At least 3 pipelines; 1 power or telecom cable in the requested box; ' +
      'most by status: In service (3), In use (1). ' +
      'BOEM pipelines has more than one answer holds: ask for a smaller area.',
  );
  assert.equal(result.data.truncated, true);
  assert.equal(
    result.data.sources.find((source) => source.dataset === 'boem-pipelines')
      .truncated,
    true,
  );
});

test('offshore infrastructure needs an area and at least one source', async () => {
  await assert.rejects(
    catalogOver(offshore()).call('find_offshore_infrastructure', {}),
    (error) =>
      error.code === 'invalid_arguments' && /missing area/.test(error.message),
  );
  await assert.rejects(
    catalogOver(fakeMarine()).call('find_offshore_infrastructure', {
      area: northSea,
    }),
    (error) =>
      error.code === 'unavailable' &&
      /this app does not serve it/.test(error.message),
  );
});

const WRECK_LAYERS = ['sea-wrecks'];
const doverStrait = { bbox: [1, 50.5, 2, 51.5] };
const wrecks = () =>
  fakeMarine({
    ...quiet(WRECK_LAYERS),
    'ukho-wrecks': {
      label: 'UKHO wrecks',
      features: [
        feature({
          id: 'ukho:1',
          kind: 'dangerous',
          name: 'Example Steamer',
          lat: 51.05,
          lon: 1.5,
          props: {
            category: 'Dangerous wreck',
            vessel: 'Steam ship',
            flag: 'British',
            sunk: '1917',
            depth: 18.2,
            waterDepth: 31,
            lengthM: 110,
            tonnage: 4200,
            cargo: 'Coal',
          },
        }),
        feature({
          id: 'ukho:2',
          kind: 'wreck',
          lat: 51.3,
          lon: 1.2,
          props: { category: 'Non-dangerous wreck', depth: 40 },
        }),
      ],
    },
    'emodnet-heritage-wrecks': {
      label: 'EMODnet heritage wrecks',
      features: [
        feature({
          id: 'heritage:1',
          kind: 'heritage',
          name: 'Old Trader',
          lat: 50.9,
          lon: 1.6,
          props: {
            country: 'France',
            what: 'Wooden sailing vessel',
            sunk: '1740',
            protection: 'Listed',
          },
        }),
      ],
    },
    'emodnet-munitions': {
      label: 'EMODnet dumped munitions',
      features: [
        feature({
          id: 'munitions:1',
          kind: 'munitions',
          lat: 50.7,
          lon: 1.9,
          props: { what: 'Conventional munitions', note: 'Dump site' },
        }),
      ],
    },
  });

test('wrecks and seabed hazards in an area come nearest first, with what is recorded', async () => {
  const marine = wrecks();
  const result = await catalogOver(marine).call('find_wrecks', {
    area: doverStrait,
  });
  assert.equal(
    result.summary,
    '4 wrecks and seabed hazards in the requested box; ' +
      'most by kind: dangerous (1), heritage (1), munitions (1).',
  );
  assert.deepEqual(
    result.data.rows.map((row) => row.id),
    ['ukho:1', 'heritage:1', 'ukho:2', 'munitions:1'],
  );
  assert.deepEqual(result.data.rows[0], {
    id: 'ukho:1',
    name: 'Example Steamer',
    kind: 'dangerous',
    lat: 51.05,
    lon: 1.5,
    distance_km: 5.6,
    category: 'Dangerous wreck',
    vessel_type: 'Steam ship',
    flag: 'British',
    sunk: '1917',
    depth_over_wreck_m: 18.2,
    water_depth_m: 31,
    length_m: 110,
    tonnage: 4200,
    cargo: 'Coal',
    source: 'UKHO wrecks',
  });
  assert.equal(result.data.rows[3].name, null);
  assert.equal(result.data.rows[3].what, 'Conventional munitions');
  assert.equal(result.data.by_kind.groups.length, 4);
  assert.deepEqual(result.data.view.layers, WRECK_LAYERS);
  assert.ok(marine.calls.every((call) => call.params.bbox === '1,50.5,2,51.5'));

  const catalog = catalogOver(wrecks());
  const dangerous = await catalog.call('find_wrecks', {
    area: doverStrait,
    kinds: ['dangerous'],
  });
  assert.deepEqual(
    dangerous.data.rows.map((row) => row.id),
    ['ukho:1'],
  );
  const named = await catalog.call('find_wrecks', {
    area: doverStrait,
    name: 'trader',
  });
  assert.equal(
    named.summary,
    '1 wreck or seabed hazard matching "trader" in the requested box; ' +
      'most by kind: heritage (1).',
  );
});

test('an area too wide for the charted wrecks lists the other sources, and says so', async () => {
  const span = layerSpanLimit(seaLayerById('sea-wrecks'));
  assert.match(
    findWrecks.description,
    new RegExp(`left out of an area much wider than ${span} degrees`),
  );
  const wide = await catalogOver(
    fakeMarine({ ...quiet(WRECK_LAYERS), 'ukho-wrecks': httpError(400) }),
  ).call('find_wrecks', { area: { bbox: [-10, 40, 30, 60] } });
  assert.equal(
    wide.summary,
    '0 wrecks and seabed hazards in the requested box from the sources that answered.' +
      ` The area is too wide for ukho-wrecks (up to ${span} degrees on a side is sure to work).`,
  );
  assert.equal(wide.data.total, null);
  // The register failing is told apart from an area with no wrecks.
  const without = await catalogOver(
    fakeMarine({ ...quiet(WRECK_LAYERS), 'ukho-wrecks': httpError(502) }),
  ).call('find_wrecks', { area: doverStrait });
  assert.equal(
    without.summary,
    '0 wrecks and seabed hazards in the requested box from the sources that ' +
      'answered. No answer from ukho-wrecks.',
  );
});

test('a wreck list cut at its cap is a minimum, and none found among those read is not none', async () => {
  const cut = () => {
    const marine = wrecks();
    const { getDataset } = marine;
    marine.getDataset = async (dataset, options) => ({
      ...(await getDataset(dataset, options)),
      ...(dataset === 'ukho-wrecks' ? { meta: { truncated: true } } : {}),
    });
    return catalogOver(marine);
  };
  const all = await cut().call('find_wrecks', { area: doverStrait });
  assert.match(
    all.summary,
    /^At least 4 wrecks and seabed hazards in the requested box;/,
  );
  assert.match(
    all.summary,
    / UKHO wrecks has more than one answer holds: ask for a smaller area\.$/,
  );
  assert.deepEqual(
    [all.data.total, all.data.total_is_minimum, all.data.truncated],
    [4, true, true],
  );
  const named = await cut().call('find_wrecks', {
    area: doverStrait,
    name: 'Konigin Luise',
  });
  assert.equal(
    named.summary,
    '0 wrecks and seabed hazards matching "Konigin Luise" among the 4 read ' +
      'in the requested box. UKHO wrecks has more than one answer holds: ' +
      'ask for a smaller area.',
  );
  assert.deepEqual(
    [named.data.total, named.data.returned, named.data.truncated],
    [null, 0, true],
  );

  // With the whole list read, none of a kind is none, and says which.
  const munitions = await catalogOver(wrecks()).call('find_wrecks', {
    area: { bbox: [1, 51, 2, 51.5] },
    kinds: ['munitions', 'heritage'],
  });
  assert.equal(
    munitions.summary,
    '0 wrecks and seabed hazards of kind munitions or heritage in the requested box.',
  );
  assert.equal(munitions.data.total, 0);
});

const SEAFLOOR = 'gebco-undersea-features';
const seafloor = () =>
  fakeMarine({
    [SEAFLOOR]: {
      label: 'GEBCO undersea feature names',
      attribution: 'GEBCO Gazetteer of Undersea Feature Names (IHO-IOC)',
      features: [
        feature({
          id: 'gebco:6502',
          kind: 'ridge',
          name: 'Engineer Ridge',
          lat: 11.2693,
          lon: 144.462,
          props: {
            feature: 'Ridge',
            minDepth: 3317,
            maxDepth: 4100,
            relief: 783,
            size: '14.5 km x 3 km',
            discovered: 2014,
            named: 2015,
          },
        }),
        feature({
          id: 'gebco:563',
          kind: 'trench',
          name: 'Challenger Deep',
          lat: 11.37333,
          lon: 142.59167,
          url: 'https://www.ngdc.noaa.gov/gazetteer/feature/563',
          props: { feature: 'Deep', maxDepth: 10920, discovered: 1873 },
        }),
        feature({
          id: 'gebco:6417',
          kind: 'seamount',
          name: 'Falkor Seamount',
          lat: 11.85432,
          lon: 144.87358,
          props: { feature: 'Seamount', minDepth: 6495, maxDepth: 8279 },
        }),
        // No depths on record, and half a world away.
        feature({
          id: 'gebco:1',
          kind: 'trench',
          name: 'Devils Hole',
          lat: 56.6,
          lon: 0.6,
          props: { feature: 'Hole' },
        }),
      ],
    },
  });

test('undersea features come deepest first, or nearest first in an area', async () => {
  const catalog = catalogOver(seafloor());
  const world = await catalog.call('find_undersea_features', {});
  assert.equal(
    world.summary,
    '4 named undersea features; deepest on record Challenger Deep (10920 m).',
  );
  assert.deepEqual(
    world.data.rows.map((row) => row.name),
    ['Challenger Deep', 'Falkor Seamount', 'Engineer Ridge', 'Devils Hole'],
  );
  assert.equal(world.data.view.camera.altitude_m, 15_000_000);

  const mariana = await catalog.call('find_undersea_features', {
    area: { bbox: [140, 8, 150, 14] },
  });
  assert.equal(
    mariana.summary,
    '3 named undersea features in the requested box; ' +
      'deepest on record Challenger Deep (10920 m).',
  );
  assert.deepEqual(
    mariana.data.rows.map((row) => row.name),
    ['Engineer Ridge', 'Falkor Seamount', 'Challenger Deep'],
  );
  assert.deepEqual(mariana.data.rows[0], {
    id: 'gebco:6502',
    name: 'Engineer Ridge',
    kind: 'ridge',
    lat: 11.2693,
    lon: 144.462,
    distance_km: mariana.data.rows[0].distance_km,
    feature_type: 'Ridge',
    min_depth_m: 3317,
    max_depth_m: 4100,
    relief_m: 783,
    size: '14.5 km x 3 km',
    discovered_year: 2014,
    named_year: 2015,
    source: 'GEBCO undersea feature names',
  });
  assert.deepEqual(mariana.data.view.layers, ['sea-seafloor']);
  assert.deepEqual(mariana.data.sources, [
    {
      dataset: SEAFLOOR,
      name: 'GEBCO undersea feature names',
      attribution: 'GEBCO Gazetteer of Undersea Feature Names (IHO-IOC)',
      count: 3,
      fetched_at: '2026-06-01T12:00:00.000Z',
    },
  ]);
});

test('undersea features are found by name and kind, and one alone is framed', async () => {
  const catalog = catalogOver(seafloor());
  const named = await catalog.call('find_undersea_features', {
    name: 'challenger',
  });
  assert.equal(
    named.summary,
    '1 named undersea feature matching "challenger"; ' +
      'deepest on record Challenger Deep (10920 m).',
  );
  assert.equal(
    named.data.rows[0].url,
    'https://www.ngdc.noaa.gov/gazetteer/feature/563',
  );
  assert.deepEqual(
    [
      named.data.view.camera.lat,
      named.data.view.camera.lon,
      named.data.view.camera.altitude_m,
    ],
    // A view's camera is placed to four decimals.
    [11.3733, 142.5917, 1_000_000],
  );
  const trenches = await catalog.call('find_undersea_features', {
    kinds: ['trench'],
  });
  assert.deepEqual(
    trenches.data.rows.map((row) => row.name),
    ['Challenger Deep', 'Devils Hole'],
  );
  // Nothing on record to call deepest.
  const shallow = await catalog.call('find_undersea_features', {
    name: 'devils',
  });
  assert.equal(shallow.summary, '1 named undersea feature matching "devils".');
  const none = await catalog.call('find_undersea_features', {
    area: { bbox: [0, 55, 1, 57] },
    kinds: ['ridge'],
  });
  assert.equal(
    none.summary,
    '0 named undersea features of kind ridge in the requested box.',
  );
});

test('the gazetteer failing, or a kind it does not have, is an error', async () => {
  await assert.rejects(
    catalogOver(fakeMarine({ [SEAFLOOR]: httpError(502) })).call(
      'find_undersea_features',
      {},
    ),
    (error) => error.code === 'unavailable',
  );
  await assert.rejects(
    catalogOver(seafloor()).call('find_undersea_features', {
      kinds: ['volcano'],
    }),
    (error) => error.code === 'invalid_arguments',
  );
});
