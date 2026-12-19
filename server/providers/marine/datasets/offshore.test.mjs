import assert from 'node:assert/strict';
import test from 'node:test';
import zlib from 'node:zlib';
import {
  boemPipelines,
  boemPlatforms,
  moduFeatures,
  ngaModu,
  nstaPipelines,
  nstaSurface,
  sodirFacilities,
  sodirPipelines,
  usWindLeases,
  usWindTurbines,
} from './offshore.js';

const BOEM =
  'https://gis.boem.gov/arcgis/rest/services/BOEM_BSEE/MMC_Layers/MapServer';
const NSTA =
  'https://services-eu1.arcgis.com/OZMfUznmLTnWccBc/arcgis/rest/services';
const SODIR =
  'https://factmaps.sodir.no/api/rest/services/Factmaps/FactMapsWGS84/FeatureServer';
const TURBINES =
  'https://coast.noaa.gov/arcgis/rest/services/Hosted/OffshoreWindTurbines/FeatureServer/0';
const WIND_LEASES =
  'https://services7.arcgis.com/G5Ma95RzqJRPKsWL/arcgis/rest/services/Wind_Lease_Boundaries__BOEM_/FeatureServer/8';

const collection = (features, more = false) => ({
  type: 'FeatureCollection',
  ...(more ? { properties: { exceededTransferLimit: true } } : {}),
  features,
});
const pointRow = (properties, lon, lat) => ({
  type: 'Feature',
  id: properties.OBJECTID ?? properties.objectid,
  geometry: lon === null ? null : { type: 'Point', coordinates: [lon, lat] },
  properties,
});
const lineRow = (properties, coordinates) => ({
  type: 'Feature',
  id: properties.OBJECTID,
  geometry: coordinates ? { type: 'LineString', coordinates } : null,
  properties,
});

/** Record every request and answer it from `answer(call)`. */
function upstream(answer) {
  const calls = [];
  return {
    calls,
    fetchUpstream: async (url, options) => {
      const parsed = new URL(url);
      const call = {
        path: `${parsed.origin}${parsed.pathname}`,
        params: Object.fromEntries(parsed.searchParams),
        options,
      };
      calls.push(call);
      const value = await answer(call);
      if (value instanceof Error) throw value;
      return value;
    },
  };
}

const params = (values) => new URLSearchParams(values);
const ids = (features) => features.map((feature) => feature.id);
const kinds = (features) => features.map((feature) => feature.kind);

// ── BOEM platforms ────────────────────────────────────────────────────────

test('a BOEM platform is in place until it has a removal date', async () => {
  const { calls, fetchUpstream } = upstream(() =>
    collection([
      pointRow(
        {
          OBJECTID: 17816570,
          COMPLEX_ID_NUM: 20084,
          INSTALL_DATE: Date.UTC(2000, 5, 1),
          REMOVAL_DATE: null,
        },
        -90.02399238137,
        29.111211285295916,
      ),
      pointRow(
        {
          OBJECTID: 17816571,
          COMPLEX_ID_NUM: 23051,
          INSTALL_DATE: Date.UTC(1988, 2, 15),
          REMOVAL_DATE: Date.UTC(2010, 0, 1),
        },
        -91.5,
        28.25,
      ),
      // No complex number: the row's own id, and no name to show.
      pointRow(
        { OBJECTID: 17816572, COMPLEX_ID_NUM: null, INSTALL_DATE: null },
        -92,
        28,
      ),
    ]),
  );

  const features = await boemPlatforms.load({ fetchUpstream, signal: null });

  assert.deepEqual(features, [
    {
      id: 'boem-platform:20084',
      kind: 'platform',
      name: 'Complex 20084',
      lat: 29.11121,
      lon: -90.02399,
      props: {
        country: 'United States',
        status: 'In place',
        since: 2000,
        source: 'BOEM / BSEE',
      },
    },
    {
      id: 'boem-platform:23051',
      kind: 'decommissioned',
      name: 'Complex 23051',
      lat: 28.25,
      lon: -91.5,
      props: {
        country: 'United States',
        status: 'Removed',
        since: 1988,
        removed: 2010,
        source: 'BOEM / BSEE',
      },
    },
    {
      id: 'boem-platform:17816572',
      kind: 'platform',
      name: null,
      lat: 28,
      lon: -92,
      props: {
        country: 'United States',
        status: 'In place',
        source: 'BOEM / BSEE',
      },
    },
  ]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, `${BOEM}/0/query`);
  assert.deepEqual(calls[0].params, {
    where: '1=1',
    outFields: '*',
    outSR: '4326',
    f: 'geojson',
    resultOffset: '0',
    resultRecordCount: '5000',
    geometryPrecision: '5',
    orderByFields: 'OBJECTID',
  });
});

test('BOEM platforms without a position are skipped and failures passed on', async () => {
  const { fetchUpstream } = upstream(() =>
    collection([
      pointRow({ OBJECTID: 1, COMPLEX_ID_NUM: 10 }, null),
      pointRow({ OBJECTID: 2, COMPLEX_ID_NUM: 11 }, -200, 95),
      pointRow({ OBJECTID: 3, COMPLEX_ID_NUM: 12 }, 'west', 'north'),
      pointRow({ OBJECTID: 4, COMPLEX_ID_NUM: 13 }, -90.5, 28.5),
    ]),
  );
  assert.deepEqual(ids(await boemPlatforms.load({ fetchUpstream })), [
    'boem-platform:13',
  ]);

  await assert.rejects(
    boemPlatforms.load(upstream(() => new Error('HTTP 503'))),
    { message: 'HTTP 503' },
  );
  await assert.rejects(
    boemPlatforms.load(
      upstream(() => ({
        error: { code: 500, message: 'Error performing query' },
      })),
    ),
    { message: 'ArcGIS 500 Error performing query' },
  );
});

test('a platform installed before 1970 keeps its year', async () => {
  const { fetchUpstream } = upstream(() =>
    collection([
      pointRow(
        {
          OBJECTID: 17816570,
          COMPLEX_ID_NUM: 20084,
          // 1962-01-01, as the service sends it.
          INSTALL_DATE: -252_460_800_000,
          REMOVAL_DATE: null,
        },
        -90.024,
        29.111,
      ),
    ]),
  );

  const [feature] = await boemPlatforms.load({ fetchUpstream });

  assert.equal(feature.props.since, 1962);
});

test('structures that share a complex number stay separate features', async () => {
  const { fetchUpstream } = upstream(() =>
    collection([
      pointRow({ OBJECTID: 101, COMPLEX_ID_NUM: 20084 }, -90.024, 29.111),
      pointRow({ OBJECTID: 102, COMPLEX_ID_NUM: 20084 }, -90.027, 29.113),
      pointRow({ OBJECTID: 103, COMPLEX_ID_NUM: 20084 }, -90.031, 29.109),
    ]),
  );

  const features = await boemPlatforms.load({ fetchUpstream });

  assert.equal(features.length, 3);
  assert.equal(new Set(ids(features)).size, 3);
});

// ── BOEM pipelines ────────────────────────────────────────────────────────

test('a dense line dataset must be asked for with a box of at most thirty degrees', () => {
  for (const dataset of [boemPipelines, nstaPipelines]) {
    assert.deepEqual(dataset.query(params({ bbox: '-95,25,-85,30' })), {
      key: '-95,25,-85,30',
      bbox: [-95, 25, -85, 30],
    });
    assert.doesNotThrow(() => dataset.query(params({ bbox: '-30,30,0,60' })));

    for (const bbox of [undefined, '', 'gulf', '-95,25,-85', '-85,25,-95,30'])
      assert.throws(
        () => dataset.query(params(bbox === undefined ? {} : { bbox })),
        { code: 'bbox_required', queryError: true, status: 400 },
        `${dataset.id} ${bbox}`,
      );
    for (const bbox of ['-95,25,-64.9,30', '-95,0,-85,30.1'])
      assert.throws(
        () => dataset.query(params({ bbox })),
        { code: 'bbox_too_large', queryError: true, status: 400 },
        `${dataset.id} ${bbox}`,
      );
  }
});

test('BOEM pipelines are asked for inside the view, already generalized', async () => {
  const caller = new AbortController();
  const { calls, fetchUpstream } = upstream(() =>
    collection([
      lineRow({ OBJECTID: 37016369, SEGMENT_NUM: 3445, 'SHAPE.LEN': 0.458 }, [
        [-90.887, 28.9704],
        [-90.85, 28.95],
        [-90.8, 28.9],
      ]),
      lineRow({ OBJECTID: 37016370, SEGMENT_NUM: null }, [
        [-91, 28],
        [-91.2, 28.1],
      ]),
      lineRow({ OBJECTID: 37016371, SEGMENT_NUM: 9 }, null),
      lineRow({ OBJECTID: 37016372, SEGMENT_NUM: 10 }, [[-91, 28]]),
    ]),
  );

  const { features, meta } = await boemPipelines.load({
    args: boemPipelines.query(params({ bbox: '-95,25,-85,30' })),
    fetchUpstream,
    signal: caller.signal,
  });

  assert.equal(meta, null);
  assert.deepEqual(features, [
    {
      id: 'boem-pipeline:3445',
      kind: 'pipeline',
      name: 'Segment 3445',
      lat: 28.95,
      lon: -90.85,
      geometry: {
        type: 'lines',
        paths: [
          [
            [-90.887, 28.9704],
            [-90.85, 28.95],
            [-90.8, 28.9],
          ],
        ],
      },
      props: { country: 'United States', source: 'BOEM / BSEE' },
    },
    {
      id: 'boem-pipeline:37016370',
      kind: 'pipeline',
      name: null,
      lat: 28.1,
      lon: -91.2,
      geometry: {
        type: 'lines',
        paths: [
          [
            [-91, 28],
            [-91.2, 28.1],
          ],
        ],
      },
      props: { country: 'United States', source: 'BOEM / BSEE' },
    },
  ]);
  assert.equal(calls[0].path, `${BOEM}/2/query`);
  assert.deepEqual(calls[0].params, {
    where: '1=1',
    outFields: '*',
    outSR: '4326',
    f: 'geojson',
    resultOffset: '0',
    resultRecordCount: '5000',
    geometryPrecision: '4',
    orderByFields: 'OBJECTID',
    maxAllowableOffset: '0.001',
    geometry: '-95,25,-85,30',
    geometryType: 'esriGeometryEnvelope',
    inSR: '4326',
    spatialRel: 'esriSpatialRelIntersects',
  });
  assert.deepEqual(calls[0].options, {
    signal: caller.signal,
    timeoutMs: 60_000,
  });
});

/** Pipelines numbered from 1, the shortest, each a little longer than the last. */
const growingLines = (count, number) =>
  Array.from({ length: count }, (_, index) =>
    lineRow({ OBJECTID: index + 1, [number]: index + 1 }, [
      [-94, 26 + index * 0.001],
      [-94 + 0.01 * (index + 1), 26 + index * 0.001],
    ]),
  );

test('a view holds at most 2,500 seabed lines: the longest ones', async () => {
  for (const [dataset, number, prefix] of [
    [boemPipelines, 'SEGMENT_NUM', 'boem-pipeline'],
    [nstaPipelines, 'NSTAPIPNO', 'nsta-pipeline'],
  ]) {
    const load = (rows, more) =>
      dataset.load({
        args: { key: '-95,25,-65,30', bbox: [-95, 25, -65, 30] },
        ...upstream(({ path, params: asked }) =>
          path.endsWith('/query')
            ? collection(asked.resultOffset === '0' ? rows : [], more)
            : { layers: [{ id: 3 }] },
        ),
      });

    const cut = await load(growingLines(2501, number));
    assert.equal(cut.features.length, 2500);
    assert.equal(cut.features[0].id, `${prefix}:2501`);
    assert.equal(cut.features.at(-1).id, `${prefix}:2`);
    assert.equal(ids(cut.features).includes(`${prefix}:1`), false);
    // The view holds more lines than these, and the answer says so.
    assert.deepEqual(cut.meta, { truncated: true }, dataset.id);

    const whole = await load(growingLines(2500, number));
    assert.equal(whole.features.length, 2500);
    assert.equal(whole.meta, null, dataset.id);
  }
});

test('a view with more lines than the service was asked for says so', async () => {
  // Rows without a shape draw nothing, so the cut is the service's alone.
  for (const [dataset, pageSize] of [
    [boemPipelines, 5000],
    [nstaPipelines, 2000],
  ]) {
    const { calls, fetchUpstream } = upstream((call) =>
      call.path.endsWith('/query')
        ? collection(
            Array.from({ length: pageSize }, (_, index) =>
              lineRow({ OBJECTID: index }, null),
            ),
            true,
          )
        : { layers: [{ id: 3 }] },
    );
    const answer = await dataset.load({
      args: { key: '0,56,2,58', bbox: [0, 56, 2, 58] },
      fetchUpstream,
    });
    assert.deepEqual(answer, { features: [], meta: { truncated: true } });
    assert.ok(calls.length > 1, dataset.id);
  }
});

// ── UK NSTA ───────────────────────────────────────────────────────────────

const SURFACE_SERVICE =
  'UKCS%20offshore%20infrastructure%20surface%20points%20WGS84';
const PIPELINE_SERVICE = 'UKCS_offshore_infrastructure_pipeline_linear_(WGS84)';

const SURFACE_POINT = {
  OBJECTID: 3,
  FEATURE_ID: 'fc8d46d4-f315-4784-ae95-31a56676030a',
  NAME: 'Ninian Central',
  INF_TYPE: 'PLATFORM',
  REP_GROUP: 'EXAMPLE OPERATING',
  DESCRIPTIO: 'Ninian Central Platform',
  PIPE_SYS: 'NINIAN',
  CRS_NAME: 'ED50',
  STATUS: 'ACTIVE',
  UPD_DATE: 1_771_372_800_000,
};

test('NSTA surface points are read from the layer the service currently names', async () => {
  const { calls, fetchUpstream } = upstream((call) =>
    call.path.endsWith('/query')
      ? collection([pointRow(SURFACE_POINT, 1.70689143799998, 60.855859245)])
      : {
          currentVersion: 11.2,
          layers: [{ id: 7, name: 'Surface points (WGS84) 2026-11' }],
        },
  );

  const features = await nstaSurface.load({ fetchUpstream, signal: null });

  assert.deepEqual(features, [
    {
      id: 'nsta-surface:fc8d46d4-f315-4784-ae95-31a56676030a',
      kind: 'platform',
      name: 'Ninian Central',
      lat: 60.85586,
      lon: 1.70689,
      props: {
        country: 'United Kingdom',
        status: 'ACTIVE',
        structure: 'PLATFORM',
        operator: 'EXAMPLE OPERATING',
        function: 'Ninian Central Platform',
        system: 'NINIAN',
        source: 'UK NSTA',
      },
    },
  ]);
  assert.deepEqual(
    calls.map((call) => call.path),
    [
      `${NSTA}/${SURFACE_SERVICE}/FeatureServer`,
      `${NSTA}/${SURFACE_SERVICE}/FeatureServer/7/query`,
    ],
  );
  assert.deepEqual(calls[0].params, { f: 'json' });
  assert.deepEqual(calls[1].params, {
    where: '1=1',
    outFields: '*',
    outSR: '4326',
    f: 'geojson',
    resultOffset: '0',
    resultRecordCount: '2000',
    geometryPrecision: '5',
    orderByFields: 'OBJECTID',
  });
});

test('NSTA structure type and status decide the kind', async () => {
  const cases = [
    ['PLATFORM', 'ACTIVE', 'platform'],
    ['PLATFORM', 'NOT IN USE', 'platform'],
    ['FPSO', 'ACTIVE', 'floating'],
    ['FSO', 'ACTIVE', 'floating'],
    ['FLOATING PRODUCTION UNIT', 'ACTIVE', 'floating'],
    ['BUOY', 'ACTIVE', 'platform'],
    ['FLARE STACK', null, 'platform'],
    // Gone is gone, whatever it was.
    ['FPSO', 'REMOVED', 'decommissioned'],
    ['PLATFORM', 'ABANDONED', 'decommissioned'],
    ['PLATFORM', 'DECOMMISSIONED', 'decommissioned'],
    [null, null, 'platform'],
  ];
  const { fetchUpstream } = upstream((call) =>
    call.path.endsWith('/query')
      ? collection(
          cases.map(([INF_TYPE, STATUS], index) =>
            pointRow(
              {
                OBJECTID: index + 1,
                FEATURE_ID: `id-${index}`,
                INF_TYPE,
                STATUS,
              },
              1 + index * 0.1,
              58,
            ),
          ),
        )
      : { layers: [{ id: 0 }] },
  );

  const features = await nstaSurface.load({ fetchUpstream });

  assert.deepEqual(
    kinds(features),
    cases.map(([, , kind]) => kind),
  );
  // Without a feature id the row's own id names it.
  const { fetchUpstream: fallback } = upstream((call) =>
    call.path.endsWith('/query')
      ? collection([pointRow({ OBJECTID: 42, NAME: 'Unnamed buoy' }, 1, 58)])
      : { layers: [{ id: 0 }] },
  );
  assert.deepEqual(ids(await nstaSurface.load({ fetchUpstream: fallback })), [
    'nsta-surface:42',
  ]);
});

test('an NSTA service that lists no usable layer is a failed load', async () => {
  for (const metadata of [
    {},
    { layers: [] },
    { layers: [{ id: 'surface' }] },
    { layers: [{ name: 'No id' }] },
    null,
  ])
    for (const dataset of [nstaSurface, nstaPipelines]) {
      const { calls, fetchUpstream } = upstream(() => metadata);
      await assert.rejects(
        dataset.load({
          args: { key: '0,56,2,58', bbox: [0, 56, 2, 58] },
          fetchUpstream,
        }),
        { message: 'NSTA layer not found' },
        `${dataset.id} ${JSON.stringify(metadata)}`,
      );
      assert.equal(calls.length, 1, 'nothing is queried without a layer');
    }

  await assert.rejects(
    nstaSurface.load(upstream(() => new Error('HTTP 500'))),
    { message: 'HTTP 500' },
  );
});

const NSTA_PIPE = {
  NSTAPIPNO: 'PL1240.1',
  PIPE_NAME: 'NORTH FIELD WELL W1 5" WATER',
  INF_TYPE: 'PIPELINE',
  FLUID: 'SEAWATER',
  STATUS: 'NOT IN USE',
  DIAMETERMM: 200,
  LENGTH_M: 59.59991974,
  START_DATE: 909_187_200_000,
  END_DATE: null,
  DESCRIPTIO: 'DISUSED 5IN WATER INJECTION LINE',
};

test('an NSTA pipeline carries its fluid, size and start year', async () => {
  const { calls, fetchUpstream } = upstream((call) =>
    call.path.endsWith('/query')
      ? collection([
          lineRow(NSTA_PIPE, [
            [0.82818, 57.1674],
            [0.83, 57.17],
            [0.84, 57.18],
          ]),
        ])
      : { layers: [{ id: 3 }] },
  );

  const { features } = await nstaPipelines.load({
    args: nstaPipelines.query(params({ bbox: '0.5,57,1.5,57.5' })),
    fetchUpstream,
    signal: null,
  });

  assert.deepEqual(features, [
    {
      id: 'nsta-pipeline:PL1240.1',
      kind: 'service',
      name: 'NORTH FIELD WELL W1 5" WATER',
      lat: 57.17,
      lon: 0.83,
      geometry: {
        type: 'lines',
        paths: [
          [
            [0.82818, 57.1674],
            [0.83, 57.17],
            [0.84, 57.18],
          ],
        ],
      },
      props: {
        country: 'United Kingdom',
        status: 'NOT IN USE',
        medium: 'SEAWATER',
        // 200 mm, shown in inches like every other pipeline source.
        diameterIn: 7.9,
        lengthKm: 59.59991974 / 1000,
        since: 1998,
        note: 'DISUSED 5IN WATER INJECTION LINE',
        source: 'UK NSTA',
      },
    },
  ]);
  assert.deepEqual(
    calls.map((call) => call.path),
    [
      `${NSTA}/${PIPELINE_SERVICE}/FeatureServer`,
      `${NSTA}/${PIPELINE_SERVICE}/FeatureServer/3/query`,
    ],
  );
  assert.deepEqual(calls[1].params, {
    // A close view asks for every line.
    where: '1=1',
    outFields: '*',
    outSR: '4326',
    f: 'geojson',
    resultOffset: '0',
    resultRecordCount: '2000',
    geometryPrecision: '4',
    orderByFields: 'OBJECTID',
    maxAllowableOffset: '0.0005',
    geometry: '0.5,57,1.5,57.5',
    geometryType: 'esriGeometryEnvelope',
    inSR: '4326',
    spatialRel: 'esriSpatialRelIntersects',
  });
  assert.equal(calls[1].options.timeoutMs, 60_000);
});

test('a wider view asks NSTA only for longer, coarser lines', async () => {
  const asked = async (bbox) => {
    const { calls, fetchUpstream } = upstream((call) =>
      call.path.endsWith('/query') ? collection([]) : { layers: [{ id: 3 }] },
    );
    await nstaPipelines.load({
      args: { key: bbox.join(','), bbox },
      fetchUpstream,
    });
    const { where, maxAllowableOffset } = calls[1].params;
    return [where, maxAllowableOffset];
  };

  assert.deepEqual(await asked([-4, 55, 9.5, 60]), [
    'LENGTH_M >= 20000',
    '0.002',
  ]);
  assert.deepEqual(await asked([-4, 55, 8, 60]), ['LENGTH_M >= 5000', '0.002']);
  // The taller side counts as much as the wider one.
  assert.deepEqual(await asked([0, 50, 1, 56]), ['LENGTH_M >= 5000', '0.002']);
  assert.deepEqual(await asked([0, 56, 4, 58]), ['LENGTH_M >= 1000', '0.0005']);
  assert.deepEqual(await asked([0, 56, 2, 57]), ['LENGTH_M >= 1000', '0.0005']);
  assert.deepEqual(await asked([0, 56, 1.5, 57]), ['1=1', '0.0005']);
  assert.deepEqual(await asked([0, 56, 0.2, 56.1]), ['1=1', '0.0005']);
});

test('a pipeline width is given in inches, unless no pipeline has it', async () => {
  const widths = [
    [1219, 48],
    ['114.3', 4.5],
    [12.7, 0.5],
    [3602, undefined],
    [0, undefined],
    [null, undefined],
  ];
  const { fetchUpstream } = upstream((call) =>
    call.path.endsWith('/query')
      ? collection(
          widths.map(([DIAMETERMM], index) =>
            lineRow({ NSTAPIPNO: `PL${index}`, DIAMETERMM }, [
              [1, 57 + index * 0.01],
              [1.1, 57 + index * 0.01],
            ]),
          ),
        )
      : { layers: [{ id: 3 }] },
  );
  const { features } = await nstaPipelines.load({
    args: { key: '0,56,2,58', bbox: [0, 56, 2, 58] },
    fetchUpstream,
  });
  assert.deepEqual(
    features.map(({ props }) => props.diameterIn),
    widths.map(([, inches]) => inches),
  );
});

test('what an offshore line carries decides its kind', async () => {
  const fluids = [
    ['GAS', 'gas'],
    ['CONDENSATE', 'gas'],
    ['OIL', 'oil'],
    ['Crude oil', 'oil'],
    ['MIXED OIL AND GAS', 'oil'],
    ['SEAWATER', 'service'],
    ['CHEMICAL', 'service'],
    ['METHANOL', 'service'],
    ['HYDRAULIC', 'service'],
    ['Glycol', 'service'],
    ['SERVICES', 'pipeline'],
    ['OTHER FLUID', 'pipeline'],
    [null, 'pipeline'],
  ];
  const { fetchUpstream } = upstream((call) =>
    call.path.endsWith('/query')
      ? collection(
          fluids.map(([FLUID], index) =>
            lineRow({ NSTAPIPNO: `PL${index}`, FLUID }, [
              [1, 57 + index * 0.01],
              [1.1, 57 + index * 0.01],
            ]),
          ),
        )
      : { layers: [{ id: 3 }] },
  );

  const { features } = await nstaPipelines.load({
    args: { key: '0,56,2,58', bbox: [0, 56, 2, 58] },
    fetchUpstream,
  });

  assert.deepEqual(
    kinds(features),
    fluids.map(([, kind]) => kind),
  );
  // Sizes that were never recorded are left out, not shown as zero.
  assert.deepEqual(features.at(-1).props, {
    country: 'United Kingdom',
    source: 'UK NSTA',
  });
});

test('lines that share a pipeline number stay separate features', async () => {
  const { fetchUpstream } = upstream((call) =>
    call.path.endsWith('/query')
      ? collection([
          lineRow({ OBJECTID: 1, NSTAPIPNO: 'PL1237-.5' }, [
            [1, 57],
            [1.1, 57],
          ]),
          lineRow({ OBJECTID: 2, NSTAPIPNO: 'PL1237-.5' }, [
            [1.1, 57],
            [1.2, 57.05],
          ]),
          lineRow({ OBJECTID: 3, NSTAPIPNO: 'PL1237-.5' }, [
            [1.2, 57.05],
            [1.3, 57.1],
          ]),
        ])
      : { layers: [{ id: 3 }] },
  );

  const { features } = await nstaPipelines.load({
    args: { key: '0,56,2,58', bbox: [0, 56, 2, 58] },
    fetchUpstream,
  });

  assert.equal(features.length, 3);
  assert.equal(new Set(ids(features)).size, 3);
});

// ── Norway: Sodir ─────────────────────────────────────────────────────────

const FACILITY = {
  OBJECTID: 1,
  fclNpdidFacility: 271245,
  fclFixedOrMoveable: 'FIXED',
  fclName: 'OSEBERG A',
  fclKind: 'CONDEEP 4 SHAFTS',
  fclPhase: 'IN SERVICE',
  fclFunctions: 'DRILLING - PROCESSING - QUARTER',
  fclWaterDepth: 109,
  fclStartupDate: 596_934_000_000,
  fclSurface: 'Y',
  fclBelongsToName: 'OSEBERG',
  fclCurrentOperatorName: 'Example Energy AS',
  fclFactPageUrl: 'https://factpages.sodir.no/factpages/facility/271245',
};

test('a Sodir facility carries its field, operator and fact page', async () => {
  const { calls, fetchUpstream } = upstream(() =>
    collection([pointRow(FACILITY, 2.825646592000055, 60.49134963800003)]),
  );

  const features = await sodirFacilities.load({ fetchUpstream, signal: null });

  assert.deepEqual(features, [
    {
      id: 'sodir-facility:271245',
      kind: 'platform',
      name: 'OSEBERG A',
      lat: 60.49135,
      lon: 2.82565,
      url: 'https://factpages.sodir.no/factpages/facility/271245',
      props: {
        country: 'Norway',
        status: 'IN SERVICE',
        structure: 'CONDEEP 4 SHAFTS',
        function: 'DRILLING - PROCESSING - QUARTER',
        operator: 'Example Energy AS',
        field: 'OSEBERG',
        waterDepth: 109,
        since: 1988,
        source: 'Sodir',
      },
    },
  ]);
  assert.equal(calls[0].path, `${SODIR}/304/query`);
  assert.deepEqual(calls[0].params, {
    where: '1=1',
    // Only the columns a card shows: the full record is far wider.
    outFields:
      'OBJECTID,fclNpdidFacility,fclName,fclKind,fclPhase,fclFunctions,fclWaterDepth,fclStartupDate,fclSurface,fclBelongsToName,fclCurrentOperatorName,fclFactPageUrl',
    outSR: '4326',
    f: 'geojson',
    resultOffset: '0',
    resultRecordCount: '1000',
    geometryPrecision: '5',
    orderByFields: 'OBJECTID',
  });
});

test('a Sodir facility is a platform, a subsea installation or gone', async () => {
  const cases = [
    ['IN SERVICE', 'Y', 'platform'],
    ['SHUT DOWN', 'Y', 'platform'],
    ['IN SERVICE', 'N', 'subsea'],
    ['FUTURE', null, 'subsea'],
    ['REMOVED', 'Y', 'decommissioned'],
    ['PARTLY REMOVED', 'Y', 'decommissioned'],
    ['ABANDONED IN PLACE', 'N', 'decommissioned'],
    ['DECOMMISSIONED', 'Y', 'decommissioned'],
    ['DISPOSAL COMPLETED', 'N', 'decommissioned'],
  ];
  const { fetchUpstream } = upstream(() =>
    collection(
      cases.map(([fclPhase, fclSurface], index) =>
        pointRow(
          {
            OBJECTID: index + 1,
            fclNpdidFacility: 1000 + index,
            fclPhase,
            fclSurface,
            fclWaterDepth: 0,
            fclStartupDate: null,
            fclFactPageUrl: 'http://factpages.example.test/plain',
          },
          2 + index * 0.1,
          60,
        ),
      ),
    ),
  );

  const features = await sodirFacilities.load({ fetchUpstream });

  assert.deepEqual(
    kinds(features),
    cases.map(([, , kind]) => kind),
  );
  // A depth of zero means "not recorded", and only an https page is linked.
  assert.equal('waterDepth' in features[0].props, false);
  assert.equal('since' in features[0].props, false);
  assert.equal('url' in features[0], false);
});

test('what stands on land is no offshore facility', async () => {
  const { fetchUpstream } = upstream(() =>
    collection(
      [
        ['KÅRSTØ', 'ONSHORE FACILITY', 5.5198, 59.2728],
        // A sales point of the gas market, far inland.
        ['NCG', 'ONSHORE FACILITY', 11.5797, 48.141],
        ['KALUNDBORG', 'LANDFALL', 11.0941, 55.6634],
        ['34/7 HY01', 'OFFSHORE WIND TURBINE', 2.2518, 61.3664],
        ['DRAUPNER S', null, 2.4728, 58.1887],
      ].map(([fclName, fclKind, lon, lat], index) =>
        pointRow(
          { OBJECTID: index, fclNpdidFacility: 1000 + index, fclName, fclKind },
          lon,
          lat,
        ),
      ),
    ),
  );
  assert.deepEqual(
    (await sodirFacilities.load({ fetchUpstream })).map(({ name }) => name),
    ['34/7 HY01', 'DRAUPNER S'],
  );
});

test('a Sodir pipeline is named by its map label', async () => {
  const { calls, fetchUpstream } = upstream(() =>
    collection([
      {
        type: 'Feature',
        id: 1,
        geometry: {
          type: 'MultiLineString',
          coordinates: [
            [
              [3.2066, 56.5563],
              [3.2015, 56.5602],
            ],
            [
              [3.1943, 56.5657],
              [3.1725, 56.5823],
              [3.0763, 56.7575],
            ],
          ],
        },
        properties: {
          OBJECTID: 1,
          pplName: '36" Gas Disconnected, EKOFISK S',
          pplNpdidPipeline: 303866,
          pplMapLabel: 'Statpipe',
          pplBelongsToName: 'STATPIPE',
          cmpLongName: 'Example Transport AS',
          pplCurrentPhase: 'DECOMMISSIONED',
          fclNameFrom: null,
          fclNameTo: 'EKOFISK S',
          pplDimension: 36,
          pplWaterDepth: 80,
          pplMedium: 'Gas',
          pplFactPageUrl:
            'https://factpages.sodir.no/tuf/pageview/pipeline/all/303866',
        },
      },
      lineRow(
        {
          OBJECTID: 2,
          pplName: '8" Co2 injection line',
          pplMapLabel: null,
          pplMedium: 'Co2 injection',
          pplDimension: 0,
          pplWaterDepth: null,
        },
        [
          [2, 61],
          [2.1, 61.1],
        ],
      ),
    ]),
  );

  const features = await sodirPipelines.load({ fetchUpstream, signal: null });

  assert.deepEqual(features[0], {
    id: 'sodir-pipeline:303866',
    kind: 'gas',
    name: 'Statpipe',
    // Placed on the longer of its two parts.
    lat: 56.5823,
    lon: 3.1725,
    geometry: {
      type: 'lines',
      paths: [
        [
          [3.2066, 56.5563],
          [3.2015, 56.5602],
        ],
        [
          [3.1943, 56.5657],
          [3.1725, 56.5823],
          [3.0763, 56.7575],
        ],
      ],
    },
    url: 'https://factpages.sodir.no/tuf/pageview/pipeline/all/303866',
    props: {
      country: 'Norway',
      status: 'DECOMMISSIONED',
      medium: 'Gas',
      operator: 'Example Transport AS',
      diameterIn: 36,
      waterDepth: 80,
      to: 'EKOFISK S',
      system: 'STATPIPE',
      source: 'Sodir',
    },
  });
  assert.deepEqual(
    { id: features[1].id, kind: features[1].kind, name: features[1].name },
    { id: 'sodir-pipeline:2', kind: 'pipeline', name: '8" Co2 injection line' },
  );
  assert.deepEqual(features[1].props, {
    country: 'Norway',
    medium: 'Co2 injection',
    source: 'Sodir',
  });
  assert.equal(calls[0].path, `${SODIR}/311/query`);
  assert.equal(calls[0].params.maxAllowableOffset, '0.002');
  assert.equal(calls[0].params.resultRecordCount, '1000');
  assert.equal(calls[0].options.timeoutMs, 60_000);
});

// ── US offshore wind ──────────────────────────────────────────────────────

test('a US wind turbine is named for its site and drawn by its status', async () => {
  const turbine = (objectid, facilitystatus, facilitytype = 'WTG') => ({
    geometry: {
      type: 'Point',
      coordinates: [-124.6 + objectid * 0.01, 40.9],
    },
    id: objectid,
    type: 'Feature',
    properties: {
      sitename: 'Pacific Shelf Wind Pilot',
      facilitytype,
      facilitystatus,
      facilityname: `${facilitytype}-${objectid}`,
      objectid,
    },
  });
  const cases = [
    ['operational', 'operational'],
    ['Installed', 'operational'],
    ['Completed', 'operational'],
    ['under construction', 'construction'],
    ['decommissioned', 'decommissioned'],
    ['Removed', 'decommissioned'],
    ['planned', 'planned'],
    [null, 'planned'],
  ];
  const { calls, fetchUpstream } = upstream(() =>
    collection([
      ...cases.map(([status], index) => turbine(index + 1, status)),
      turbine(20, 'operational', 'OSS'),
      turbine(21, 'operational', 'ESP'),
      {
        type: 'Feature',
        id: 22,
        geometry: { type: 'Point', coordinates: [-124.3, 40.8] },
        properties: { objectid: 22, facilitystatus: 'planned' },
      },
    ]),
  );

  const features = await usWindTurbines.load({ fetchUpstream, signal: null });

  assert.deepEqual(features[0], {
    id: 'us-turbine:1',
    kind: 'operational',
    name: 'Pacific Shelf Wind Pilot · WTG-1',
    lat: 40.9,
    lon: -124.59,
    props: {
      country: 'United States',
      status: 'operational',
      foundation: 'Wind turbine',
      turbines: 1,
      source: 'Marine Cadastre',
    },
  });
  assert.deepEqual(
    kinds(features).slice(0, cases.length),
    cases.map(([, kind]) => kind),
  );
  assert.deepEqual(
    features.slice(-3).map((feature) => feature.props.foundation),
    ['Offshore substation', 'ESP', undefined],
  );
  assert.equal(features.at(-1).name, null);
  assert.equal(calls[0].path, `${TURBINES}/query`);
  assert.equal(calls[0].params.orderByFields, 'objectid');
  assert.equal(calls[0].params.resultRecordCount, '2000');
});

test('each outline of a US wind lease is its own feature', async () => {
  // West and south edges in tenths of a degree, so every corner is exact.
  const outline = (westTenths, southTenths) => {
    const [west, east] = [westTenths / 10, (westTenths + 3) / 10];
    const [south, north] = [southTenths / 10, (southTenths + 2) / 10];
    return {
      type: 'Polygon',
      coordinates: [
        [
          [west, south],
          [east, south],
          [east, north],
          [west, north],
          [west, south],
        ],
      ],
    };
  };
  const { calls, fetchUpstream } = upstream(() =>
    collection([
      {
        type: 'Feature',
        geometry: outline(-1249, 408),
        properties: {
          OBJECTID: 5,
          LEASE_NUMBER: 'OCS-P 0561',
          COMPANY: 'Example Offshore Wind LLC',
          PROJECT_NAME_1: 'Example Wind 1 Offshore Wind Project',
          LEASE_DATE: ' 04/01/2015',
          LEASE_TYPE: 'Commercial',
          STATE: 'CA',
        },
      },
      // The same lease, drawn as a second area.
      {
        type: 'Feature',
        geometry: outline(-1245, 408),
        properties: {
          OBJECTID: 6,
          LEASE_NUMBER: 'OCS-P 0561',
          COMPANY: 'Example Offshore Wind\r\nHoldings LLC ',
          PROJECT_NAME_1: '<Null>',
          LEASE_DATE: null,
          LEASE_TYPE: 'Commercial',
          STATE: 'CA',
        },
      },
      {
        type: 'Feature',
        geometry: outline(-1241, 408),
        properties: {
          OBJECTID: 7,
          LEASE_NUMBER_COMPANY: 'OCS-P 0562 - Example',
          PROJECT_NAME_1: ' ',
          LEASE_DATE: 'pending',
        },
      },
      { type: 'Feature', geometry: outline(-1237, 408), properties: {} },
      { type: 'Feature', geometry: null, properties: { LEASE_NUMBER: 'X' } },
    ]),
  );

  const features = await usWindLeases.load({ fetchUpstream, signal: null });

  assert.deepEqual(ids(features), [
    'us-wind-lease:OCS-P 0561:0',
    'us-wind-lease:OCS-P 0561:1',
    'us-wind-lease:7:2',
    'us-wind-lease:3:3',
  ]);
  assert.deepEqual(
    { ...features[0], lat: undefined, lon: undefined },
    {
      id: 'us-wind-lease:OCS-P 0561:0',
      kind: 'planned',
      // Named for the wind farm; the company is who runs it.
      name: 'Example Wind 1 Offshore Wind Project',
      lat: undefined,
      lon: undefined,
      geometry: { type: 'areas', rings: outline(-1249, 408).coordinates },
      props: {
        country: 'United States',
        status: 'Commercial',
        lease: 'OCS-P 0561',
        operator: 'Example Offshore Wind LLC',
        state: 'CA',
        since: 2015,
        source: 'BOEM',
      },
    },
  );
  // With no project name yet, the lease goes by its company.
  assert.equal(features[1].name, 'Example Offshore Wind Holdings LLC');
  assert.equal(features[1].props.operator, features[1].name);
  assert.equal('since' in features[1].props, false);
  assert.equal(features[2].name, 'OCS-P 0562 - Example');
  assert.equal('since' in features[2].props, false);
  assert.deepEqual(features[3].props, {
    country: 'United States',
    status: 'Lease area',
    source: 'BOEM',
  });
  assert.equal(calls[0].path, `${WIND_LEASES}/query`);
  assert.equal(calls[0].params.geometryPrecision, '4');
  assert.equal(calls[0].options.timeoutMs, 60_000);
});

// ── NGA mobile drilling units ─────────────────────────────────────────────

const MODU_HEADER =
  'OID_,MODU Name,Source Date,Status Type,Subregion,status,globalid,distance,Navigation Area,Navigation Area Region,mmsi,Latitude,Longitude';
const moduCsv = (rows) => `\ufeff${[MODU_HEADER, ...rows].join('\r\n')}\r\n`;
const NORTH_SEA_UNIT =
  '1,NORTH SEA PIONEER,1/29/2026 0:00:00,3,63,1,{D48B7C00-4BCD-4F28-ACF5-4164997E258A},,1,1,257123000,58.762166667000031,2.613333333000071';

test('a mobile drilling unit carries its status, MMSI and report date', () => {
  const [feature, ...rest] = moduFeatures(moduCsv([NORTH_SEA_UNIT]));

  assert.deepEqual(rest, []);
  const { time, props } = feature;
  const { reported, ...others } = props;
  assert.deepEqual(
    { ...feature, time: undefined, props: others },
    {
      id: 'modu:D48B7C00-4BCD-4F28-ACF5-4164997E258A',
      kind: 'mobile',
      name: 'NORTH SEA PIONEER',
      lat: 58.76217,
      lon: 2.61333,
      time: undefined,
      props: {
        structure: 'Mobile offshore drilling unit',
        status: 'Active',
        mmsi: '257123000',
        navarea: '1',
        source: 'NGA',
      },
    },
  );
  // The report date falls on 29 January wherever this runs; the exact
  // instant is pinned by the test below.
  assert.equal(time, reported);
  assert.ok(Math.abs(time - Date.UTC(2026, 0, 29)) <= 14 * 60 * 60_000);
});

test('drilling unit rows are read defensively', () => {
  const features = moduFeatures(
    moduCsv([
      // Status 2 is inactive; a short MMSI is not an MMSI.
      '2,GULF DRILLER 2,1/26/2026 0:00:00,3,26,2,{B3EE966A-4BFC-424A-96AB-EA66163CEF16},,4,4,12345,27.5,-91.25',
      // No id of its own: the name stands in. An unknown status is left out.
      '3,DEEP SEA RIG 7,,3,26,9,,,4,4,,26.1,-92.4',
      // Nothing to name it by.
      '4, ,1/26/2026 0:00:00,3,26,1,{11111111-2222-3333-4444-555555555555},,4,4,,26.2,-92.5',
      // Nowhere to put it.
      '5,NO POSITION,1/26/2026 0:00:00,3,26,1,{66666666-7777-8888-9999-000000000000},,4,4,,,',
      '6,OFF THE GLOBE,1/26/2026 0:00:00,3,26,1,{AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE},,4,4,,97.5,-92.5',
      '7,BAD DATE,not a date,3,26,1,{FFFFFFFF-0000-1111-2222-333333333333},,12,12,636010159,1.25,103.9',
    ]),
  );

  assert.deepEqual(
    features.map((feature) => [
      feature.id,
      feature.name,
      feature.props.status,
      feature.props.mmsi,
      feature.props.navarea,
    ]),
    [
      [
        'modu:B3EE966A-4BFC-424A-96AB-EA66163CEF16',
        'GULF DRILLER 2',
        'Inactive',
        undefined,
        '4',
      ],
      ['modu:DEEP SEA RIG 7', 'DEEP SEA RIG 7', undefined, undefined, '4'],
      [
        'modu:FFFFFFFF-0000-1111-2222-333333333333',
        'BAD DATE',
        'Active',
        '636010159',
        '12',
      ],
    ],
  );
  // A row with no readable date carries no time at all.
  assert.equal('time' in features[1], false);
  assert.equal('reported' in features[1].props, false);
  assert.equal('time' in features[2], false);
  assert.deepEqual(moduFeatures(''), []);
  assert.deepEqual(moduFeatures(MODU_HEADER), []);
});

test('a drilling unit report date is the same instant on every machine', (t) => {
  const zone = process.env.TZ;
  t.after(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });

  for (const tz of ['Asia/Tokyo', 'America/Los_Angeles', 'UTC']) {
    process.env.TZ = tz;
    const [feature] = moduFeatures(moduCsv([NORTH_SEA_UNIT]));
    assert.equal(feature.time, Date.UTC(2026, 0, 29), tz);
  }
});

/** A one-file deflated zip archive, laid out as NGA's downloads are. */
function zipOf(name, text) {
  const nameBytes = Buffer.from(name, 'utf8');
  const raw = Buffer.from(text, 'utf8');
  const packed = zlib.deflateRawSync(raw);
  const crc = zlib.crc32(raw);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(packed.length, 18);
  local.writeUInt32LE(raw.length, 22);
  local.writeUInt16LE(nameBytes.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(packed.length, 20);
  central.writeUInt32LE(raw.length, 24);
  central.writeUInt16LE(nameBytes.length, 28);
  central.writeUInt32LE(0, 42);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + nameBytes.length, 12);
  end.writeUInt32LE(local.length + nameBytes.length + packed.length, 16);
  return new Uint8Array(
    Buffer.concat([local, nameBytes, packed, central, nameBytes, end]),
  );
}

test('drilling units are read from the CSV inside their archive', async () => {
  const caller = new AbortController();
  const calls = [];
  const features = await ngaModu.load({
    signal: caller.signal,
    fetchUpstream: async (url, options) => {
      calls.push({ url, options });
      return zipOf('MODU.csv', moduCsv([NORTH_SEA_UNIT]));
    },
  });

  assert.deepEqual(ids(features), [
    'modu:D48B7C00-4BCD-4F28-ACF5-4164997E258A',
  ]);
  assert.deepEqual(calls, [
    {
      url: 'https://msi.nga.mil/apology_objects/MODU_csv.zip',
      options: { bytes: true, signal: caller.signal, timeoutMs: 60_000 },
    },
  ]);

  await assert.rejects(
    ngaModu.load({
      fetchUpstream: async () => zipOf('ReadMe.txt', 'no table here'),
    }),
    { message: 'MODU file missing from archive' },
  );
  await assert.rejects(
    ngaModu.load({
      fetchUpstream: async () =>
        new TextEncoder().encode('<html>Site maintenance</html>'),
    }),
    { message: 'Not a zip archive' },
  );
  await assert.rejects(
    ngaModu.load({
      fetchUpstream: async () => {
        throw new Error('HTTP 503');
      },
    }),
    { message: 'HTTP 503' },
  );
});

// ── Rows with nothing to identify them ────────────────────────────────────

test('offshore rows without an id are skipped', async () => {
  const nameless = () =>
    collection([
      {
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [-90, 28] },
        properties: {},
      },
    ]);
  const platforms = await boemPlatforms.load(upstream(nameless));
  const turbines = await usWindTurbines.load(upstream(nameless));

  assert.deepEqual(ids([...platforms, ...turbines]), []);
});

// ── Dataset descriptors ───────────────────────────────────────────────────

test('whole-record offshore datasets are kept on disk; by-view ones are not', () => {
  for (const dataset of [
    boemPlatforms,
    nstaSurface,
    sodirFacilities,
    sodirPipelines,
    usWindTurbines,
    usWindLeases,
    ngaModu,
  ]) {
    assert.equal(dataset.persist, true, dataset.id);
    assert.equal(dataset.query, undefined, dataset.id);
  }
  for (const dataset of [boemPipelines, nstaPipelines]) {
    assert.equal(dataset.persist, undefined, dataset.id);
    assert.equal(dataset.maxEntries, 24, dataset.id);
    assert.equal(typeof dataset.query, 'function', dataset.id);
  }
});
