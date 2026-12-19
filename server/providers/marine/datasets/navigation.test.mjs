import assert from 'node:assert/strict';
import test from 'node:test';
import { createMarineStore } from '../store.js';
import {
  aidKind,
  lifeboatKind,
  rnliStations,
  routingKind,
  usAidsToNavigation,
  usAnchorages,
  usDangerZones,
  usPilotBoarding,
  usRoutingMeasures,
} from './navigation.js';

const NOW = Date.UTC(2026, 11, 18, 12);
const CADASTRE = 'https://coast.noaa.gov/arcgis/rest/services/Hosted';
const RNLI_LAYER =
  'https://services1.arcgis.com/evM5NkxAYjTi6XPw/arcgis/rest/services/RNLI_Lifeboat_Station_locations/FeatureServer/0';
/** A view of San Francisco Bay, as the layer asks for one. */
const BAY_VIEW = '-123,37.5,-122,38';
/** An area inside that view: west, south, east, north. */
const BAY_BOX = [-122.5, 37.7, -122.4, 37.8];

/**
 * Record every request (its path, decoded query and fetch options) and answer
 * it with `answer`, or with `answer(call, index)` when that is a function. An
 * Error answer is thrown, as a failed read would be.
 */
function upstream(answer) {
  const calls = [];
  return {
    calls,
    fetchUpstream: async (url, options) => {
      const parsed = new URL(url);
      const call = {
        url,
        path: `${parsed.origin}${parsed.pathname}`,
        params: Object.fromEntries(parsed.searchParams),
        options,
      };
      calls.push(call);
      const value =
        typeof answer === 'function'
          ? await answer(call, calls.length - 1)
          : answer;
      if (value instanceof Error) throw value;
      return value;
    },
  };
}

const collection = (features, more = {}) => ({
  type: 'FeatureCollection',
  features,
  ...more,
});
const point = (properties, lon, lat) => ({
  type: 'Feature',
  properties,
  geometry: { type: 'Point', coordinates: [lon, lat] },
});
const area = (properties, ring) => ({
  type: 'Feature',
  properties,
  geometry: { type: 'Polygon', coordinates: [ring] },
});
/** A closed rectangle, from its south-west corner. */
const box = ([west, south, east, north]) => [
  [west, south],
  [east, south],
  [east, north],
  [west, north],
  [west, south],
];
/** A closed ring of `count` vertices around a point. */
const circle = (lon, lat, radius, count) =>
  Array.from({ length: count }, (_, index) => {
    const angle = (2 * Math.PI * (index % (count - 1))) / (count - 1);
    return [lon + radius * Math.cos(angle), lat + radius * Math.sin(angle)];
  });

const ids = (features) => features.map((feature) => feature.id);
const kinds = (features) => features.map((feature) => feature.kind);
const offsets = (calls) => calls.map((call) => call.params.resultOffset);
/**
 * A service that always has another full page: every answer holds as many rows
 * as were asked for, numbered on from the offset, and says there are more.
 */
const endless = (row) =>
  upstream(({ params }) => {
    const from = Number(params.resultOffset);
    return collection(
      Array.from({ length: Number(params.resultRecordCount) }, (_, index) =>
        row(from + index + 1),
      ),
      { exceededTransferLimit: true },
    );
  });
const view = (bbox) => new URLSearchParams(bbox === undefined ? {} : { bbox });
const bayArgs = () => usAidsToNavigation.query(view(BAY_VIEW));

/**
 * An outlined feature without its label point, once that point has been
 * checked to sit inside the outline's box.
 */
function labelledInside(feature, [west, south, east, north]) {
  const { lat, lon, ...rest } = feature;
  assert.ok(
    lon > west && lon < east && lat > south && lat < north,
    `label point ${lat}, ${lon} sits inside the outline`,
  );
  return rest;
}

// ── Aids to navigation: kinds ─────────────────────────────────────────────

test('light list names map to the layer kinds', () => {
  for (const [name, kind] of [
    ['Alcatraz Light', 'light'],
    ['Point Bonita Lighthouse', 'light'],
    ['Radar Beacon', 'light'],
    ['Oakland Inner Harbor Range Front Light', 'range'],
    ['Oakland Inner Harbor Range Rear Light', 'range'],
    ['San Francisco Main Ship Channel Lighted Bell Buoy 1', 'lighted-buoy'],
    ['Southampton Shoal Channel Lighted Buoy 2', 'lighted-buoy'],
    ['Raccoon Strait Buoy 2', 'buoy'],
    ['Berkeley Reef Daybeacon', 'daybeacon'],
    ['Richmond Harbor Day Beacon 4', 'daybeacon'],
    ['Channel Daymark 7', 'daybeacon'],
    // However the list happens to case it.
    ['ALCATRAZ LIGHT', 'light'],
    ['raccoon strait lighted buoy 4', 'lighted-buoy'],
    // A whole word, not a run of letters inside another.
    ['Arrange Point Marker', 'other'],
    ['Orange Point Marker', 'other'],
    ['Strange Rock Light', 'light'],
    // Nothing the layer has a kind for.
    ['Fish Haven Marker A', 'other'],
    ['', 'other'],
    [null, 'other'],
    [undefined, 'other'],
  ])
    assert.equal(aidKind(name, null), kind, String(name));
});

test('an aid is classed by its name, and by its structure only when the name says nothing', () => {
  // A range light is a range before it is a light.
  assert.equal(aidKind('Southampton Shoal Range Front Light'), 'range');
  // A lighted buoy is told from a plain one, whichever word comes first.
  assert.equal(aidKind('Lighted Whistle Buoy SF'), 'lighted-buoy');
  assert.equal(aidKind('Buoy 3, lighted in summer'), 'lighted-buoy');
  assert.equal(aidKind('Harding Rock Buoy HR'), 'buoy');

  for (const structure of [
    'Red nun',
    'Green can',
    'White can with orange bands',
    'Yellow buoy',
    'RED NUN',
  ])
    assert.equal(aidKind('Marker A', structure), 'buoy', structure);
  for (const structure of ['On pile', 'White tower', 'Dolphin', '', null])
    assert.equal(aidKind('Marker A', structure), 'other', String(structure));

  // The name decides when it can.
  assert.equal(aidKind('Alcatraz Light', 'Red nun'), 'light');
  assert.equal(aidKind('Berkeley Reef Daybeacon', 'Green can'), 'daybeacon');
  assert.equal(aidKind(null, 'Red nun'), 'buoy');
  assert.equal(aidKind(), 'other');
});

test('a word that merely contains "lighted" or "can" does not class an aid', () => {
  assert.equal(aidKind('Unlighted Buoy 5'), 'buoy');
  assert.equal(aidKind('Marker A', 'On American pile'), 'other');
  assert.equal(aidKind('Marker B', 'Pelican roost on dolphin'), 'other');
});

// ── Aids to navigation: the view ──────────────────────────────────────────

test('a view is required, and it must be a real box', () => {
  for (const bbox of [
    undefined,
    '',
    'junk',
    '-123,37.5,-122',
    '-123,37.5,-122,38,0',
    '-123,north,-122,38',
    // East of west, north of south.
    '-122,37.5,-123,38',
    '-123,38,-122,37.5',
    // Off the globe.
    '-190,37.5,-188,38',
    '-123,89,-122,91',
  ])
    assert.throws(
      () => usAidsToNavigation.query(view(bbox)),
      {
        message: 'bbox_required',
        code: 'bbox_required',
        status: 400,
        queryError: true,
      },
      String(bbox),
    );
});

test('a view may span no more than four degrees either way', () => {
  for (const bbox of [
    '-124,36,-119.5,38',
    '-124,36,-122,40.5',
    '-124,36,-119.5,40.5',
    '-180,-90,180,90',
  ])
    assert.throws(
      () => usAidsToNavigation.query(view(bbox)),
      {
        message: 'bbox_too_large',
        code: 'bbox_too_large',
        status: 400,
        queryError: true,
      },
      bbox,
    );

  // Exactly four degrees is the widest view the layer asks for.
  assert.deepEqual(usAidsToNavigation.query(view('-124,36,-120,40')), {
    key: '-124,36,-120,40',
    bbox: [-124, 36, -120, 40],
  });
  assert.deepEqual(usAidsToNavigation.query(view('-76.5,36.75,-76,37.25')), {
    key: '-76.5,36.75,-76,37.25',
    bbox: [-76.5, 36.75, -76, 37.25],
  });
});

test('the same view is the same cache key, however its numbers were written', () => {
  const plain = usAidsToNavigation.query(view('-123,37.5,-122,38'));
  const padded = usAidsToNavigation.query(view('-123.00,37.50,-122.0,38.000'));

  assert.deepEqual(plain, { key: BAY_VIEW, bbox: [-123, 37.5, -122, 38] });
  assert.deepEqual(padded, plain);
  assert.notEqual(
    usAidsToNavigation.query(view('-123,37.5,-122,38.5')).key,
    plain.key,
  );
});

// ── Aids to navigation: the load ──────────────────────────────────────────

const ALCATRAZ = point(
  {
    objectid: 1,
    lightlistnumber: 4315,
    aidname: 'Alcatraz Light',
    characteristics: 'Fl W 5s',
    aidheight: 214,
    aidrange: 22,
    structure: 'White octagonal tower',
    remark: null,
  },
  -122.4222,
  37.8262,
);

test('aids are asked for inside the view only, in a stable order', async () => {
  const caller = new AbortController();
  const { calls, fetchUpstream } = upstream(collection([ALCATRAZ]));

  await usAidsToNavigation.load({
    args: bayArgs(),
    fetchUpstream,
    signal: caller.signal,
  });

  assert.equal(calls.length, 1);
  const [{ url, path, params, options }] = calls;
  assert.equal(path, `${CADASTRE}/AtoNs/FeatureServer/0/query`);
  assert.equal(new URL(url).hostname, 'coast.noaa.gov');
  assert.deepEqual(params, {
    where: '1=1',
    outFields:
      'objectid,lightlistnumber,aidname,characteristics,aidheight,aidrange,structure,remark',
    outSR: '4326',
    f: 'geojson',
    resultOffset: '0',
    resultRecordCount: '2000',
    geometryPrecision: '5',
    // Paging is only stable over a fixed order.
    orderByFields: 'objectid',
    geometry: BAY_VIEW,
    geometryType: 'esriGeometryEnvelope',
    inSR: '4326',
    spatialRel: 'esriSpatialRelIntersects',
  });
  // The query travels encoded: no bare operator or comma in the URL.
  assert.ok(url.includes('where=1%3D1'));
  assert.ok(url.includes('geometry=-123%2C37.5%2C-122%2C38'));
  assert.deepEqual(Object.keys(options).sort(), ['signal', 'timeoutMs']);
  assert.equal(options.signal, caller.signal);
  assert.equal(options.timeoutMs, 45_000);
});

test('an aid becomes a feature with its light list entry', async () => {
  const { features } = await usAidsToNavigation.load({
    args: bayArgs(),
    ...upstream(
      collection([
        ALCATRAZ,
        point(
          {
            objectid: 2,
            lightlistnumber: 4190.5,
            aidname: 'San Francisco Main Ship Channel Lighted Bell Buoy 1',
            characteristics: 'Fl G 2.5s',
            aidheight: null,
            aidrange: 4,
            structure: 'Green',
            remark: 'Marks the north side of the channel.',
          },
          -122.624512,
          37.776398,
        ),
        // Numbers sent as text, and blanks where there is nothing to say.
        point(
          {
            objectid: '3',
            lightlistnumber: '5810',
            aidname: ' Berkeley  Reef Daybeacon ',
            characteristics: '',
            aidheight: '15',
            aidrange: '',
            structure: 'SG on pile',
            remark: '   ',
          },
          -122.33,
          37.87,
        ),
      ]),
    ),
  });

  assert.deepEqual(features, [
    {
      id: 'us-aton:1',
      kind: 'light',
      name: 'Alcatraz Light',
      lat: 37.8262,
      lon: -122.4222,
      props: {
        lightList: 4315,
        characteristic: 'Fl W 5s',
        heightFt: 214,
        rangeNm: 22,
        structure: 'White octagonal tower',
      },
    },
    {
      id: 'us-aton:2',
      kind: 'lighted-buoy',
      name: 'San Francisco Main Ship Channel Lighted Bell Buoy 1',
      lat: 37.7764,
      lon: -122.62451,
      props: {
        lightList: 4190.5,
        characteristic: 'Fl G 2.5s',
        rangeNm: 4,
        structure: 'Green',
        remark: 'Marks the north side of the channel.',
      },
    },
    {
      id: 'us-aton:3',
      kind: 'daybeacon',
      name: 'Berkeley Reef Daybeacon',
      lat: 37.87,
      lon: -122.33,
      props: { lightList: 5810, heightFt: 15, structure: 'SG on pile' },
    },
  ]);
});

test('an aid is identified by its object id, else by its light list number', async () => {
  const { features } = await usAidsToNavigation.load({
    args: bayArgs(),
    ...upstream(
      collection([
        point({ objectid: 41, lightlistnumber: 4315 }, -122.42, 37.82),
        point({ objectid: null, lightlistnumber: 4320 }, -122.43, 37.83),
        point({ lightlistnumber: 4325.1 }, -122.44, 37.84),
        // Object id 0 is an id like any other.
        point({ objectid: 0, lightlistnumber: 4330 }, -122.45, 37.85),
      ]),
    ),
  });

  assert.deepEqual(ids(features), [
    'us-aton:41',
    'us-aton:4320',
    'us-aton:4325.1',
    'us-aton:0',
  ]);
});

test('an unnamed aid is classed by its structure', async () => {
  const {
    features: [nun, pile],
  } = await usAidsToNavigation.load({
    args: bayArgs(),
    ...upstream(
      collection([
        point({ objectid: 5, structure: 'Red nun' }, -122.4, 37.8),
        point({ objectid: 6, structure: 'On pile' }, -122.41, 37.81),
      ]),
    ),
  });

  assert.deepEqual([nun.id, nun.kind], ['us-aton:5', 'buoy']);
  assert.deepEqual(nun.props, { structure: 'Red nun' });
  assert.deepEqual([pile.id, pile.kind], ['us-aton:6', 'other']);
});

test('long light list text is capped', async () => {
  const {
    features: [feature],
  } = await usAidsToNavigation.load({
    args: bayArgs(),
    ...upstream(
      collection([
        point(
          {
            objectid: 9,
            aidname: `Channel Buoy ${'9'.repeat(200)}`,
            characteristics: 'Fl (2+1) R 6s '.repeat(20),
            structure: 'Red and green bands '.repeat(20),
            remark: 'Maintained from May to October. '.repeat(20),
          },
          -122.4,
          37.8,
        ),
      ]),
    ),
  });

  assert.equal(feature.name.length, 160);
  assert.equal(feature.props.characteristic.length, 120);
  assert.equal(feature.props.structure.length, 200);
  assert.equal(feature.props.remark.length, 240);
  for (const text of [feature.name, ...Object.values(feature.props)])
    assert.ok(text.endsWith('…'), text);
});

test('aids without a usable position are dropped, and an empty view is an answer', async () => {
  const { features } = await usAidsToNavigation.load({
    args: bayArgs(),
    ...upstream(
      collection([
        { type: 'Feature', properties: { objectid: 10 }, geometry: null },
        { type: 'Feature', properties: { objectid: 11 } },
        {
          type: 'Feature',
          properties: { objectid: 12 },
          geometry: { type: 'Point', coordinates: [] },
        },
        point({ objectid: 13 }, 'west', 'north'),
        point({ objectid: 14 }, -122.4, 95),
        point({ objectid: 15 }, null, null),
        ALCATRAZ,
      ]),
    ),
  });
  assert.deepEqual(ids(features), ['us-aton:1']);

  // Open water holds no aids: that is an answer, not a failure.
  assert.deepEqual(
    await usAidsToNavigation.load({
      args: bayArgs(),
      ...upstream(collection([])),
    }),
    { features: [], meta: null },
  );
  for (const answer of [{}, null])
    await assert.rejects(
      usAidsToNavigation.load({ args: bayArgs(), ...upstream(answer) }),
      { message: 'ArcGIS answered without a feature list' },
    );
});

test('a crowded view is read page by page, up to six thousand aids', async () => {
  // The service always says there is more: the cap is what stops the read.
  const { calls, fetchUpstream } = endless((number) =>
    point({ objectid: number }, -122.4, 37.8),
  );

  const { features, meta } = await usAidsToNavigation.load({
    args: bayArgs(),
    fetchUpstream,
  });

  assert.deepEqual(offsets(calls), ['0', '2000', '4000']);
  for (const call of calls) {
    assert.equal(call.params.resultRecordCount, '2000');
    assert.equal(call.params.geometry, BAY_VIEW);
  }
  assert.equal(features.length, 6000);
  assert.equal(features[0].id, 'us-aton:1');
  assert.equal(features.at(-1).id, 'us-aton:6000');
  // The view holds more than these, and the answer says so.
  assert.deepEqual(meta, { truncated: true });

  // A page that is not flagged as cut short is the last one.
  const single = upstream(collection([ALCATRAZ]));
  const whole = await usAidsToNavigation.load({ args: bayArgs(), ...single });
  assert.deepEqual(offsets(single.calls), ['0']);
  assert.equal(whole.meta, null);
});

test('a light list query that fails or is refused fails the load', async () => {
  const refused = Object.assign(new Error('HTTP 503'), { status: 503 });
  await assert.rejects(
    usAidsToNavigation.load({ args: bayArgs(), ...upstream(refused) }),
    (error) => error === refused,
  );

  // ArcGIS reports its own errors in a 200 body.
  await assert.rejects(
    usAidsToNavigation.load({
      args: bayArgs(),
      ...upstream({
        error: { code: 400, message: 'Unable to complete operation.' },
      }),
    }),
    { message: 'ArcGIS 400 Unable to complete operation.' },
  );

  // A later page failing fails the whole answer rather than cutting it short.
  await assert.rejects(
    usAidsToNavigation.load({
      args: bayArgs(),
      ...upstream((_call, index) =>
        index === 0
          ? collection([ALCATRAZ], { exceededTransferLimit: true })
          : new Error('HTTP 500'),
      ),
    }),
    { message: 'HTTP 500' },
  );
});

test('rows without an object id are skipped', async () => {
  const { features: aids } = await usAidsToNavigation.load({
    args: bayArgs(),
    ...upstream(
      collection([
        point({ aidname: 'Marker with no number' }, -122.45, 37.81),
        ALCATRAZ,
      ]),
    ),
  });
  assert.deepEqual(ids(aids), ['us-aton:1']);

  const anchorages = await usAnchorages.load(
    upstream(
      collection([
        area({ anchoragename: 'Anchorage with no number' }, box(BAY_BOX)),
        area({ objectid: 7, anchoragename: 'Anchorage 9' }, box(BAY_BOX)),
      ]),
    ),
  );
  assert.deepEqual(ids(anchorages), ['us-anchorages:7']);

  const stations = await rnliStations.load(
    upstream(
      collection([
        point({ Station: 'Station with no number' }, -1.3, 50.8),
        point({ OBJECTID: 101, Station: 'Calshot' }, -1.3077, 50.8195),
      ]),
    ),
  );
  assert.deepEqual(ids(stations), ['rnli:101']);
});

// ── Routing measures, anchorages, pilot stations, danger zones ────────────

test('routing measure types map to the layer kinds', () => {
  for (const [type, kind] of [
    ['Separation Zone', 'separation'],
    ['Traffic Separation Scheme', 'separation'],
    ['Traffic Lane', 'lane'],
    ['Precautionary Area', 'precautionary'],
    ['Area To Be Avoided', 'avoid'],
    ['Particularly Sensitive Sea Area', 'avoid'],
    ['PSSA', 'avoid'],
    ['Shipping Safety Fairway', 'fairway'],
    ['Fairway', 'fairway'],
    ['Recommended Route', 'fairway'],
    ['Two-Way Route', 'fairway'],
    // However the type is cased.
    ['TRAFFIC LANE', 'lane'],
    ['area to be avoided', 'avoid'],
    // Types the layer has no kind for.
    ['Inshore Traffic Zone', 'other'],
    ['Speed Restriction', 'other'],
    ['', 'other'],
    [null, 'other'],
    [undefined, 'other'],
  ])
    assert.equal(routingKind(type), kind, String(type));
});

/** The four polygon layers read whole from the Marine Cadastre. */
const CADASTRE_LAYERS = [
  {
    dataset: usRoutingMeasures,
    layer: 'VesselRoutingMeasures',
    outFields: 'objectid,routetype,location,cfrsection,citation',
    pages: ['0', '1000'],
  },
  {
    dataset: usAnchorages,
    layer: 'Anchorages',
    outFields:
      'objectid,anchoragename,anchoragetype,codefederalregulations,effectivedate,location',
    pages: ['0', '1000', '2000'],
  },
  {
    dataset: usPilotBoarding,
    layer: 'PilotBoardingAreas',
    outFields: 'objectid,stationname,description',
    pages: ['0'],
  },
  {
    dataset: usDangerZones,
    layer: 'DangerZonesRestrictedAreas',
    outFields: 'objectid,boundaryname,boundarytype,agencyofuse,state',
    pages: ['0', '1000'],
  },
];

test('each Marine Cadastre layer is read whole, generalized by the server', async () => {
  for (const { dataset, layer, outFields } of CADASTRE_LAYERS) {
    const caller = new AbortController();
    const { calls, fetchUpstream } = upstream(
      collection([area({ objectid: 1 }, box(BAY_BOX))]),
    );

    const features = await dataset.load({
      fetchUpstream,
      signal: caller.signal,
    });

    assert.deepEqual(ids(features), [`${dataset.id}:1`]);
    assert.equal(calls.length, 1, dataset.id);
    const [{ path, params, options }] = calls;
    assert.equal(path, `${CADASTRE}/${layer}/FeatureServer/0/query`);
    assert.deepEqual(
      params,
      {
        where: '1=1',
        outFields,
        outSR: '4326',
        f: 'geojson',
        resultOffset: '0',
        resultRecordCount: '1000',
        // Outlines arrive already thinned to what a map can show.
        geometryPrecision: '4',
        orderByFields: 'objectid',
        maxAllowableOffset: '0.0003',
      },
      dataset.id,
    );
    assert.deepEqual(Object.keys(options).sort(), ['signal', 'timeoutMs']);
    assert.equal(options.signal, caller.signal);
    assert.equal(options.timeoutMs, 60_000);
  }
});

test('a Marine Cadastre layer is read page by page up to its cap', async () => {
  for (const { dataset, pages } of CADASTRE_LAYERS) {
    const { calls, fetchUpstream } = endless((number) =>
      area({ objectid: number }, box(BAY_BOX)),
    );

    const features = await dataset.load({ fetchUpstream });

    assert.deepEqual(offsets(calls), pages, dataset.id);
    assert.equal(features.length, pages.length * 1000, dataset.id);
    assert.equal(features[0].id, `${dataset.id}:1`);
    assert.equal(features.at(-1).id, `${dataset.id}:${pages.length * 1000}`);
  }
});

test('a routing measure becomes an outlined area named by its type and place', async () => {
  const features = await usRoutingMeasures.load(
    upstream(
      collection([
        area(
          {
            objectid: 12,
            routetype: 'Traffic Lane',
            location: 'Off San Francisco: Northern Approach',
            cfrsection: '33 CFR 167.401',
            citation: 'IMO COLREG.2/Circ.60',
          },
          box(BAY_BOX),
        ),
        area({ objectid: 13, routetype: 'Precautionary Area' }, box(BAY_BOX)),
        area(
          { objectid: 14, location: 'Gulf of the Farallones' },
          box(BAY_BOX),
        ),
      ]),
    ),
  );

  assert.deepEqual(ids(features), [
    'us-routing-measures:12',
    'us-routing-measures:13',
    'us-routing-measures:14',
  ]);
  assert.deepEqual(labelledInside(features[0], BAY_BOX), {
    id: 'us-routing-measures:12',
    kind: 'lane',
    name: 'Traffic Lane · Off San Francisco: Northern Approach',
    geometry: { type: 'areas', rings: [box(BAY_BOX)] },
    props: {
      type: 'Traffic Lane',
      location: 'Off San Francisco: Northern Approach',
      rule: '33 CFR 167.401',
      citation: 'IMO COLREG.2/Circ.60',
      country: 'United States',
    },
  });
  // Whichever of the two it has.
  assert.deepEqual(
    [features[1].kind, features[1].name, features[1].props],
    [
      'precautionary',
      'Precautionary Area',
      { type: 'Precautionary Area', country: 'United States' },
    ],
  );
  assert.deepEqual(
    [features[2].kind, features[2].name, features[2].props],
    [
      'other',
      'Gulf of the Farallones',
      { location: 'Gulf of the Farallones', country: 'United States' },
    ],
  );
});

test('an anchorage carries its rule and the date it took effect', async () => {
  const features = await usAnchorages.load(
    upstream(
      collection([
        area(
          {
            objectid: 7,
            anchoragename: 'Anchorage No. 9',
            anchoragetype: 'General Anchorage',
            codefederalregulations: '33 CFR 110.224',
            effectivedate: Date.UTC(1998, 5, 1),
            location: 'San Francisco Bay',
          },
          box(BAY_BOX),
        ),
        // Unnamed: the place stands in. The date may come as text.
        area(
          {
            objectid: 8,
            anchoragename: '  ',
            effectivedate: '2004-03-15T00:00:00Z',
            location: 'Carquinez Strait',
          },
          box(BAY_BOX),
        ),
        area({ objectid: 9, anchoragename: 'Anchorage 24' }, box(BAY_BOX)),
      ]),
    ),
  );

  assert.deepEqual(labelledInside(features[0], BAY_BOX), {
    id: 'us-anchorages:7',
    kind: 'anchorage',
    name: 'Anchorage No. 9',
    geometry: { type: 'areas', rings: [box(BAY_BOX)] },
    time: Date.UTC(1998, 5, 1),
    props: {
      type: 'General Anchorage',
      location: 'San Francisco Bay',
      rule: '33 CFR 110.224',
      country: 'United States',
    },
  });
  assert.deepEqual(
    [features[1].name, features[1].time, features[1].props],
    [
      'Carquinez Strait',
      Date.UTC(2004, 2, 15),
      { location: 'Carquinez Strait', country: 'United States' },
    ],
  );
  assert.equal(features[2].name, 'Anchorage 24');
  assert.equal('time' in features[2], false);
  assert.deepEqual(kinds(features), ['anchorage', 'anchorage', 'anchorage']);
});

test('an anchorage established before 1970 keeps its date', async () => {
  const [feature] = await usAnchorages.load(
    upstream(
      collection([
        area(
          {
            objectid: 7,
            anchoragename: 'Anchorage No. 9',
            effectivedate: Date.UTC(1967, 11, 12),
          },
          box(BAY_BOX),
        ),
      ]),
    ),
  );

  assert.equal(feature.time, Date.UTC(1967, 11, 12));
});

test('a pilot boarding area carries the station and its note', async () => {
  const note =
    'Pilots board inbound vessels near the sea buoy, eleven miles west of the Golden Gate.';
  const features = await usPilotBoarding.load(
    upstream(
      collection([
        area(
          {
            objectid: 3,
            stationname: 'San Francisco Bar pilot station',
            description: note,
          },
          box(BAY_BOX),
        ),
        area(
          {
            objectid: 4,
            stationname: 'Long note',
            description: 'Call ahead. '.repeat(40),
          },
          box(BAY_BOX),
        ),
      ]),
    ),
  );

  assert.deepEqual(labelledInside(features[0], BAY_BOX), {
    id: 'us-pilot-boarding:3',
    kind: 'pilot',
    name: 'San Francisco Bar pilot station',
    geometry: { type: 'areas', rings: [box(BAY_BOX)] },
    props: { note, country: 'United States' },
  });
  assert.equal(features[1].props.note.length, 320);
  assert.ok(features[1].props.note.endsWith('…'));
});

test('danger zones are told apart from restricted areas', async () => {
  const zone = (objectid, boundarytype) =>
    area(
      { objectid, boundaryname: `Area ${objectid}`, boundarytype },
      box(BAY_BOX),
    );
  const features = await usDangerZones.load(
    upstream(
      collection([
        area(
          {
            objectid: 21,
            boundaryname: 'San Pablo Bay restricted area',
            boundarytype: 'Restricted Area',
            agencyofuse: 'U.S. Navy',
            state: 'CA',
          },
          box(BAY_BOX),
        ),
        zone(22, 'Danger Zone'),
        zone(23, 'DANGER ZONE'),
        zone(24, 'Danger Zone and Restricted Area'),
        zone(25, 'Safety Zone'),
        zone(26, ''),
        zone(27, null),
      ]),
    ),
  );

  assert.deepEqual(labelledInside(features[0], BAY_BOX), {
    id: 'us-danger-zones:21',
    kind: 'restricted',
    name: 'San Pablo Bay restricted area',
    geometry: { type: 'areas', rings: [box(BAY_BOX)] },
    props: {
      use: 'Restricted Area',
      agency: 'U.S. Navy',
      country: 'United States',
      state: 'CA',
      source: 'NOAA Marine Cadastre',
    },
  });
  assert.deepEqual(kinds(features), [
    'restricted',
    'danger',
    'danger',
    'danger',
    'restricted',
    'restricted',
    'restricted',
  ]);
  assert.deepEqual(features[6].props, {
    country: 'United States',
    source: 'NOAA Marine Cadastre',
  });
});

test('outlines are thinned to what a map can show', async () => {
  const dense = circle(-122.45, 37.75, 0.05, 1000);
  const [west, south, east, north] = BAY_BOX;
  const [round, jittered, squares, modest] = await usAnchorages.load(
    upstream(
      collection([
        area({ objectid: 1 }, dense),
        // The second vertex is two ten-thousandths of a degree from the first.
        area({ objectid: 2 }, [
          [west, south],
          [west + 0.0002, south + 0.0002],
          [east, south],
          [east + 0.001, south + 0.001],
          [east, north],
          [west, north],
          [west, south],
        ]),
        // Every part of a multi-part area is drawn, by its outer ring.
        {
          type: 'Feature',
          properties: { objectid: 3 },
          geometry: {
            type: 'MultiPolygon',
            coordinates: [
              [box(BAY_BOX), box([-122.47, 37.73, -122.43, 37.77])],
              [box([-122.3, 37.9, -122.2, 38])],
            ],
          },
        },
        // An outline already inside the budget.
        area({ objectid: 4 }, circle(-122.45, 37.75, 0.05, 160)),
      ]),
    ),
  );

  const [ring] = round.geometry.rings;
  assert.equal(round.geometry.rings.length, 1);
  assert.ok(ring.length <= 160, `${ring.length} vertices`);
  assert.deepEqual(ring[0], [-122.4, 37.75]);
  assert.deepEqual(ring.at(-1), ring[0]);
  // Inside the budget nothing is thinned away.
  assert.equal(modest.geometry.rings[0].length, 160);

  assert.deepEqual(jittered.geometry.rings, [
    [
      [west, south],
      [east, south],
      [-122.399, 37.701],
      [east, north],
      [west, north],
      [west, south],
    ],
  ]);

  assert.deepEqual(squares.geometry, {
    type: 'areas',
    rings: [box(BAY_BOX), box([-122.3, 37.9, -122.2, 38])],
  });
});

test('rows that cannot be drawn are dropped, and a layer with none left fails the load', async () => {
  const undrawable = [
    { type: 'Feature', properties: { objectid: 30 }, geometry: null },
    { type: 'Feature', properties: { objectid: 31 } },
    area({ objectid: 32 }, [[-122.5, 37.7]]),
    area({ objectid: 33 }, []),
    point({ objectid: 34 }, -122.45, 37.75),
    area({ objectid: 35 }, [
      [-122.5, 95],
      [-122.4, 95],
      [-122.4, 96],
    ]),
  ];

  for (const { dataset } of CADASTRE_LAYERS) {
    const kept = await dataset.load(
      upstream(
        collection([...undrawable, area({ objectid: 36 }, box(BAY_BOX))]),
      ),
    );
    assert.deepEqual(ids(kept), [`${dataset.id}:36`]);

    for (const empty of [collection(undrawable), collection([])])
      await assert.rejects(
        dataset.load(upstream(empty)),
        { message: `${dataset.label}: no features` },
        dataset.id,
      );
  }
  await assert.rejects(usAnchorages.load(upstream(collection([]))), {
    message: 'US anchorage areas: no features',
  });
});

test('a Marine Cadastre read that fails or is refused fails the load', async () => {
  for (const { dataset } of CADASTRE_LAYERS) {
    const refused = Object.assign(new Error('HTTP 502'), { status: 502 });
    await assert.rejects(
      dataset.load(upstream(refused)),
      (error) => error === refused,
    );
    await assert.rejects(
      dataset.load(
        upstream({ error: { code: 500, message: 'Error performing query.' } }),
      ),
      { message: 'ArcGIS 500 Error performing query.' },
    );
  }
});

// ── Lifeboat stations ─────────────────────────────────────────────────────

const CALSHOT = point(
  {
    OBJECTID: 101,
    Station: 'Calshot',
    StationType: 'ILB',
    County: 'Hampshire',
    Region: 'South East',
    Country: 'England',
    ALBType: null,
    ILBType: 'B class',
    URL: 'https://rnli.org/find-my-nearest/lifeboat-stations/calshot-lifeboat-station',
  },
  -1.3077,
  50.8195,
);

test('lifeboat station types map to the layer kinds', () => {
  for (const [type, kind] of [
    ['ALB', 'all-weather'],
    ['ILB', 'inshore'],
    // A station with both is shown by its larger boat.
    ['ALB/ILB', 'all-weather'],
    ['ILB/ALB', 'all-weather'],
    ['alb', 'all-weather'],
    [' ilb ', 'inshore'],
    ['Hovercraft', 'other'],
    ['', 'other'],
    [null, 'other'],
    [undefined, 'other'],
  ])
    assert.equal(lifeboatKind(type), kind, String(type));
});

test('the RNLI layer is read whole from its open data service', async () => {
  const caller = new AbortController();
  const { calls, fetchUpstream } = upstream(collection([CALSHOT]));

  await rnliStations.load({ fetchUpstream, signal: caller.signal });

  assert.equal(calls.length, 1);
  const [{ url, path, params, options }] = calls;
  assert.equal(path, `${RNLI_LAYER}/query`);
  assert.equal(new URL(url).hostname, 'services1.arcgis.com');
  assert.deepEqual(params, {
    where: '1=1',
    outFields:
      'OBJECTID,Station,StationType,County,Region,Country,ALBType,ILBType,URL',
    outSR: '4326',
    f: 'geojson',
    resultOffset: '0',
    resultRecordCount: '1000',
    geometryPrecision: '5',
  });
  // No deadline of its own: the store's default applies.
  assert.deepEqual(Object.keys(options), ['signal']);
  assert.equal(options.signal, caller.signal);

  // A service that always has more is read two pages deep, no further.
  const paged = endless((number) =>
    point({ OBJECTID: number, Station: 'Cowes' }, -1.29, 50.76),
  );
  const stations = await rnliStations.load(paged);
  assert.deepEqual(offsets(paged.calls), ['0', '1000']);
  assert.equal(stations.length, 2000);
  assert.equal(stations.at(-1).id, 'rnli:2000');
});

test('a lifeboat station becomes a feature with its boats', async () => {
  const features = await rnliStations.load(
    upstream(
      collection([
        CALSHOT,
        point(
          {
            OBJECTID: 102,
            Station: ' Yarmouth ',
            StationType: 'ALB',
            County: 'Isle of Wight',
            Region: 'South East',
            Country: 'England',
            ALBType: 'Severn',
            ILBType: '',
            URL: null,
          },
          -1.500004,
          50.706096,
        ),
        point(
          {
            OBJECTID: 103,
            Station: 'Bembridge',
            StationType: 'ALB/ILB',
            ALBType: 'Tamar',
            ILBType: 'D class',
          },
          -1.07,
          50.69,
        ),
      ]),
    ),
  );

  assert.deepEqual(features, [
    {
      id: 'rnli:101',
      kind: 'inshore',
      name: 'Calshot lifeboat station',
      lat: 50.8195,
      lon: -1.3077,
      url: 'https://rnli.org/find-my-nearest/lifeboat-stations/calshot-lifeboat-station',
      props: {
        inshoreBoat: 'B class',
        county: 'Hampshire',
        region: 'South East',
        operator: 'RNLI',
      },
    },
    {
      id: 'rnli:102',
      kind: 'all-weather',
      name: 'Yarmouth lifeboat station',
      lat: 50.7061,
      lon: -1.5,
      props: {
        allWeatherBoat: 'Severn',
        county: 'Isle of Wight',
        region: 'South East',
        operator: 'RNLI',
      },
    },
    {
      id: 'rnli:103',
      kind: 'all-weather',
      name: 'Bembridge lifeboat station',
      lat: 50.69,
      lon: -1.07,
      props: {
        allWeatherBoat: 'Tamar',
        inshoreBoat: 'D class',
        operator: 'RNLI',
      },
    },
  ]);
});

test('only an https station page is linked', async () => {
  const station = (OBJECTID, URL) =>
    point({ OBJECTID, Station: 'Lymington', URL }, -1.53, 50.75);
  const features = await rnliStations.load(
    upstream(
      collection([
        station(
          1,
          'https://rnli.org/find-my-nearest/lifeboat-stations/lymington',
        ),
        station(
          2,
          'http://rnli.org/find-my-nearest/lifeboat-stations/lymington',
        ),
        station(3, '/find-my-nearest/lifeboat-stations/lymington'),
        station(4, 'javascript:alert(1)'),
        station(5, ''),
        station(6, null),
      ]),
    ),
  );

  assert.deepEqual(
    features.map((feature) => feature.url),
    [
      'https://rnli.org/find-my-nearest/lifeboat-stations/lymington',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ],
  );
});

test('stations without a position are dropped, and no stations fails the load', async () => {
  const unplaced = [
    { type: 'Feature', properties: { OBJECTID: 1, Station: 'Cowes' } },
    {
      type: 'Feature',
      properties: { OBJECTID: 2, Station: 'Cowes' },
      geometry: null,
    },
    point({ OBJECTID: 3, Station: 'Cowes' }, null, null),
    point({ OBJECTID: 4, Station: 'Cowes' }, -1.29, 95),
  ];

  assert.deepEqual(
    ids(await rnliStations.load(upstream(collection([...unplaced, CALSHOT])))),
    ['rnli:101'],
  );
  for (const empty of [collection(unplaced), collection([])])
    await assert.rejects(rnliStations.load(upstream(empty)), {
      message: 'RNLI: no stations',
    });

  const refused = Object.assign(new Error('HTTP 500'), { status: 500 });
  await assert.rejects(
    rnliStations.load(upstream(refused)),
    (error) => error === refused,
  );
  await assert.rejects(
    rnliStations.load(
      upstream({ error: { code: 498, message: 'Invalid token.' } }),
    ),
    { message: 'ArcGIS 498 Invalid token.' },
  );
});

// ── Dataset descriptors ───────────────────────────────────────────────────

test('each navigation dataset names itself, its source and its cadence', () => {
  const whole = [
    usRoutingMeasures,
    usAnchorages,
    usPilotBoarding,
    usDangerZones,
    rnliStations,
  ];
  const datasets = [usAidsToNavigation, ...whole];

  assert.deepEqual(
    datasets.map((dataset) => [dataset.id, dataset.label]),
    [
      ['us-aids-to-navigation', 'US aids to navigation'],
      ['us-routing-measures', 'US vessel routing measures'],
      ['us-anchorages', 'US anchorage areas'],
      ['us-pilot-boarding', 'US pilot boarding areas'],
      ['us-danger-zones', 'US danger zones and restricted areas'],
      ['rnli-lifeboat-stations', 'RNLI lifeboat stations'],
    ],
  );
  assert.equal(new Set(datasets.map((dataset) => dataset.id)).size, 6);
  for (const dataset of datasets) {
    assert.equal(typeof dataset.attribution, 'string', dataset.id);
    assert.ok(dataset.attribution.trim(), dataset.id);
    assert.ok(
      Number.isFinite(dataset.refreshMs) && dataset.refreshMs > 0,
      dataset.id,
    );
    assert.ok(dataset.staleMaxMs > dataset.refreshMs, dataset.id);
    assert.equal(dataset.enabled, undefined, dataset.id);
    assert.equal(typeof dataset.load, 'function', dataset.id);
  }

  // The light list is asked for one view at a time and kept in memory only.
  assert.equal(typeof usAidsToNavigation.query, 'function');
  assert.equal(usAidsToNavigation.maxEntries, 32);
  assert.equal(usAidsToNavigation.persist, undefined);
  assert.match(usAidsToNavigation.attribution, /Coast Guard Light List/);
  assert.match(usAidsToNavigation.attribution, /Marine Cadastre/);

  // The rest are whole answers kept on disk between runs.
  for (const dataset of whole) {
    assert.equal(dataset.query, undefined, dataset.id);
    assert.equal(dataset.persist, true, dataset.id);
  }
  for (const { dataset } of CADASTRE_LAYERS)
    assert.match(dataset.attribution, /NOAA.*Marine Cadastre/, dataset.id);
  assert.match(rnliStations.attribution, /RNLI/);
});

test('through the store, the light list answers one view at a time', async () => {
  const requests = [];
  const store = createMarineStore({
    datasets: [usAidsToNavigation],
    persist: false,
    now: () => NOW,
    warn: () => {},
    fetchImpl: async (url) => {
      requests.push(new URL(url));
      return Response.json(collection([ALCATRAZ]));
    },
  });

  // A request with no view, or one too wide, is refused before anything is asked.
  await assert.rejects(store.get('us-aids-to-navigation'), {
    code: 'bbox_required',
    status: 400,
  });
  await assert.rejects(
    store.get('us-aids-to-navigation', view('-130,30,-120,40')),
    { code: 'bbox_too_large', status: 400 },
  );
  assert.equal(requests.length, 0);

  const answer = await store.get('us-aids-to-navigation', view(BAY_VIEW));
  assert.equal(answer.ok, true);
  assert.equal(answer.fetchedAt, NOW);
  assert.equal(answer.attribution, usAidsToNavigation.attribution);
  assert.deepEqual(ids(answer.features), ['us-aton:1']);
  assert.equal(answer.meta, null);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].hostname, 'coast.noaa.gov');
  assert.equal(requests[0].searchParams.get('geometry'), BAY_VIEW);

  // The same view again is answered from memory; another view is asked for.
  await store.get('us-aids-to-navigation', view('-123.0,37.50,-122.0,38.0'));
  assert.equal(requests.length, 1);
  await store.get('us-aids-to-navigation', view('-122,37.5,-121,38'));
  assert.equal(requests.length, 2);
  assert.equal(requests[1].searchParams.get('geometry'), '-122,37.5,-121,38');
});
