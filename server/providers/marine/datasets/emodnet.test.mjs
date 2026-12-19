import assert from 'node:assert/strict';
import test from 'node:test';
import {
  emodnetHeritageWrecks,
  emodnetMarinas,
  emodnetMilitaryAreas,
  emodnetMunitions,
  emodnetPipelines,
  emodnetPlatforms,
  emodnetPowerCables,
  emodnetTelecomCables,
  emodnetWindFarms,
  ukhoWrecks,
} from './emodnet.js';

const WFS = 'https://ows.emodnet-humanactivities.eu/wfs';
const ATTRIBUTION = 'EMODnet Human Activities (CC BY 4.0)';

const row = (id, geometry, properties) => ({
  type: 'Feature',
  ...(id === undefined ? {} : { id }),
  geometry,
  geometry_name: 'the_geom',
  properties,
});
const at = (lon, lat) => ({ type: 'Point', coordinates: [lon, lat] });
const line = (...coordinates) => ({
  type: 'MultiLineString',
  coordinates: [coordinates],
});

/**
 * Load a dataset against canned WFS layers: `layers` maps a feature type to
 * its rows, or to an Error that request should fail with.
 */
async function load(dataset, layers, args = { key: 'world' }) {
  const calls = [];
  const answer = await dataset.load({
    args,
    signal: null,
    fetchUpstream: async (url, options) => {
      const parsed = new URL(url);
      const typeName = parsed.searchParams.get('typeName');
      calls.push({
        base: `${parsed.origin}${parsed.pathname}`,
        params: Object.fromEntries(parsed.searchParams),
        options,
      });
      const answer = layers[typeName.replace(/^emodnet:/, '')];
      if (answer instanceof Error) throw answer;
      return {
        type: 'FeatureCollection',
        totalFeatures: answer?.length ?? 0,
        features: answer ?? [],
      };
    },
  });
  return { ...answer, calls };
}

const kinds = (features) => features.map((feature) => feature.kind);

// ── Platforms ─────────────────────────────────────────────────────────────

const PLATFORM = {
  country: 'Norway',
  platformid: 'NO114',
  current_status: 'Operational',
  name: 'Oseberg A',
  category: 'Fixed steel',
  function: 'Above water production',
  operator: 'Example Energy AS',
  location_blocks: '30/9',
  primary_production: 'Crude Oil',
  production_start: null,
  valid_from: '19881201',
  valid_to: null,
  water_depth: 109,
  coast_dist: 130872.1,
  remarks: 'Riser',
};

test('an EMODnet platform is asked for as GeoJSON and normalized', async () => {
  const { features, calls } = await load(emodnetPlatforms, {
    platforms: [row('platforms.24', at(2.82722149, 60.49166613), PLATFORM)],
  });

  assert.deepEqual(features, [
    {
      id: 'emodnet-platforms:platforms.24',
      kind: 'platform',
      name: 'Oseberg A',
      lat: 60.49167,
      lon: 2.82722,
      props: {
        country: 'Norway',
        status: 'Operational',
        structure: 'Fixed steel',
        function: 'Above water production',
        operator: 'Example Energy AS',
        product: 'Crude Oil',
        waterDepth: 109,
        // No production start on record: the year its entry became valid.
        since: 1988,
        source: 'EMODnet',
      },
    },
  ]);
  assert.deepEqual(calls, [
    {
      base: WFS,
      params: {
        service: 'WFS',
        version: '1.0.0',
        request: 'GetFeature',
        typeName: 'emodnet:platforms',
        outputFormat: 'application/json',
        srsName: 'EPSG:4326',
        maxFeatures: '20000',
      },
      options: { signal: null, timeoutMs: 60_000 },
    },
  ]);
});

test('platform status decides whether it is standing, planned or gone', async () => {
  const statuses = [
    ['Operational', 'platform'],
    [null, 'platform'],
    ['Under construction', 'planned'],
    ['Planned', 'planned'],
    ['Proposed', 'planned'],
    ['Decommissioned', 'decommissioned'],
    ['Removed', 'decommissioned'],
    ['Partially removed', 'decommissioned'],
    ['Abandoned', 'decommissioned'],
  ];
  const { features } = await load(emodnetPlatforms, {
    platforms: statuses.map(([current_status], index) =>
      row(`platforms.${index}`, at(3, 56 + index * 0.1), {
        ...PLATFORM,
        current_status,
      }),
    ),
  });

  assert.deepEqual(
    kinds(features),
    statuses.map(([, kind]) => kind),
  );
});

test('placeholders and zeros in EMODnet attributes are left out', async () => {
  const { features } = await load(emodnetPlatforms, {
    platforms: [
      row('platforms.1', at(3, 56), {
        country: 'n/a',
        current_status: 'Unknown',
        name: 'N/A',
        category: 'null',
        function: 'n.a.',
        operator: 'na',
        primary_production: '   ',
        production_start: '2001-06-01',
        valid_from: '19990101',
        water_depth: 0,
      }),
      row('platforms.2', at(3, 56.5), {
        name: 'Unknown field tie-back',
        water_depth: -5,
        production_start: null,
        valid_from: null,
      }),
      // A feature with no attributes at all still has a place.
      { type: 'Feature', id: 'platforms.3', geometry: at(3, 57) },
    ],
  });

  assert.deepEqual(features, [
    {
      id: 'emodnet-platforms:platforms.1',
      kind: 'platform',
      name: null,
      lat: 56,
      lon: 3,
      props: { since: 2001, source: 'EMODnet' },
    },
    {
      id: 'emodnet-platforms:platforms.2',
      kind: 'platform',
      // Only a value that is nothing but a placeholder is dropped.
      name: 'Unknown field tie-back',
      lat: 56.5,
      lon: 3,
      props: { source: 'EMODnet' },
    },
    {
      id: 'emodnet-platforms:platforms.3',
      kind: 'platform',
      name: null,
      lat: 57,
      lon: 3,
      props: { source: 'EMODnet' },
    },
  ]);
});

test('EMODnet rows with no usable position are skipped', async () => {
  const { features } = await load(emodnetPlatforms, {
    platforms: [
      row('platforms.1', null, PLATFORM),
      row('platforms.2', at(null, null), PLATFORM),
      row('platforms.3', at(3, 95), PLATFORM),
      row('platforms.4', { type: 'Point', coordinates: [] }, PLATFORM),
      row(
        'platforms.5',
        { type: 'MultiPoint', coordinates: [[3, 56]] },
        PLATFORM,
      ),
      row('platforms.6', at(3, 56), PLATFORM),
    ],
  });

  assert.deepEqual(
    features.map((feature) => feature.id),
    ['emodnet-platforms:platforms.6'],
  );
});

test('an empty list is an answer; no list at all, or a failure, is not', async () => {
  const { features, partial, meta } = await load(emodnetPlatforms, {
    platforms: [],
  });
  assert.deepEqual(
    { features, partial, meta },
    {
      features: [],
      partial: false,
      meta: null,
    },
  );

  for (const answer of [{ type: 'FeatureCollection' }, {}, null])
    await assert.rejects(
      emodnetPlatforms.load({
        args: { key: 'world' },
        fetchUpstream: async () => answer,
      }),
      { message: 'EMODnet answered without a feature list' },
    );

  await assert.rejects(
    load(emodnetPlatforms, { platforms: new Error('HTTP 502') }),
    { message: 'HTTP 502' },
  );
});

// ── Pipelines ─────────────────────────────────────────────────────────────

const PIPELINE = {
  country_co: 'NO',
  country: 'Norway',
  id: '500004062',
  name: 'Statpipe',
  status: 'Active',
  medium: 'Gas',
  operator: 'Example Transport AS',
  size_in: '36',
  length_m: 120771.13,
  year: '1985',
  from_loc: 'Platform A',
  to_loc: 'Shore terminal',
  notes: 'Trunk line',
};

test('an EMODnet pipeline keeps its line, medium and size', async () => {
  const { features, calls } = await load(emodnetPipelines, {
    pipelines: [
      row(
        'pipelines.1072',
        line([2.0, 59.0], [2.5, 59.2000049], [3.123456789, 59.4]),
        PIPELINE,
      ),
    ],
  });

  assert.deepEqual(features, [
    {
      id: 'emodnet-pipelines:pipelines.1072',
      kind: 'gas',
      name: 'Statpipe',
      // A line is placed at its middle vertex.
      lat: 59.2,
      lon: 2.5,
      geometry: {
        type: 'lines',
        paths: [
          [
            [2, 59],
            [2.5, 59.2],
            [3.12346, 59.4],
          ],
        ],
      },
      props: {
        country: 'Norway',
        status: 'Active',
        medium: 'Gas',
        operator: 'Example Transport AS',
        diameterIn: 36,
        lengthKm: 120771.13 / 1000,
        from: 'Platform A',
        to: 'Shore terminal',
        since: 1985,
        source: 'EMODnet',
      },
    },
  ]);
  assert.equal(calls[0].params.typeName, 'emodnet:pipelines');
});

test('what a pipeline carries decides its kind', async () => {
  const media = [
    ['Gas', 'gas'],
    ['Condensate', 'gas'],
    ['Gas / condensate', 'gas'],
    ['Oil', 'oil'],
    ['Crude', 'oil'],
    ['Oil and gas', 'oil'],
    ['Chemical (methanol)', 'service'],
    ['Chemical (n/a)', 'service'],
    ['Water', 'service'],
    ['Glycol', 'service'],
    ['Other Fluid', 'pipeline'],
    [null, 'pipeline'],
    ['', 'pipeline'],
  ];
  const { features } = await load(emodnetPipelines, {
    pipelines: media.map(([medium], index) =>
      row(`pipelines.${index}`, line([2, 56 + index], [3, 56 + index]), {
        medium,
      }),
    ),
  });

  assert.deepEqual(
    kinds(features),
    media.map(([, kind]) => kind),
  );
  // A pipeline with nothing known about it is still drawn.
  assert.deepEqual(features.at(-1).props, { source: 'EMODnet' });
  assert.equal(features.at(-1).name, null);
});

test('a pipeline diameter no pipeline has is left out', async () => {
  const diameterOf = async (size_in) => {
    const { features } = await load(emodnetPipelines, {
      pipelines: [
        row('pipelines.1', line([2, 56], [2.5, 56.5]), {
          ...PIPELINE,
          size_in,
        }),
      ],
    });
    return features[0].props.diameterIn;
  };
  assert.equal(await diameterOf('0.5'), 0.5);
  assert.equal(await diameterOf(56), 56);
  for (const slip of [300, 185, 0.004330711, 0, null])
    assert.equal(await diameterOf(slip), undefined, String(slip));
});

test('a pipeline with no drawable line is skipped', async () => {
  const { features } = await load(emodnetPipelines, {
    pipelines: [
      row('pipelines.1', null, PIPELINE),
      row(
        'pipelines.2',
        { type: 'MultiLineString', coordinates: [] },
        PIPELINE,
      ),
      row('pipelines.3', line([2, 56]), PIPELINE),
      row('pipelines.4', line([2, 56], [2.5, 56.5]), {
        ...PIPELINE,
        size_in: '0',
        length_m: 0,
        year: null,
      }),
    ],
  });

  assert.deepEqual(
    features.map((feature) => feature.id),
    ['emodnet-pipelines:pipelines.4'],
  );
  assert.equal('diameterIn' in features[0].props, false);
  assert.equal('lengthKm' in features[0].props, false);
  assert.equal('since' in features[0].props, false);
});

// ── Wind farms ────────────────────────────────────────────────────────────

const FARM_AREA = {
  type: 'MultiPolygon',
  coordinates: [
    [
      [
        [7.79, 55.5],
        [7.9, 55.5],
        [7.9, 55.56],
        [7.79, 55.56],
        [7.79, 55.5],
      ],
    ],
  ],
};
const FARM = {
  country: 'Denmark',
  name: 'Horns Rev I',
  n_turbines: 80,
  power_mw: 160,
  status: 'Production',
  type_inst: 'Grounded',
  updateyear: '2026',
  year: '2002',
  dist_coast: 13863.4889005,
  notes: null,
};

test('wind farms merge the outline layer and the point layer', async () => {
  const { features, calls } = await load(emodnetWindFarms, {
    windfarmspoly: [row('windfarmspoly.45', FARM_AREA, FARM)],
    windfarms: [
      row('windfarms.1', at(2.84, 51.69), {
        country: 'Belgium',
        name: 'Bligh Bank demonstrator',
        n_turbines: 1,
        power_mw: 6,
        status: 'Planned',
        type_inst: null,
        year: null,
        dist_coast: 43900.7770495,
      }),
    ],
  });

  assert.deepEqual(
    calls.map((call) => call.params.typeName),
    ['emodnet:windfarmspoly', 'emodnet:windfarms'],
  );
  assert.equal(features.length, 2);
  const [outline, point] = features;
  assert.deepEqual(
    { ...outline, lat: undefined, lon: undefined },
    {
      id: 'emodnet-wind-farms:windfarmspoly.45',
      kind: 'operational',
      name: 'Horns Rev I',
      lat: undefined,
      lon: undefined,
      geometry: { type: 'areas', rings: FARM_AREA.coordinates[0] },
      props: {
        country: 'Denmark',
        status: 'Production',
        turbines: 80,
        capacityMw: 160,
        foundation: 'Grounded',
        since: 2002,
        coastKm: 13863.4889005 / 1000,
        source: 'EMODnet',
      },
    },
  );
  // An outline is labelled from inside its own extent.
  assert.ok(outline.lon > 7.79 && outline.lon < 7.9);
  assert.ok(outline.lat > 55.5 && outline.lat < 55.56);
  assert.deepEqual(point, {
    id: 'emodnet-wind-farms:windfarms.1',
    kind: 'planned',
    name: 'Bligh Bank demonstrator',
    lat: 51.69,
    lon: 2.84,
    props: {
      country: 'Belgium',
      status: 'Planned',
      turbines: 1,
      capacityMw: 6,
      coastKm: 43900.7770495 / 1000,
      source: 'EMODnet',
    },
  });
});

test('wind farm status is read into four kinds', async () => {
  const statuses = [
    ['Production', 'operational'],
    ['Operational', 'operational'],
    ['Construction', 'construction'],
    ['Under construction', 'construction'],
    ['Dismantled', 'decommissioned'],
    ['Decommissioned', 'decommissioned'],
    ['Approved', 'planned'],
    ['Planned', 'planned'],
    [null, 'planned'],
  ];
  const { features } = await load(emodnetWindFarms, {
    windfarms: statuses.map(([status], index) =>
      row(`windfarms.${index}`, at(3 + index * 0.1, 54), { ...FARM, status }),
    ),
  });

  assert.deepEqual(
    kinds(features),
    statuses.map(([, kind]) => kind),
  );
});

test('one wind farm layer failing still answers with the other', async () => {
  const { features, partial } = await load(emodnetWindFarms, {
    windfarmspoly: new Error('HTTP 504'),
    windfarms: [row('windfarms.1', at(2.84, 51.69), FARM)],
  });
  assert.deepEqual(
    features.map((feature) => feature.id),
    ['emodnet-wind-farms:windfarms.1'],
  );
  // And says that it is not all of them.
  assert.equal(partial, true);

  // Every layer failing is a failed refresh, reported with the first error.
  await assert.rejects(
    load(emodnetWindFarms, {
      windfarmspoly: new Error('HTTP 504'),
      windfarms: new Error('HTTP 500'),
    }),
    { message: 'HTTP 504' },
  );
});

test('rows the service sends without an id still get distinct ones', async () => {
  const { features } = await load(emodnetWindFarms, {
    windfarmspoly: [row('windfarmspoly.45', FARM_AREA, FARM)],
    windfarms: [
      row(undefined, at(2.84, 51.69), FARM),
      row(undefined, at(2.94, 51.79), FARM),
      row(undefined, at(3.04, 51.89), FARM),
    ],
  });

  const ids = features.map((feature) => feature.id);
  assert.equal(ids.length, 4);
  assert.equal(new Set(ids).size, 4);
  for (const id of ids.slice(1))
    assert.match(id, /^emodnet-wind-farms:windfarms\.\d+$/);
});

// ── Cables ────────────────────────────────────────────────────────────────

test('telecom cables are gathered from every provider layer', async () => {
  const { features, calls } = await load(emodnetTelecomCables, {
    sigcables: [
      row('sigcables.3', line([-4.5, 48.4], [-5.5, 48.6]), {
        sgc_id: 8,
        name: 'Channel crossing 1',
        status: '1',
        inst_year: '01/05/1995',
        dism_year: ' ',
      }),
    ],
    shomcables: [
      row('shomcables.9', line([-1.6, 49.7], [-2.1, 49.9]), {
        catcbl: 4,
        status: 4,
        inspireid: 'FR 0000165900 00001',
      }),
    ],
    bshcontiscables: [
      row('bshcontiscables.2', line([7.1, 54.2], [7.6, 54.4]), {
        name_: 'German Bight link',
        status: 'OutOfUse',
        featuretyp: 'Data Cables',
      }),
    ],
    cicacables: new Error('HTTP 500'),
    ukfibrecables: [
      row('ukfibrecables.5', line([1.66, 57.29], [1.88, 57.15]), {
        id: 510001559,
        pipe_name: 'CENTRAL NORTH SEA FIBRE-UMB',
        desc_: 'FIBRE UMBILICAL',
        fluid: 'FIBRE',
        status: 'PRECOMMISSION',
        operator: 'Example Operator',
        start_date: '2016-06-26T00:00:00.000Z',
        year: null,
      }),
      row('ukfibrecables.6', line([1.7, 57.3], [1.9, 57.2]), {
        desc_: 'SPUR TO PLATFORM',
      }),
    ],
  });

  assert.deepEqual(calls.map((call) => call.params.typeName).sort(), [
    'emodnet:bshcontiscables',
    'emodnet:cicacables',
    'emodnet:maltacables',
    'emodnet:shomcables',
    'emodnet:sigcables',
    'emodnet:ukfibrecables',
  ]);
  assert.deepEqual(
    features.map((feature) => [feature.id, feature.kind, feature.name]),
    [
      ['emodnet-telecom-cables:sigcables.3', 'telecom', 'Channel crossing 1'],
      ['emodnet-telecom-cables:shomcables.9', 'telecom', null],
      [
        'emodnet-telecom-cables:bshcontiscables.2',
        'telecom',
        'German Bight link',
      ],
      [
        'emodnet-telecom-cables:ukfibrecables.5',
        'telecom',
        'CENTRAL NORTH SEA FIBRE-UMB',
      ],
      ['emodnet-telecom-cables:ukfibrecables.6', 'telecom', 'SPUR TO PLATFORM'],
    ],
  );
  assert.deepEqual(features[0].props, {
    status: 'In use',
    since: 1995,
    source: 'EMODnet',
  });
  assert.deepEqual(features[3].props, {
    status: 'Precommission',
    operator: 'Example Operator',
    // No year column: the year the cable's record starts.
    since: 2016,
    source: 'EMODnet',
  });
  assert.equal(features[0].geometry.type, 'lines');
});

test('every national way of saying what state a cable is in is read', async () => {
  const at = (id, properties) => row(id, line([1, 50], [2, 51]), properties);
  const { features } = await load(emodnetTelecomCables, {
    sigcables: [
      at('sigcables.1', { name: 'TAT 14', status: '1' }),
      at('sigcables.2', { name: 'TAT 8', status: '2' }),
      at('sigcables.3', { name: 'Unlisted', status: '7' }),
    ],
    shomcables: [
      at('shomcables.1', { status: 4 }),
      at('shomcables.2', { status: null }),
    ],
    bshcontiscables: [
      at('bshcontiscables.1', { name_: 'SeaMeWe 3', status: 'inUse' }),
      at('bshcontiscables.2', { name_: 'TAT 10B', status: 'OutOfUse' }),
      at('bshcontiscables.3', { name_: 'Unmarked', status: 'Unknown' }),
    ],
    cicacables: [
      at('cicacables.1', { name: 'CABLES DE TELEFONO ABANDONADOS' }),
      at('cicacables.2', { name: 'CABLES DE TELEFONO OPERATIVOS' }),
    ],
    ukfibrecables: [
      at('ukfibrecables.1', { pipe_name: 'SPUR', status: 'ABANDONED' }),
    ],
  });

  assert.deepEqual(
    features.map((feature) => [feature.name, feature.props.status ?? null]),
    [
      ['TAT 14', 'In use'],
      ['TAT 8', 'Out of use'],
      ['Unlisted', null],
      [null, 'Not in use'],
      [null, null],
      ['SeaMeWe 3', 'In use'],
      ['TAT 10B', 'Out of use'],
      ['Unmarked', null],
      // A state is not a name.
      [null, 'Abandoned'],
      [null, 'In use'],
      ['SPUR', 'Abandoned'],
    ],
  );
});

test("power cables read each provider's own column names", async () => {
  const { features, calls } = await load(emodnetPowerCables, {
    pcablesbshcontis: [
      row('pcablesbshcontis.7', line([6.5, 54.0], [7.5, 54.3]), {
        featuretyp: 'High_Voltage_Cables',
        name_: 'DeepWater1_AC102',
        status: 'UnderConstruction',
      }),
    ],
    pcablesshom: [
      row('pcablesshom.4', line([-2.0, 48.7], [-2.2, 48.9]), {
        catcbl: 1,
        status: null,
        inspireid: 'FR 0000084688 00001',
      }),
    ],
    pcablesnve: [
      row('pcablesnve.88', line([5.2, 59.3], [5.4, 59.4]), {
        objekttype: 'EL_Sjøkabel',
        nettnivaa: 'Reginalnett',
        navn: 'Fjordkabel 88',
        eier: 'Example Nett AS',
        spenning_k: 132,
        driftsatta: 1998,
      }),
      row('pcablesnve.89', line([5.3, 59.3], [5.5, 59.4]), {
        objekttype: 'EL_Sjøkabel',
        spenning_k: 0,
        driftsatta: 0,
      }),
    ],
  });

  assert.deepEqual(
    calls.map((call) => call.params.typeName),
    ['emodnet:pcablesbshcontis', 'emodnet:pcablesshom', 'emodnet:pcablesnve'],
  );
  assert.deepEqual(
    features.map((feature) => ({
      id: feature.id,
      kind: feature.kind,
      name: feature.name,
      props: feature.props,
    })),
    [
      {
        id: 'emodnet-power-cables:pcablesbshcontis.7',
        kind: 'power',
        name: 'DeepWater1 AC102',
        props: { status: 'Under construction', source: 'EMODnet' },
      },
      {
        id: 'emodnet-power-cables:pcablesshom.4',
        kind: 'power',
        name: null,
        props: { source: 'EMODnet' },
      },
      {
        id: 'emodnet-power-cables:pcablesnve.88',
        kind: 'power',
        name: 'Fjordkabel 88',
        props: {
          operator: 'Example Nett AS',
          voltageKv: 132,
          since: 1998,
          source: 'EMODnet',
        },
      },
      {
        id: 'emodnet-power-cables:pcablesnve.89',
        kind: 'power',
        name: null,
        props: { source: 'EMODnet' },
      },
    ],
  );
});

// ── Wrecks, munitions, marinas, military areas ────────────────────────────

test('a heritage wreck carries its story and the depth that is known', async () => {
  const story =
    'Sank in a November storm that accounted for many shipping losses. '.repeat(
      8,
    );
  const { features } = await load(emodnetHeritageWrecks, {
    heritageshipwrecks: [
      row('heritageshipwrecks.14', at(1.50029569, 51.25800901), {
        source_id: '1000058',
        country: 'United Kingdom',
        name: 'NORTH SEA TRADER',
        least_depth: 0,
        max_depth: 0,
        depth_info: '15',
        object_length: 57,
        sink_context: story,
        sink_yr: '1703',
        statutory: 'Protected wreck',
        ship_char: 'A 70-gun third rate ship of the line',
        obj_type: 'Remains of a ship of the line',
        source_inf: 'National heritage record',
        reference: 'n/a',
      }),
      row('heritageshipwrecks.15', at(1.6, 51.3), {
        name: 'n/a',
        max_depth: 22,
        depth_info: '15-20',
        object_length: 0,
        sink_yr: 'n/a',
      }),
      // A depth given only as a range is not a number to show, and the
      // register writes an ampersand as markup does.
      row('heritageshipwrecks.16', at(1.7, 51.4), {
        max_depth: 0,
        depth_info: '15-20',
        ship_char: 'Steam cargo ship of the Worms &amp; Cie company',
      }),
    ],
  });

  assert.equal(features.length, 3);
  const [first, second, third] = features;
  assert.deepEqual(
    { ...first, props: { ...first.props, story: undefined } },
    {
      id: 'emodnet-heritage-wrecks:heritageshipwrecks.14',
      kind: 'heritage',
      name: 'NORTH SEA TRADER',
      lat: 51.25801,
      lon: 1.5003,
      props: {
        country: 'United Kingdom',
        what: 'Remains of a ship of the line',
        vessel: 'A 70-gun third rate ship of the line',
        sunk: '1703',
        story: undefined,
        protection: 'Protected wreck',
        depth: 15,
        lengthM: 57,
        source: 'National heritage record',
      },
    },
  );
  assert.equal(first.props.story.length, 320);
  assert.ok(first.props.story.endsWith('…'));
  assert.equal(second.name, null);
  assert.deepEqual(second.props, { depth: 22 });
  assert.deepEqual(third.props, {
    vessel: 'Steam cargo ship of the Worms & Cie company',
  });
});

test('dumped munitions are named by type when the type is known', async () => {
  const { features } = await load(emodnetMunitions, {
    munitions: [
      row('munitions.1', at(2.6602, 51.4073), {
        munition_type: 'Unknown',
        description: 'Undetermined munition condition. Neutralised.',
        infoprov: 'https://odims.ospar.org/',
        thedate: '2022',
        dist_coast: 26080.8378313,
      }),
      row('munitions.2', at(2.7, 51.5), {
        munition_type: 'Conventional',
        description: null,
        thedate: null,
        dist_coast: 0,
      }),
    ],
  });

  assert.deepEqual(features, [
    {
      id: 'emodnet-munitions:munitions.1',
      kind: 'munitions',
      name: 'Dumped munitions',
      lat: 51.4073,
      lon: 2.6602,
      props: {
        note: 'Undetermined munition condition. Neutralised.',
        reported: '2022',
        coastKm: 26080.8378313 / 1000,
        source: 'EMODnet / OSPAR',
      },
    },
    {
      id: 'emodnet-munitions:munitions.2',
      kind: 'munitions',
      name: 'Conventional',
      lat: 51.5,
      lon: 2.7,
      props: { what: 'Conventional', source: 'EMODnet / OSPAR' },
    },
  ]);
});

test('marinas carry their berths', async () => {
  const { features, calls } = await load(emodnetMarinas, {
    emodnetmarinas: [
      row('emodnetmarinas.12', at(4.12, 51.98), {
        name: 'Maasmond Marina',
        country: 'Netherlands',
        berths_n: '250',
        source: 'National marina register',
      }),
      row('emodnetmarinas.13', at(4.2, 52.0), { name: null, berths_n: 0 }),
    ],
  });

  assert.equal(calls[0].params.typeName, 'emodnet:emodnetmarinas');
  assert.deepEqual(features, [
    {
      id: 'emodnet-marinas:emodnetmarinas.12',
      kind: 'marina',
      name: 'Maasmond Marina',
      lat: 51.98,
      lon: 4.12,
      props: {
        country: 'Netherlands',
        berths: 250,
        source: 'National marina register',
      },
    },
    {
      id: 'emodnet-marinas:emodnetmarinas.13',
      kind: 'marina',
      name: null,
      lat: 52,
      lon: 4.2,
      props: {},
    },
  ]);
});

test('military areas keep their outline, uses, countries and source page', async () => {
  const area = (west, south) => ({
    type: 'MultiPolygon',
    coordinates: [
      [
        [
          [west, south],
          [west + 0.5, south],
          [west + 0.5, south + 0.4],
          [west, south + 0.4],
          [west, south],
        ],
      ],
    ],
  });
  const { features, calls } = await load(emodnetMilitaryAreas, {
    militaryareaspoly: [
      row('militaryareaspoly.1', area(3, 53), {
        country: 'Netherlands',
        type_1: 'Firing Area',
        status: 'Active',
        resource: 'https://maps.example.org/military',
        areakm: 460.9,
      }),
      row('militaryareaspoly.2', area(4, 54), {
        country: 'Germany',
        country_2: 'Denmark',
        country_3: 'Sweden',
        type_1: 'Underwater Exercise',
        type_2: 'Surface Exercise',
        type_3: 'Mine Hunting Exercise',
        status: 'Unknown',
      }),
    ],
  });

  assert.equal(calls[0].params.typeName, 'emodnet:militaryareaspoly');
  assert.deepEqual(
    features.map((feature) => [feature.kind, feature.name, feature.props]),
    [
      [
        'military',
        null,
        {
          country: 'Netherlands',
          use: 'Firing Area',
          status: 'Active',
          source: 'EMODnet',
        },
      ],
      [
        'military',
        null,
        {
          country: 'Germany, Denmark, Sweden',
          use: 'Underwater Exercise, Surface Exercise, Mine Hunting Exercise',
          source: 'EMODnet',
        },
      ],
    ],
  );
  assert.equal(features[0].url, 'https://maps.example.org/military');
  assert.deepEqual(features[0].geometry, {
    type: 'areas',
    rings: area(3, 53).coordinates[0],
  });
});

// ── UKHO wrecks: asked for by view ────────────────────────────────────────

const params = (values) => new URLSearchParams(values);

test('the wreck record must be asked for with a box of at most thirty degrees', () => {
  assert.deepEqual(ukhoWrecks.query(params({ bbox: '0,50,10,60' })), {
    key: '0,50,10,60',
    bbox: [0, 50, 10, 60],
  });
  assert.deepEqual(ukhoWrecks.query(params({ bbox: ' -5.5, 48 ,24.5,78 ' })), {
    key: '-5.5,48,24.5,78',
    bbox: [-5.5, 48, 24.5, 78],
  });

  for (const bbox of [undefined, '', 'north-sea', '0,50,10', '10,50,0,60'])
    assert.throws(
      () => ukhoWrecks.query(params(bbox === undefined ? {} : { bbox })),
      { code: 'bbox_required', queryError: true, status: 400 },
      String(bbox),
    );
  for (const bbox of ['0,50,30.5,60', '0,40,10,70.5', '-180,-90,180,90'])
    assert.throws(
      () => ukhoWrecks.query(params({ bbox })),
      { code: 'bbox_too_large', queryError: true, status: 400 },
      bbox,
    );
});

const WRECK = {
  wreck_id: '10633',
  wreck_cate: 'Dangerous wreck',
  status: 'n/a',
  position: '52 58.768 N,1 16.376 E',
  depth: '13.322',
  depth_meth: 'found by multi-beam',
  water_dept: '16',
  water_leve: 'always under water/submerged',
  name: 'NORTHERN LIGHT',
  type: 'steam ship',
  flag: 'GB',
  length: '88.7',
  tonnage: '2025',
  cargo: 'ballast',
  date_sunk: '19150123',
};

test('wrecks are asked for inside the view and normalized', async () => {
  const { features, calls } = await load(
    ukhoWrecks,
    {
      wwshipwrecks: [
        row('wwshipwrecks.53615', at(1.2729333, 52.9794667), WRECK),
      ],
    },
    ukhoWrecks.query(params({ bbox: '0,50,10,60' })),
  );

  assert.deepEqual(calls, [
    {
      base: WFS,
      params: {
        service: 'WFS',
        version: '1.0.0',
        request: 'GetFeature',
        typeName: 'emodnet:wwshipwrecks',
        outputFormat: 'application/json',
        srsName: 'EPSG:4326',
        maxFeatures: '6000',
        bbox: '0,50,10,60',
      },
      options: { signal: null, timeoutMs: 60_000 },
    },
  ]);
  assert.deepEqual(features, [
    {
      id: 'ukho-wrecks:wwshipwrecks.53615',
      kind: 'dangerous',
      name: 'NORTHERN LIGHT',
      lat: 52.97947,
      lon: 1.27293,
      props: {
        category: 'Dangerous wreck',
        vessel: 'steam ship',
        flag: 'GB',
        sunk: 1915,
        depth: 13.322,
        waterDepth: 16,
        lengthM: 88.7,
        tonnage: 2025,
        cargo: 'ballast',
        state: 'always under water/submerged',
        source: 'UKHO via EMODnet (OGL v3)',
      },
    },
  ]);
});

test('a view with more wrecks than one answer holds says so', async () => {
  const wrecks = (count) =>
    load(
      ukhoWrecks,
      {
        wwshipwrecks: Array.from({ length: count }, (_, index) =>
          row(`wwshipwrecks.${index}`, at(1, 53), WRECK),
        ),
      },
      { key: '0,50,10,60', bbox: [0, 50, 10, 60] },
    );

  assert.equal((await wrecks(5999)).meta, null);
  const full = await wrecks(6000);
  assert.deepEqual(full.meta, { truncated: true });
  assert.equal(full.features.length, 6000);
});

test('only a wreck charted as dangerous is drawn as one', async () => {
  const categories = [
    ['Dangerous wreck', 'dangerous'],
    ['DANGEROUS WRECK', 'dangerous'],
    ['Non-dangerous wreck', 'wreck'],
    ['Distributed remains of wreck', 'wreck'],
    ['Wreck showing any portion of hull or superstructure', 'wreck'],
    ['Wreck showing mast/masts', 'wreck'],
    [null, 'wreck'],
  ];
  const { features } = await load(
    ukhoWrecks,
    {
      wwshipwrecks: categories.map(([wreck_cate], index) =>
        row(`wwshipwrecks.${index}`, at(1 + index * 0.1, 53), {
          wreck_cate,
          name: 'n/a',
          depth: 'n/a',
        }),
      ),
    },
    { key: '0,50,10,60', bbox: [0, 50, 10, 60] },
  );

  assert.deepEqual(
    kinds(features),
    categories.map(([, kind]) => kind),
  );
  assert.equal(features[0].name, null);
  assert.equal('depth' in features[0].props, false);
});

test('a failed wreck request is passed on, not answered empty', async () => {
  await assert.rejects(
    load(
      ukhoWrecks,
      { wwshipwrecks: new Error('HTTP 503') },
      { key: '0,50,10,60', bbox: [0, 50, 10, 60] },
    ),
    { message: 'HTTP 503' },
  );
});

// ── Dataset descriptors ───────────────────────────────────────────────────

test('whole-record EMODnet datasets are kept on disk; the by-view one is not', () => {
  const whole = [
    emodnetPlatforms,
    emodnetPipelines,
    emodnetWindFarms,
    emodnetTelecomCables,
    emodnetPowerCables,
    emodnetHeritageWrecks,
    emodnetMunitions,
    emodnetMarinas,
    emodnetMilitaryAreas,
  ];
  for (const dataset of whole) {
    assert.equal(dataset.persist, true, dataset.id);
    assert.equal(dataset.query, undefined, dataset.id);
    assert.equal(dataset.attribution, ATTRIBUTION, dataset.id);
    assert.ok(dataset.staleMaxMs > dataset.refreshMs, dataset.id);
  }
  assert.deepEqual(
    whole.map((dataset) => dataset.id),
    [
      'emodnet-platforms',
      'emodnet-pipelines',
      'emodnet-wind-farms',
      'emodnet-telecom-cables',
      'emodnet-power-cables',
      'emodnet-heritage-wrecks',
      'emodnet-munitions',
      'emodnet-marinas',
      'emodnet-military-areas',
    ],
  );

  assert.equal(ukhoWrecks.id, 'ukho-wrecks');
  assert.equal(ukhoWrecks.persist, undefined);
  assert.equal(ukhoWrecks.maxEntries, 24);
  assert.equal(typeof ukhoWrecks.query, 'function');
  assert.equal(ukhoWrecks.attribution, ATTRIBUTION);
});
