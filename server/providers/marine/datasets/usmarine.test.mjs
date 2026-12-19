import assert from 'node:assert/strict';
import test from 'node:test';
import { createMarineStore } from '../store.js';
import {
  aidFault,
  alertSummary,
  listeningTime,
  marineHazardFeatures,
  marineHazardKind,
  noticeFeatures,
  noticeFiles,
  noticeText,
  nwsAlert,
  nwsMarineHazards,
  uscgLocalNotices,
  whaleListening,
  whaleSeasonalAreas,
  whaleSlowZones,
  whaleZoneExpiry,
} from './usmarine.js';

const NOW = Date.UTC(2026, 11, 18, 12);
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

const WWA =
  'https://mapservices.weather.noaa.gov/eventdriven/rest/services/WWA/watch_warn_adv/MapServer';
const NWS_ALERTS = 'https://api.weather.gov/alerts/';
const FISHERIES =
  'https://services2.arcgis.com/C8EMgrsFcRFL6LrL/arcgis/rest/services';
const WHALE_PAGE =
  'https://www.fisheries.noaa.gov/national/endangered-species-conservation/reducing-vessel-strikes-north-atlantic-right-whales';
const NAVCEN = 'https://navcen.uscg.gov/sites/default/files/msi/';
const NAVCEN_PAGE = 'https://www.navcen.uscg.gov/msi';

// Public example waters: west, south, east, north.
const CAPE_COD_BAY = [-70.6, 41.75, -70.1, 42.05];
const CHESAPEAKE_BAY = [-76.4, 37, -76, 38];
const GULF_OF_ALASKA_WEST = [-150, 57, -147, 59];
const GULF_OF_ALASKA_EAST = [-147, 57, -144, 59];
const GULF_OF_ALASKA = [-150, 57, -144, 59];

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
const ids = (features) => features.map((feature) => feature.id);
const kinds = (features) => features.map((feature) => feature.kind);
const offsets = (calls) => calls.map((call) => call.params.resultOffset);

/**
 * An outlined feature without its label point, once that point has been
 * checked to sit inside `[west, south, east, north]`.
 */
function labelledInside(feature, [west, south, east, north]) {
  const { lat, lon, ...rest } = feature;
  assert.ok(
    lon >= west && lon <= east && lat >= south && lat <= north,
    `${feature.id}: label point ${lat}, ${lon} sits with its outline`,
  );
  return rest;
}

// ── Marine weather hazards: kinds ─────────────────────────────────────────

test('VTEC phenomenon codes map to the layer kinds', () => {
  for (const [code, kind] of [
    ['HF', 'hurricane-wind'],
    ['SR', 'storm'],
    ['GL', 'gale'],
    ['SC', 'small-craft'],
    ['SW', 'small-craft'],
    ['RB', 'small-craft'],
    ['SI', 'small-craft'],
    ['BW', 'small-craft'],
    ['SE', 'seas'],
    ['SU', 'seas'],
    ['RP', 'seas'],
    ['BH', 'seas'],
    ['TR', 'tropical'],
    ['HU', 'tropical'],
    ['TY', 'tropical'],
    ['SS', 'tropical'],
    ['TS', 'tsunami'],
    ['CF', 'coastal-flood'],
    ['LS', 'coastal-flood'],
    ['LO', 'coastal-flood'],
    ['UP', 'visibility'],
    ['MF', 'visibility'],
    ['MS', 'visibility'],
    ['MH', 'visibility'],
    ['MA', 'special'],
    // However the code is cased or padded.
    ['gl', 'gale'],
    [' Ma ', 'special'],
    // Hazards that are not a mariner's: tornado, winter storm, flash flood.
    ['TO', 'other'],
    ['WS', 'other'],
    ['FF', 'other'],
    ['GALE', 'other'],
    ['', 'other'],
    [null, 'other'],
    [undefined, 'other'],
    [7, 'other'],
    // Not a code just because an object happens to have the property.
    ['constructor', 'other'],
    ['toString', 'other'],
  ])
    assert.equal(marineHazardKind(code), kind, String(code));
});

// ── Marine weather hazards: zones into alerts ─────────────────────────────

const CAP_GALE =
  'urn:oid:2.49.0.1.840.0.0123456789abcdef0123456789abcdef01234567.001.1';
const CAP_SQUALL =
  'urn:oid:2.49.0.1.840.0.89abcdef0123456789abcdef0123456789abcdef.001.1';
const GALE = {
  prod_type: 'Gale Warning',
  phenom: 'GL',
  sig: 'W',
  wfo: 'AFC',
  onset: '2026-12-18T15:00:00+00:00',
  ends: '2026-12-19T12:00:00+00:00',
  expiration: '2026-12-19T03:00:00+00:00',
  issuance: '2026-12-18T12:15:00+00:00',
  url: `${NWS_ALERTS}${CAP_GALE}`,
  cap_id: CAP_GALE,
};
const SQUALL = {
  prod_type: 'Special Marine Warning',
  phenom: 'MA',
  sig: 'W',
  wfo: 'AKQ',
  onset: '2026-12-18T11:40:00+00:00',
  ends: '2026-12-18T12:45:00+00:00',
  expiration: '2026-12-18T12:45:00+00:00',
  issuance: '2026-12-18T11:40:00+00:00',
  url: `${NWS_ALERTS}${CAP_SQUALL}`,
  cap_id: CAP_SQUALL,
};
/** The one feature a single zone of the gale warning becomes. */
const hazard = (overrides, geometry) =>
  marineHazardFeatures([
    [
      {
        type: 'Feature',
        properties: { ...GALE, ...overrides },
        geometry: geometry ?? {
          type: 'Polygon',
          coordinates: [box(GULF_OF_ALASKA_WEST)],
        },
      },
    ],
  ])[0];

test('the zones of one alert are gathered into one feature with every outline', () => {
  const features = marineHazardFeatures([
    [],
    [
      area(GALE, box(GULF_OF_ALASKA_WEST)),
      area(SQUALL, box(CHESAPEAKE_BAY)),
      // The second zone repeats the alert; only its outline is new.
      area({ ...GALE, wfo: 'AJK' }, box(GULF_OF_ALASKA_EAST)),
    ],
  ]);

  assert.equal(features.length, 2);
  assert.deepEqual(labelledInside(features[0], GULF_OF_ALASKA), {
    id: `nws:${CAP_GALE}:GLW`,
    kind: 'gale',
    name: 'Gale Warning',
    geometry: {
      type: 'areas',
      rings: [box(GULF_OF_ALASKA_WEST), box(GULF_OF_ALASKA_EAST)],
    },
    time: Date.UTC(2026, 11, 18, 12, 15),
    url: `${NWS_ALERTS}${CAP_GALE}`,
    props: {
      level: 'Warning',
      onset: Date.UTC(2026, 11, 18, 15),
      ends: Date.UTC(2026, 11, 19, 12),
      office: 'AFC',
      alertId: CAP_GALE,
      zones: 2,
    },
  });
  assert.deepEqual(labelledInside(features[1], CHESAPEAKE_BAY), {
    id: `nws:${CAP_SQUALL}:MAW`,
    kind: 'special',
    name: 'Special Marine Warning',
    geometry: { type: 'areas', rings: [box(CHESAPEAKE_BAY)] },
    time: Date.UTC(2026, 11, 18, 11, 40),
    url: `${NWS_ALERTS}${CAP_SQUALL}`,
    props: {
      level: 'Warning',
      onset: Date.UTC(2026, 11, 18, 11, 40),
      ends: Date.UTC(2026, 11, 18, 12, 45),
      office: 'AKQ',
      alertId: CAP_SQUALL,
      zones: 1,
    },
  });
});

test('one alert that carries two hazards is two features', () => {
  const seas = {
    ...GALE,
    prod_type: 'Hazardous Seas Warning',
    phenom: 'SE',
  };
  const watch = { ...GALE, prod_type: 'Gale Watch', sig: 'A' };
  const features = marineHazardFeatures([
    [
      area(GALE, box(GULF_OF_ALASKA_WEST)),
      area(seas, box(GULF_OF_ALASKA_WEST)),
      area(watch, box(GULF_OF_ALASKA_EAST)),
      area(seas, box(GULF_OF_ALASKA_EAST)),
    ],
  ]);

  assert.deepEqual(
    features.map(({ id, kind, name, props }) => [id, kind, name, props.zones]),
    [
      [`nws:${CAP_GALE}:GLW`, 'gale', 'Gale Warning', 1],
      [`nws:${CAP_GALE}:SEW`, 'seas', 'Hazardous Seas Warning', 2],
      [`nws:${CAP_GALE}:GLA`, 'gale', 'Gale Watch', 1],
    ],
  );
  // Every feature still names the alert its wording is fetched by.
  for (const feature of features) assert.equal(feature.props.alertId, CAP_GALE);
});

test('the significance letter is spelled out as the level of the alert', () => {
  for (const [sig, level] of [
    ['W', 'Warning'],
    ['A', 'Watch'],
    ['Y', 'Advisory'],
    ['S', 'Statement'],
    [' W ', 'Warning'],
  ]) {
    const feature = hazard({ sig });
    assert.equal(feature.props.level, level, sig);
    assert.equal(feature.id, `nws:${CAP_GALE}:GL${sig.trim()}`);
  }
  for (const sig of ['F', 'O', 'w', '', null, undefined])
    assert.equal('level' in hazard({ sig }).props, false, String(sig));
});

test('a hazard ends when it says it ends, else when its bulletin lapses', () => {
  const ends = (overrides) => hazard(overrides).props.ends;
  const lapses = Date.UTC(2026, 11, 19, 3);

  // The bulletin often lapses hours before the hazard does.
  assert.equal(ends({}), Date.UTC(2026, 11, 19, 12));
  assert.equal(
    ends({ ends: ' 2026-12-20T00:00:00+00:00 ' }),
    Date.UTC(2026, 11, 20),
  );
  // A hazard with no end of its own arrives as a blank string.
  for (const blank of [' ', '', '   ', null, undefined, 'Until further notice'])
    assert.equal(ends({ ends: blank }), lapses, JSON.stringify(blank));
  assert.equal(ends({ ends: ' ', expiration: null }), undefined);

  const { props, time } = hazard({ onset: '', issuance: null });
  assert.equal('onset' in props, false);
  assert.equal(time, undefined);
});

test('only marine hazards of a real alert with an outline are kept', () => {
  const polygon = { type: 'Polygon', coordinates: [box(CAPE_COD_BAY)] };

  for (const overrides of [
    // Not a mariner's hazard.
    { phenom: 'TO' },
    { phenom: 'WS' },
    { phenom: '' },
    { phenom: null },
    { phenom: 'constructor' },
    // Not an alert the wording can be fetched for.
    { cap_id: null },
    { cap_id: '' },
    { cap_id: 'NWS-IDP-PROD-4321-1234' },
    { cap_id: 'urn:oid:1.2' },
    { cap_id: `${NWS_ALERTS}${CAP_GALE}` },
    { cap_id: `${CAP_GALE}/../../zones` },
    { cap_id: `${CAP_GALE}?x=1` },
  ])
    assert.equal(
      hazard(overrides, polygon),
      undefined,
      JSON.stringify(overrides),
    );

  for (const geometry of [
    null,
    { type: 'Point', coordinates: [-70.3, 41.9] },
    {
      type: 'LineString',
      coordinates: [
        [-70.6, 41.75],
        [-70.1, 42.05],
      ],
    },
    { type: 'Polygon', coordinates: [] },
    { type: 'Polygon', coordinates: [[[-70.6, 41.75]]] },
    { type: 'MultiPolygon', coordinates: [] },
  ])
    assert.deepEqual(
      marineHazardFeatures([[{ type: 'Feature', properties: GALE, geometry }]]),
      [],
      JSON.stringify(geometry),
    );

  assert.deepEqual(
    marineHazardFeatures([[null, undefined, 7, 'row', {}, { properties: {} }]]),
    [],
  );
  assert.deepEqual(marineHazardFeatures([]), []);
  assert.deepEqual(marineHazardFeatures([[], []]), []);
});

test('codes and ids are read however the service cases or pads them', () => {
  const [feature, ...rest] = marineHazardFeatures([
    [
      area({ ...GALE, phenom: 'gl' }, box(GULF_OF_ALASKA_WEST)),
      area(
        { ...GALE, phenom: ' GL ', cap_id: ` ${CAP_GALE} ` },
        box(GULF_OF_ALASKA_EAST),
      ),
    ],
  ]);

  assert.deepEqual(rest, []);
  assert.equal(feature.id, `nws:${CAP_GALE}:GLW`);
  assert.equal(feature.kind, 'gale');
  assert.equal(feature.props.alertId, CAP_GALE);
  assert.equal(feature.props.zones, 2);
});

test('a zone of several parts gives every part, by its outer ring', () => {
  const island = box([-70.5, 41.8, -70.4, 41.9]);
  const feature = hazard(
    {},
    {
      type: 'MultiPolygon',
      coordinates: [
        // An outer ring with a hole in it, then a second part.
        [box(CAPE_COD_BAY), island],
        [box(CHESAPEAKE_BAY)],
      ],
    },
  );

  assert.deepEqual(feature.geometry, {
    type: 'areas',
    rings: [box(CAPE_COD_BAY), box(CHESAPEAKE_BAY)],
  });
  assert.equal(feature.props.zones, 1);
});

test('only a link to the alert on api.weather.gov is kept', () => {
  assert.equal(hazard({}).url, `${NWS_ALERTS}${CAP_GALE}`);
  for (const url of [
    null,
    undefined,
    '',
    `http://api.weather.gov/alerts/${CAP_GALE}`,
    `https://api.weather.gov.example.test/alerts/${CAP_GALE}`,
    `https://alerts.example.test/alerts/${CAP_GALE}`,
    'https://api.weather.gov/zones/forecast/PKZ120',
    `javascript:fetch('${NWS_ALERTS}${CAP_GALE}')`,
    42,
  ])
    assert.equal('url' in hazard({ url }), false, String(url));
});

test('a hazard without a product name is still drawn, by its kind', () => {
  const feature = hazard({ prod_type: null, wfo: '' });

  assert.equal(feature.name, null);
  assert.equal(feature.kind, 'gale');
  assert.equal('office' in feature.props, false);
  assert.equal(hazard({ prod_type: ' Gale  Warning ' }).name, 'Gale Warning');
});

// ── Marine weather hazards: the load ──────────────────────────────────────

const MARINE_WHERE =
  "phenom IN ('HF','SR','GL','SC','SW','RB','SI','BW','SE','SU','RP','BH','TR','HU','TY','SS','TS','CF','LS','LO','UP','MF','MS','MH','MA')";
const isZoned = (call) => call.path === `${WWA}/1/query`;

test('hazards are asked for from both layers of the warnings map, marine codes only', async () => {
  const caller = new AbortController();
  const { calls, fetchUpstream } = upstream((call) =>
    isZoned(call)
      ? collection([
          area(GALE, box(GULF_OF_ALASKA_WEST)),
          area(GALE, box(GULF_OF_ALASKA_EAST)),
        ])
      : collection([area(SQUALL, box(CHESAPEAKE_BAY))]),
  );

  const answer = await nwsMarineHazards.load({
    fetchUpstream,
    signal: caller.signal,
  });

  assert.equal(answer.partial, false);
  // The short-fuse warnings come first.
  assert.deepEqual(ids(answer.features), [
    `nws:${CAP_SQUALL}:MAW`,
    `nws:${CAP_GALE}:GLW`,
  ]);
  assert.equal(answer.features[1].props.zones, 2);

  assert.deepEqual(calls.map((call) => call.path).sort(), [
    `${WWA}/0/query`,
    `${WWA}/1/query`,
  ]);
  const shared = {
    where: MARINE_WHERE,
    outFields:
      'prod_type,phenom,sig,wfo,onset,ends,expiration,issuance,url,cap_id',
    outSR: '4326',
    f: 'geojson',
    resultOffset: '0',
    resultRecordCount: '2000',
    geometryPrecision: '3',
    orderByFields: 'objectid',
  };
  for (const call of calls) {
    assert.equal(new URL(call.url).hostname, 'mapservices.weather.noaa.gov');
    // Forecast zones follow the coast far more finely than a map needs.
    assert.deepEqual(
      call.params,
      isZoned(call) ? { ...shared, maxAllowableOffset: '0.02' } : shared,
      call.path,
    );
    // The filter travels encoded: no bare quote, comma or parenthesis.
    assert.ok(
      call.url.includes('where=phenom+IN+%28%27HF%27%2C%27SR%27%2C%27GL%27'),
    );
    assert.deepEqual(Object.keys(call.options), ['signal']);
    assert.equal(call.options.signal, caller.signal);
  }
});

test('either warnings layer failing leaves the other; both failing is a failed load', async () => {
  const zones = collection([area(GALE, box(GULF_OF_ALASKA_WEST))]);
  const squalls = collection([area(SQUALL, box(CHESAPEAKE_BAY))]);
  const down = Object.assign(new Error('HTTP 503'), { status: 503 });
  const refused = { error: { code: 400, message: 'Invalid query' } };

  for (const failure of [down, refused]) {
    const answer = await nwsMarineHazards.load(
      upstream((call) => (isZoned(call) ? zones : failure)),
    );
    assert.deepEqual(ids(answer.features), [`nws:${CAP_GALE}:GLW`]);
    assert.equal(answer.partial, true);
    // The squall warnings in hand are the silent layer's; the gale's is not.
    assert.equal(answer.keep({ kind: 'special' }), true);
    assert.equal(answer.keep({ kind: 'gale' }), false);

    const other = await nwsMarineHazards.load(
      upstream((call) => (isZoned(call) ? failure : squalls)),
    );
    assert.deepEqual(ids(other.features), [`nws:${CAP_SQUALL}:MAW`]);
    assert.equal(other.partial, true);
    assert.equal(other.keep({ kind: 'gale' }), true);
    assert.equal(other.keep({ kind: 'special' }), false);
  }

  await assert.rejects(nwsMarineHazards.load(upstream(refused)), {
    message: 'ArcGIS 400 Invalid query',
  });
  await assert.rejects(nwsMarineHazards.load(upstream(down)), {
    message: 'HTTP 503',
  });
});

test('calm waters everywhere is an answer; no list of hazards is not', async () => {
  assert.deepEqual(await nwsMarineHazards.load(upstream(collection([]))), {
    features: [],
    partial: false,
  });
  for (const answer of [{}, null])
    await assert.rejects(nwsMarineHazards.load(upstream(answer)), {
      message: 'ArcGIS answered without a feature list',
    });
});

test('a busy day is read page by page from each layer, up to eight thousand zones', async () => {
  // A full page, of which one row can be drawn.
  const { calls, fetchUpstream } = upstream((call) =>
    collection(
      [
        area(
          isZoned(call) ? GALE : SQUALL,
          box(isZoned(call) ? GULF_OF_ALASKA_WEST : CHESAPEAKE_BAY),
        ),
        ...Array.from({ length: 1999 }, () => ({
          type: 'Feature',
          properties: {},
          geometry: null,
        })),
      ],
      { exceededTransferLimit: true },
    ),
  );

  const { features } = await nwsMarineHazards.load({ fetchUpstream });

  for (const layer of [0, 1])
    assert.deepEqual(
      offsets(calls.filter((call) => call.path === `${WWA}/${layer}/query`)),
      ['0', '2000', '4000', '6000'],
      `layer ${layer}`,
    );
  assert.deepEqual(
    features.map((feature) => [feature.kind, feature.props.zones]),
    [
      ['special', 4],
      ['gale', 4],
    ],
  );
});

// ── Alert wording ─────────────────────────────────────────────────────────

test("an alert is summed up by its WHAT paragraph, in the forecaster's words", () => {
  assert.equal(
    alertSummary(
      [
        '...GALE WARNING REMAINS IN EFFECT UNTIL 7 AM EST SATURDAY...',
        '',
        '* WHAT...North winds 25 to 35 kt with gusts up to 45 kt and',
        'seas 10 to 15 feet.',
        '',
        '* WHERE...Cape Cod Bay.',
        '',
        '* WHEN...Until 7 AM EST Saturday.',
      ].join('\n'),
    ),
    'North winds 25 to 35 kt with gusts up to 45 kt and seas 10 to 15 feet.',
  );
  // Bullets that follow one another without a blank line.
  assert.equal(
    alertSummary(
      '* WHAT...Seas 8 to 11 ft.\n* WHERE...Chesapeake Bay.\n* WHEN...Until 6 PM.',
    ),
    'Seas 8 to 11 ft.',
  );
  // The last paragraph of the bulletin, Windows line ends, any casing.
  assert.equal(
    alertSummary(
      '* WHERE...Cape Cod Bay.\n\n* WHAT...Dense fog, 1 NM or less.',
    ),
    'Dense fog, 1 NM or less.',
  );
  assert.equal(
    alertSummary('* WHAT...Seas 8 ft.\r\n\r\n* WHERE...Gulf of Alaska.\r\n'),
    'Seas 8 ft.',
  );
  assert.equal(
    alertSummary('*What...Freezing spray.\n\n*Where...'),
    'Freezing spray.',
  );
});

test('a marine forecast is summed up by its first two periods', () => {
  const forecast = [
    'PKZ120-190300-',
    'Gulf of Alaska offshore waters north of 57N',
    '...STORM WARNING...',
    '',
    '.TONIGHT...NW wind 40 kt. Seas 18 ft.',
    '.SAT...W wind 30 kt becoming SW',
    '25 kt in the afternoon. Seas 15 ft.',
    '.SAT NIGHT...S wind 20 kt. Seas 11 ft.',
    '.SUN...S wind 15 kt. Seas 8 ft.',
  ].join('\n');

  assert.equal(
    alertSummary(forecast),
    'Tonight: NW wind 40 kt. Seas 18 ft. Sat: W wind 30 kt becoming SW 25 kt in the afternoon. Seas 15 ft.',
  );
  assert.equal(
    alertSummary(forecast.replaceAll('\n', '\r\n')),
    alertSummary(forecast),
  );
  assert.equal(
    alertSummary('.REST OF TODAY...E wind 15 kt.\nSeas 4 ft.'),
    'Rest of today: E wind 15 kt. Seas 4 ft.',
  );
  // A period's words stop at the first blank line.
  assert.equal(
    alertSummary(
      [
        '.TODAY...E wind 15 kt.',
        'Seas 4 ft.',
        '',
        'Mariners should check the latest forecast.',
        '.TONIGHT...',
        'E wind 10 kt.',
      ].join('\n'),
    ),
    'Today: E wind 15 kt. Seas 4 ft. Tonight: E wind 10 kt.',
  );
  // The WHAT paragraph wins when a bulletin has both.
  assert.equal(
    alertSummary('.TONIGHT...NW wind 40 kt.\n\n* WHAT...Storm force winds.'),
    'Storm force winds.',
  );
});

test('a bulletin with neither is summed up by its opening words', () => {
  assert.equal(
    alertSummary(
      'Ice accretion is possible on vessels\nnorth of the Barren Islands.\n\nMariners should use caution.',
    ),
    'Ice accretion is possible on vessels north of the Barren Islands. Mariners should use caution.',
  );
  // A headline in dots is not a forecast period.
  assert.equal(
    alertSummary('...GALE WARNING IN EFFECT...'),
    '...GALE WARNING IN EFFECT...',
  );
  for (const none of [null, undefined, '', '  \n '])
    assert.equal(alertSummary(none), null);
});

test('a summary is capped at 220 characters', () => {
  const long = 'Seas 20 ft and building. '.repeat(20);

  for (const text of [
    `* WHAT...${long}\n\n* WHERE...Gulf of Alaska.`,
    `.TONIGHT...${long}`,
    long,
  ]) {
    const summary = alertSummary(text);
    assert.equal(summary.length, 220);
    assert.ok(summary.endsWith('…'));
  }
});

// ── One alert's wording ───────────────────────────────────────────────────

const ask = (fields) => nwsAlert.query(new URLSearchParams(fields));
const AT = { lat: '58.5', lon: '-147.25' };
const ALERT = {
  type: 'Feature',
  geometry: null,
  properties: {
    id: CAP_GALE,
    event: 'Gale Warning',
    sent: '2026-12-18T03:15:00-09:00',
    severity: 'Moderate',
    senderName: 'NWS Anchorage AK',
    areaDesc: 'Cape Suckling to Gravel Point out to 15 NM;Barren Islands East',
    description:
      '...GALE WARNING IN EFFECT...\n\n* WHAT...North winds 35 kt. Seas 14 ft.\n\n* WHERE...Gulf of Alaska.',
  },
};

test('an alert is asked for by its id and the place its hazard was selected', () => {
  assert.deepEqual(ask({ id: CAP_GALE, ...AT }), {
    key: CAP_GALE,
    id: CAP_GALE,
    lat: 58.5,
    lon: -147.25,
  });
  assert.deepEqual(ask({ id: `  ${CAP_GALE} `, lat: '0', lon: '0' }), {
    key: CAP_GALE,
    id: CAP_GALE,
    lat: 0,
    lon: 0,
  });
  // The shortest and the longest ids the pattern allows.
  for (const id of [
    'urn:oid:1.2.3.45',
    `urn:oid:${'1'.repeat(110)}`,
    'URN:OID:2.49.0.1.840.0.ABCDEF',
  ])
    assert.equal(ask({ id, ...AT }).key, id);
});

test('an id that is not an alert id is refused before anything is asked', () => {
  for (const id of [
    undefined,
    '',
    '   ',
    'NWS-IDP-PROD-4321-1234',
    'oid:2.49.0.1.840.0.abcdef',
    'urn:oid:1.2',
    `urn:oid:${'1'.repeat(111)}`,
    `${CAP_GALE}/../../zones`,
    `${CAP_GALE}?active=1`,
    `${CAP_GALE}#x`,
    'urn:oid:2.49.0.1 840.0.abc',
    `${NWS_ALERTS}${CAP_GALE}`,
  ])
    assert.throws(
      () => ask(id === undefined ? AT : { id, ...AT }),
      {
        message: 'invalid_alert',
        code: 'invalid_alert',
        status: 400,
        queryError: true,
      },
      String(id),
    );
  // The id is judged first.
  assert.throws(() => ask({ id: 'nope' }), { code: 'invalid_alert' });
});

test('an alert asked for without a real position is refused', () => {
  for (const position of [
    {},
    { lat: '58.5' },
    { lon: '-147.25' },
    { lat: '', lon: '' },
    { lat: 'north', lon: '-147.25' },
    { lat: '58.5', lon: 'west' },
    { lat: '91', lon: '-147.25' },
    { lat: '-90.5', lon: '-147.25' },
    { lat: 'Infinity', lon: '0' },
  ])
    assert.throws(
      () => ask({ id: CAP_GALE, ...position }),
      {
        message: 'invalid_position',
        code: 'invalid_position',
        status: 400,
        queryError: true,
      },
      JSON.stringify(position),
    );

  // The poles and the date line are positions like any other.
  assert.equal(ask({ id: CAP_GALE, lat: '90', lon: '180' }).lat, 90);
  assert.equal(ask({ id: CAP_GALE, lat: '-90', lon: '-180' }).lon, -180);
});

test('the alert is read from api.weather.gov as GeoJSON, its id encoded', async () => {
  const caller = new AbortController();
  const { calls, fetchUpstream } = upstream(ALERT);

  const answer = await nwsAlert.load({
    args: ask({ id: CAP_GALE, ...AT }),
    fetchUpstream,
    signal: caller.signal,
  });

  assert.deepEqual(answer, {
    features: [
      {
        id: `nws-alert:${CAP_GALE}`,
        kind: 'other',
        name: 'Gale Warning',
        lat: 58.5,
        lon: -147.25,
        time: Date.UTC(2026, 11, 18, 12, 15),
        props: {
          summary: 'North winds 35 kt. Seas 14 ft.',
          areas:
            'Cape Suckling to Gravel Point out to 15 NM; Barren Islands East',
          severity: 'Moderate',
          sender: 'NWS Anchorage AK',
        },
      },
    ],
  });
  assert.equal(calls.length, 1);
  const [{ url, options }] = calls;
  const parsed = new URL(url);
  assert.equal(parsed.origin, 'https://api.weather.gov');
  assert.equal(parsed.search, '');
  assert.equal(decodeURIComponent(parsed.pathname), `/alerts/${CAP_GALE}`);
  // Nothing of the id is left to be read as part of the address.
  assert.ok(url.startsWith(`${NWS_ALERTS}urn%3Aoid%3A2.49.0.1.840.0.`));
  assert.deepEqual(Object.keys(options).sort(), ['headers', 'signal']);
  assert.deepEqual(options.headers, { Accept: 'application/geo+json' });
  assert.equal(options.signal, caller.signal);
});

test('the wording is put where its hazard sits, with what the alert says of itself', async () => {
  const worded = async (properties, position = AT) => {
    const { features } = await nwsAlert.load({
      args: ask({ id: CAP_GALE, ...position }),
      ...upstream({ type: 'Feature', properties }),
    });
    return features[0];
  };

  // Waters are listed with a space after each semicolon, however they came.
  assert.equal(
    (await worded({ areaDesc: 'Cape Cod Bay;Nantucket Sound;  Buzzards Bay' }))
      .props.areas,
    'Cape Cod Bay; Nantucket Sound; Buzzards Bay',
  );
  assert.equal(
    (await worded({ areaDesc: 'Chesapeake Bay; '.repeat(30) })).props.areas
      .length,
    200,
  );
  // A forecast without a WHAT paragraph is summed up by its periods.
  assert.equal(
    (
      await worded({
        description: '.TONIGHT...NW wind 40 kt.\n.SAT...W wind 30 kt.',
      })
    ).props.summary,
    'Tonight: NW wind 40 kt. Sat: W wind 30 kt.',
  );
  // An alert that says nothing of itself is still an answer.
  assert.deepEqual(await worded({}), {
    id: `nws-alert:${CAP_GALE}`,
    kind: 'other',
    name: null,
    lat: 58.5,
    lon: -147.25,
    props: {},
  });
  // A hazard selected east of the date line is placed back on the globe.
  const wrapped = await worded(
    { event: 'Gale Warning' },
    { lat: '52', lon: '190' },
  );
  assert.deepEqual([wrapped.lat, wrapped.lon], [52, -170]);
});

test('an answer with no alert in it is no feature, and a failed read is passed on', async () => {
  for (const payload of [
    null,
    undefined,
    {},
    { type: 'Feature', properties: null },
    { title: 'Not Found', status: 404 },
  ])
    assert.deepEqual(
      await nwsAlert.load({
        args: ask({ id: CAP_GALE, ...AT }),
        ...upstream(payload),
      }),
      { features: [] },
      JSON.stringify(payload),
    );

  const gone = Object.assign(new Error('HTTP 404'), { status: 404 });
  await assert.rejects(
    nwsAlert.load({ args: ask({ id: CAP_GALE, ...AT }), ...upstream(gone) }),
    (error) => error === gone,
  );
});

// ── Right whale speed zones ───────────────────────────────────────────────

test('a slow zone expiry is read as UTC from the day-month-year the feed prints', () => {
  for (const [text, expected] of [
    ['19-DEC-2026 00:00:01', Date.UTC(2026, 11, 19, 0, 0, 1)],
    ['02-JAN-2027 23:59:59', Date.UTC(2027, 0, 2, 23, 59, 59)],
    ['5-Jan-2027', Date.UTC(2027, 0, 5)],
    ['28-feb-2027 12:30:00', Date.UTC(2027, 1, 28, 12, 30)],
    ['01-MAR-2027', Date.UTC(2027, 2, 1)],
    ['15-APR-2027', Date.UTC(2027, 3, 15)],
    ['15-MAY-2027', Date.UTC(2027, 4, 15)],
    ['15-JUN-2027', Date.UTC(2027, 5, 15)],
    ['15-JUL-2027', Date.UTC(2027, 6, 15)],
    ['15-AUG-2027', Date.UTC(2027, 7, 15)],
    ['15-SEP-2027', Date.UTC(2027, 8, 15)],
    ['15-OCT-2027', Date.UTC(2027, 9, 15)],
    ['15-NOV-2027', Date.UTC(2027, 10, 15)],
  ])
    assert.equal(whaleZoneExpiry(text), expected, text);

  for (const text of [
    null,
    undefined,
    '',
    'soon',
    '2026-12-19T00:00:01Z',
    '12/19/2026',
    'DEC-19-2026',
    '19-DEZ-2026',
    '19-DECEMBER-2026',
    '19 DEC 2026',
    1797638401000,
  ])
    assert.equal(whaleZoneExpiry(text), null, String(text));
});

test('a listening result is stamped in UTC as fourteen digits', () => {
  assert.equal(
    listeningTime('20261218221030'),
    Date.UTC(2026, 11, 18, 22, 10, 30),
  );
  assert.equal(listeningTime('20270101000000'), Date.UTC(2027, 0, 1));
  assert.equal(
    listeningTime(20261218221030),
    Date.UTC(2026, 11, 18, 22, 10, 30),
  );

  for (const text of [
    null,
    undefined,
    '',
    '2026121822103',
    '202612182210300',
    '202612182210',
    '2026-12-18T22:10:30Z',
    '2026121822103x',
    'yesterday',
  ])
    assert.equal(listeningTime(text), null, String(text));
});

test('slow zones are read from the dynamic management layer, heard or seen', async () => {
  const caller = new AbortController();
  const { calls, fetchUpstream } = upstream(
    collection([
      area(
        {
          ID: 412,
          NAME: 'Cape Cod Bay Slow Zone',
          EXPDATE: '02-JAN-2027 00:00:01',
          TRIGGERTYPE: 'a',
          CANCELLED: null,
        },
        box(CAPE_COD_BAY),
      ),
      area(
        {
          ID: 413,
          NAME: ' East of  Chesapeake Bay DMA ',
          EXPDATE: '27-DEC-2026 00:00:01',
          TRIGGERTYPE: 'v',
        },
        box(CHESAPEAKE_BAY),
      ),
      area({ ID: 414, TRIGGERTYPE: 'A', EXPDATE: 'soon' }, box(CAPE_COD_BAY)),
      area({ ID: 415 }, box(CAPE_COD_BAY)),
      // A zone with no outline cannot be drawn.
      { type: 'Feature', properties: { ID: 416 }, geometry: null },
    ]),
  );

  const answer = await whaleSlowZones.load({
    fetchUpstream,
    signal: caller.signal,
  });

  assert.deepEqual(Object.keys(answer), ['features']);
  assert.deepEqual(ids(answer.features), [
    'whale-zone:412',
    'whale-zone:413',
    'whale-zone:414',
    'whale-zone:415',
  ]);
  assert.deepEqual(kinds(answer.features), [
    'slow-zone',
    'sighting-zone',
    'slow-zone',
    'sighting-zone',
  ]);
  assert.deepEqual(labelledInside(answer.features[0], CAPE_COD_BAY), {
    id: 'whale-zone:412',
    kind: 'slow-zone',
    name: 'Cape Cod Bay Slow Zone',
    geometry: { type: 'areas', rings: [box(CAPE_COD_BAY)] },
    url: WHALE_PAGE,
    props: { expires: Date.UTC(2027, 0, 2, 0, 0, 1), speed: 10 },
  });
  assert.equal(answer.features[1].name, 'East of Chesapeake Bay DMA');
  assert.equal(
    answer.features[1].props.expires,
    Date.UTC(2026, 11, 27, 0, 0, 1),
  );
  assert.deepEqual(answer.features[2].props, { speed: 10 });

  assert.equal(calls.length, 1);
  const [{ path, params, options }] = calls;
  assert.equal(
    path,
    `${FISHERIES}/NEFSC_Dynamic_Management_Areas/FeatureServer/0/query`,
  );
  assert.deepEqual(params, {
    where: '1=1',
    outFields: 'ID,NAME,EXPDATE,TRIGGERTYPE,CANCELLED',
    outSR: '4326',
    f: 'geojson',
    resultOffset: '0',
    resultRecordCount: '2000',
    geometryPrecision: '5',
  });
  assert.deepEqual(Object.keys(options), ['signal']);
  assert.equal(options.signal, caller.signal);
});

test('seasonal areas are read with their outlines generalized', async () => {
  const caller = new AbortController();
  const [west, south, east, north] = CAPE_COD_BAY;
  const { calls, fetchUpstream } = upstream(
    collection([
      area(
        {
          zone_name: 'Cape Cod Bay',
          zone_abbr: 'CCB',
          zone_comme: 'Feeding Area',
        },
        // The second vertex is a thousandth of a degree from the first.
        [
          [west, south],
          [west + 0.001, south + 0.001],
          [east, south],
          [east, north],
          [west, north],
          [west, south],
        ],
      ),
      // No abbreviation: the area is numbered by its place in the answer.
      area({ zone_name: 'Chesapeake Bay approaches' }, box(CHESAPEAKE_BAY)),
      { type: 'Feature', properties: { zone_abbr: 'XX' }, geometry: null },
    ]),
  );

  const answer = await whaleSeasonalAreas.load({
    fetchUpstream,
    signal: caller.signal,
  });

  assert.deepEqual(Object.keys(answer), ['features']);
  assert.deepEqual(ids(answer.features), ['whale-sma:CCB', 'whale-sma:1']);
  assert.deepEqual(labelledInside(answer.features[0], CAPE_COD_BAY), {
    id: 'whale-sma:CCB',
    kind: 'seasonal',
    name: 'Cape Cod Bay',
    geometry: { type: 'areas', rings: [box(CAPE_COD_BAY)] },
    url: WHALE_PAGE,
    props: { note: 'Feeding Area', speed: 10 },
  });
  assert.deepEqual(labelledInside(answer.features[1], CHESAPEAKE_BAY), {
    id: 'whale-sma:1',
    kind: 'seasonal',
    name: 'Chesapeake Bay approaches',
    geometry: { type: 'areas', rings: [box(CHESAPEAKE_BAY)] },
    url: WHALE_PAGE,
    props: { speed: 10 },
  });

  assert.equal(calls.length, 1);
  const [{ path, params, options }] = calls;
  assert.equal(
    path,
    `${FISHERIES}/NEFSC_Seasonal_Management_Areas/FeatureServer/0/query`,
  );
  assert.deepEqual(params, {
    where: '1=1',
    outFields: 'zone_name,zone_abbr,zone_comme',
    outSR: '4326',
    f: 'geojson',
    resultOffset: '0',
    resultRecordCount: '2000',
    geometryPrecision: '3',
  });
  assert.deepEqual(Object.keys(options).sort(), ['signal', 'timeoutMs']);
  assert.equal(options.signal, caller.signal);
  assert.equal(options.timeoutMs, 60_000);
});

test('listening stations say whether a right whale was heard', async () => {
  const caller = new AbortController();
  const station = (OBJECTID, STATUS) =>
    point({ OBJECTID, STATUS }, -70.3, 41.9);
  const { calls, fetchUpstream } = upstream(
    collection([
      point(
        {
          OBJECTID: 7,
          STATUS: 'Detected',
          LAT: 41.9,
          LON: -70.3,
          DATETIMESTRING: '20261218221030',
        },
        -70.3,
        41.9,
      ),
      station(8, 'Possibly Detected'),
      station(9, 'Not Detected'),
      station(10, 'DETECTED'),
      station(11, 'possibly detected'),
      station(12, ''),
      station(13, null),
      // No shape: the row's own position columns stand in.
      {
        type: 'Feature',
        properties: { OBJECTID: 14, STATUS: 'Detected', LAT: 37.5, LON: -76.2 },
        geometry: null,
      },
      // Nowhere to put it.
      { type: 'Feature', properties: { OBJECTID: 15, STATUS: 'Detected' } },
    ]),
  );

  const answer = await whaleListening.load({
    fetchUpstream,
    signal: caller.signal,
  });

  assert.deepEqual(Object.keys(answer), ['features']);
  assert.deepEqual(
    answer.features.map(({ id, kind, props }) => [id, kind, props.result]),
    [
      ['whale-listening:7', 'detected', 'Detected'],
      ['whale-listening:8', 'possible', 'Possibly Detected'],
      ['whale-listening:9', 'quiet', 'Not Detected'],
      ['whale-listening:10', 'detected', 'DETECTED'],
      ['whale-listening:11', 'possible', 'possibly detected'],
      ['whale-listening:12', 'quiet', undefined],
      ['whale-listening:13', 'quiet', undefined],
      ['whale-listening:14', 'detected', 'Detected'],
    ],
  );
  assert.deepEqual(answer.features[0], {
    id: 'whale-listening:7',
    kind: 'detected',
    name: null,
    lat: 41.9,
    lon: -70.3,
    time: Date.UTC(2026, 11, 18, 22, 10, 30),
    url: WHALE_PAGE,
    props: { result: 'Detected' },
  });
  assert.equal('time' in answer.features[1], false);
  assert.deepEqual(
    [answer.features[7].lat, answer.features[7].lon],
    [37.5, -76.2],
  );

  assert.equal(calls.length, 1);
  const [{ path, params, options }] = calls;
  assert.equal(
    path,
    `${FISHERIES}/NEFSC_RightWhaleListeningPoints/FeatureServer/0/query`,
  );
  assert.deepEqual(params, {
    where: '1=1',
    outFields: 'OBJECTID,STATUS,LAT,LON,DATETIMESTRING',
    outSR: '4326',
    f: 'geojson',
    resultOffset: '0',
    resultRecordCount: '2000',
    geometryPrecision: '5',
  });
  assert.deepEqual(Object.keys(options), ['signal']);
  assert.equal(options.signal, caller.signal);
});

test('no zone in force is an answer, and a failed read is passed on', async () => {
  for (const dataset of [whaleSlowZones, whaleSeasonalAreas, whaleListening]) {
    // Out of season the layers are empty.
    assert.deepEqual(
      await dataset.load(upstream(collection([]))),
      { features: [] },
      dataset.id,
    );
    for (const answer of [{}, null])
      await assert.rejects(
        dataset.load(upstream(answer)),
        { message: 'ArcGIS answered without a feature list' },
        dataset.id,
      );

    const down = Object.assign(new Error('HTTP 500'), { status: 500 });
    await assert.rejects(
      dataset.load(upstream(down)),
      (error) => error === down,
      dataset.id,
    );
    await assert.rejects(
      dataset.load(
        upstream({ error: { code: 499, message: 'Token Required' } }),
      ),
      { message: 'ArcGIS 499 Token Required' },
      dataset.id,
    );
  }
});

// ── Local Notices to Mariners: wording ────────────────────────────────────

test('a discrepancy code is put in plain words, with the code kept in brackets', () => {
  for (const [code, words] of [
    ['LT EXT', 'Light extinguished (LT EXT)'],
    ['MISSING', 'Missing (MISSING)'],
    ['OFF STA', 'Off station (OFF STA)'],
    ['OFF STATION', 'Off station (OFF STATION)'],
    ['ADRIFT', 'Adrift (ADRIFT)'],
    ['SINKING', 'Sinking (SINKING)'],
    ['SUNK', 'Sinking (SUNK)'],
    ['STRUCT DEST', 'Structure destroyed (STRUCT DEST)'],
    ['STRUCT DMGD', 'Structure damaged (STRUCT DMGD)'],
    ['RACON INOP', 'Not working (RACON INOP)'],
    ['SS INOP', 'Not working (SS INOP)'],
    ['REDUCED INT', 'Light dimmed (REDUCED INT)'],
    ['LT IMCH', 'Light showing the wrong characteristic (LT IMCH)'],
    ['DAYMK IMCH', 'Daymark faulty (DAYMK IMCH)'],
    ['MSLD SIG', 'Misleading signal (MSLD SIG)'],
    ['VEGETATION', 'Hidden by vegetation (VEGETATION)'],
    ['TRLB', 'Temporarily replaced by a buoy (TRLB)'],
    ['TRUB', 'Temporarily replaced by a buoy (TRUB)'],
    // The fault itself is named before the buoy standing in for the aid.
    ['STRUCT DMGD/TRLB', 'Structure damaged (STRUCT DMGD/TRLB)'],
    ['STRUCT DEST/TRUB', 'Structure destroyed (STRUCT DEST/TRUB)'],
    ['LT EXT/STRUCT DMGD', 'Light extinguished (LT EXT/STRUCT DMGD)'],
    ['MISSING/TRLB', 'Missing (MISSING/TRLB)'],
    // However the code is cased or spaced.
    ['lt ext', 'Light extinguished (lt ext)'],
    ['  LT   EXT ', 'Light extinguished (LT EXT)'],
  ])
    assert.equal(aidFault(code), words, code);
});

test('a code with no plain words passes through, and an empty one is nothing', () => {
  for (const code of [
    'HAZ NAV',
    'Status Unreported',
    'NIGHT LT BURNING DAY',
    'SS IMCH',
    // "EXT" is a word of its own, not part of another.
    'NEXT SURVEY',
    'EXTENDED',
  ])
    assert.equal(aidFault(code), code, code);

  for (const none of [null, undefined, '', '   ', '\n'])
    assert.equal(aidFault(none), null, JSON.stringify(none));

  const long = aidFault('X'.repeat(100));
  assert.equal(long.length, 60);
  assert.ok(long.endsWith('…'));
});

test('a fault names the part that failed, and the worst fault comes first', () => {
  for (const [code, words] of [
    ['DAYMK MISSING', 'Daymark missing'],
    ['DAYMK DMGD', 'Daymark damaged'],
    ['DAYMK DEST', 'Daymark destroyed'],
    ['DBD DEST', 'Dayboard destroyed'],
    ['DBD DMGD', 'Dayboard damaged'],
    ['TMK MISSING', 'Topmark missing'],
    ['BUOY DMGD', 'Buoy damaged'],
    ['STRUCT MISSING/TRLB', 'Structure missing'],
    ['STRUCT DMGD', 'Structure damaged'],
    // Whatever order the faults are listed in.
    ['HAZ NAV/STRUCT DEST/TRLB', 'Structure destroyed'],
    ['OFF STA/STRUCT DEST/TRLB', 'Structure destroyed'],
    ['DAYMK MISSING/STRUCT DMGD', 'Structure damaged'],
    ['DAYMK MISSING/LT EXT', 'Light extinguished'],
    ['BUOY DMGD/HAZ NAV/LT EXT/SINKING/OFF STATION', 'Off station'],
    ['MISSING / Temp V-AIS: MMSI 993672514', 'Missing'],
  ])
    assert.equal(aidFault(code), `${words} (${code})`, code);
});

test("a notice is read in its own words, without the Coast Guard's heading lines", () => {
  assert.equal(
    noticeText(
      [
        'General/Bridges/Lighting and Other Signals',
        'From: 12/01/2026',
        'To: 12/31/2026',
        'Location: Chesapeake Bay',
        'Bridge Name: Bay Bridge',
        '46578',
        '38-59-36.5N / 076-22-48.0W',
        'The navigation lights on the eastern span are extinguished.',
        '',
        'Mariners are advised to transit the area with caution.',
      ].join('\r\n'),
    ),
    'The navigation lights on the eastern span are extinguished. Mariners are advised to transit the area with caution.',
  );
  // The same notice on one line, its parts set off by dashes.
  assert.equal(
    noticeText(
      'Hazards To Navigation/Shoaling Reported --- From: 12/01/2026 --- On: 12/18/2026 --- Shoaling to 4 feet has been reported   in the channel.',
    ),
    'Shoaling to 4 feet has been reported in the channel.',
  );
});

test('each kind of heading line is dropped, and only those', () => {
  const kept = 'Dredging is under way.';
  for (const line of [
    // The category path, two to five names deep.
    'Marine Construction/Dredging',
    'General/Bridges/Repairs, Painting, Or Fender Replacement',
    'Marine Construction (Excluding Bridges)/Facilities, Barriers, Manmade Reefs, Riprap, Jetties/Dikes',
    // Dates, places and names the card shows elsewhere.
    'From: 12/01/2026',
    'FROM : 12/01/2026',
    'To: 12/31/2026',
    'On: 12/18/2026',
    'Location: Cape Cod Canal',
    'location:',
    'Bridge Name: Sagamore Bridge',
    // A bare notice number.
    '46578',
    '  46578  ',
    // A position in degrees, minutes and seconds.
    '41-46-12N / 070-32-30W',
    '41-46-12.25N/070-32-30.5W',
    '8-30-00s / 79-30-00e',
  ])
    assert.equal(noticeText(`${line}\n${kept}`), kept, line);

  // Sentences that merely begin like a heading are the notice's own words.
  for (const line of [
    'From the bridge to the jetty the channel is closed.',
    'Tolls: none.',
    'Onward passage is by the east channel.',
    'Location of the wreck is marked by a lighted buoy.',
    '46578 cubic yards will be removed.',
    'A buoy has been established in position 41-46-12N 070-32-30W.',
    'Work continues until 12:00 on 18 December.',
  ])
    assert.equal(noticeText(`${line}\n${kept}`), `${line} ${kept}`, line);
});

test('a notice with no words of its own has no text, and a long one is capped', () => {
  for (const none of [
    null,
    undefined,
    '',
    ' \n ',
    'General/Bridges/Construction',
    'General/Bridges/Construction\nFrom: 12/01/2026\nTo: 12/31/2026\n46578',
    '41-46-12N / 070-32-30W --- 41-46-30N / 070-32-00W',
  ])
    assert.equal(noticeText(none), null, JSON.stringify(none));

  const long = noticeText(
    `Marine Construction/Dredging\n${'Dredging continues in the channel. '.repeat(20)}`,
  );
  assert.equal(long.length, 240);
  assert.ok(long.startsWith('Dredging continues in the channel. Dredging'));
  assert.ok(long.endsWith('…'));
});

test("a sentence with a slash in it is kept as the notice's own words", () => {
  const heading = 'General/Bridges/Lighting and Other Signals';

  assert.equal(
    noticeText(
      `${heading}\nThe bridge tender can be reached on VHF-FM channel 13/16.`,
    ),
    'The bridge tender can be reached on VHF-FM channel 13/16.',
  );
  assert.equal(
    noticeText(
      `${heading}\nFrom: 12/01/2026\nThe channel will be closed from 12/01/2026 to 12/31/2026.\nDredging continues 24/7.`,
    ),
    'The channel will be closed from 12/01/2026 to 12/31/2026. Dredging continues 24/7.',
  );
  // As the first line too, when the notice has no heading.
  assert.equal(
    noticeText('The channel is closed from 12/01/2026 to 12/31/2026.'),
    'The channel is closed from 12/01/2026 to 12/31/2026.',
  );
  // The heading can open with the waterway's own name.
  assert.equal(
    noticeText(
      'Halifax River/General/Bridges\nLocation: 29.22316, -81.0176\nThe bridge is undergoing deck repairs.',
    ),
    'The bridge is undergoing deck repairs.',
  );
  assert.equal(
    noticeText(
      '*****REVISED*****\nGeneral/Bridges/Construction\n- The bridge is closed.',
    ),
    'REVISED - The bridge is closed.',
  );
  assert.equal(
    noticeText('--- MSIB 01-26 - Victoria Barge Canal'),
    'MSIB 01-26 - Victoria Barge Canal',
  );
});

test('a line that says only where is dropped, however it is written', () => {
  const kept = 'Shoaling has been reported.';
  for (const line of [
    '39-12-27.468N/076-34-50.232W',
    '31-58.781N / 075-50.933W',
    '30-14-20N 085-56-00W,',
    '26.1315693N / 080.0333404W',
    '32.08333333N\t-119.13333333W',
    '40°44\'29.34"N, 074°7\'13.42"W',
    '43°54’09.00”N 69°48’47.30”W',
    'TO 28-56-00N/080-12-00W',
    'TO 28-28-29N/080-32-03W TO BEGINNING',
    'A. FROM 28-37-03N/080-36-08W',
    'STA 39: 44-25.53N 081-30.15W',
    'NW (44-41.868 N, 124-08.772 W)',
    '(1.) 41-27-7.68N 071-24-35.64W; (2.) 41-27-25.74N 071-24-38.94W',
    'LAT/LONG',
  ])
    assert.equal(noticeText(`${line}\n${kept}`), kept, line);

  // A position inside a sentence is part of it.
  const sentence =
    'THE 58FT F/V ORACLE IS HARD AGROUND IN POSITION 54-40.223N 163-02.524W.';
  assert.equal(noticeText(sentence), sentence);
});

test('positions in decimal degrees are dropped like those in degrees and minutes', () => {
  assert.equal(
    noticeText(
      [
        'Hazards To Navigation/Shoaling Reported',
        '39.35996° N / 74.4499° W',
        '39.35975° N / 74.4487° W',
        'Shoaling has been reported near Daybeacon 207.',
      ].join('\n'),
    ),
    'Shoaling has been reported near Daybeacon 207.',
  );
  assert.equal(noticeText('37.3195° N / 77.22406° W'), null);
});

test('HTML entities in a notice are read as the characters they stand for', () => {
  assert.equal(
    noticeText(
      'Marine Construction/Dredging\nA tug &amp; barge will be working in the C&amp;D Canal approach.',
    ),
    'A tug & barge will be working in the C&D Canal approach.',
  );
});

// ── Local Notices to Mariners: which files ────────────────────────────────

test('the index names the notice files to read, each with the kind it is drawn as', () => {
  assert.deepEqual(
    noticeFiles({
      hazNav_: { counter: 2 },
      hazNavLine_: { counter: 1 },
      hazNavPoly_: { counter: 1 },
      marCon_: { counter: 1 },
      marConPoly_: { counter: 1 },
      safeZonePoly_: { counter: 1 },
      spaceOpsPoly_: { counter: 1 },
      navalActPoly_: { counter: 1 },
      marEvent_: { counter: 1 },
      bridge_: { counter: 1 },
      misc_: { counter: 1 },
      msib_: { counter: 1 },
      tessAdvLine_: { counter: 1 },
      autoVesselPoint_: { counter: 1 },
      autoVesselLine_: { counter: 1 },
      autoVesselPoly_: { counter: 1 },
      discFedAid_: { counter: 3 },
    }),
    [
      { name: 'hazNav_1.geojson', kind: 'hazard' },
      { name: 'hazNav_2.geojson', kind: 'hazard' },
      { name: 'hazNavLine_1.geojson', kind: 'hazard' },
      { name: 'hazNavPoly_1.geojson', kind: 'hazard' },
      { name: 'marCon_1.geojson', kind: 'construction' },
      { name: 'marConPoly_1.geojson', kind: 'construction' },
      { name: 'safeZonePoly_1.geojson', kind: 'safety-zone' },
      { name: 'spaceOpsPoly_1.geojson', kind: 'space' },
      { name: 'navalActPoly_1.geojson', kind: 'naval' },
      { name: 'marEvent_1.geojson', kind: 'event' },
      { name: 'bridge_1.geojson', kind: 'bridge' },
      { name: 'misc_1.geojson', kind: 'other' },
      { name: 'msib_1.geojson', kind: 'other' },
      { name: 'tessAdvLine_1.geojson', kind: 'other' },
      { name: 'autoVesselPoint_1.geojson', kind: 'other' },
      { name: 'autoVesselLine_1.geojson', kind: 'other' },
      { name: 'autoVesselPoly_1.geojson', kind: 'other' },
      { name: 'discFedAid_1.geojson', kind: 'aid' },
      { name: 'discFedAid_2.geojson', kind: 'aid' },
      { name: 'discFedAid_3.geojson', kind: 'aid' },
    ],
  );
});

test('only the known notice families are read, so a name cannot lead elsewhere', () => {
  const names = (index) => noticeFiles(index).map((file) => file.name);

  assert.deepEqual(
    names({
      weather_: { counter: 3 },
      hazNav: { counter: 3 },
      hazNavPoint_: { counter: 3 },
      HAZNAV_: { counter: 3 },
      xhazNav_: { counter: 3 },
      hazNav_x: { counter: 3 },
      // Vessel notices come by shape; faulty aids only as points.
      autoVessel_: { counter: 3 },
      discFedAidLine_: { counter: 3 },
      discFedAidPoly_: { counter: 3 },
      // Nothing that could step out of the folder or name another host.
      '../hazNav_': { counter: 1 },
      'hazNav_/../../secret_': { counter: 1 },
      '//files.example.test/hazNav_': { counter: 1 },
      'hazNav_\n': { counter: 1 },
      '': { counter: 1 },
      bridgePoly_: { counter: 1 },
    }),
    ['bridgePoly_1.geojson'],
  );
  for (const index of [null, undefined, {}, [], 'hazNav_', 42])
    assert.deepEqual(noticeFiles(index), [], JSON.stringify(index));
});

test('a family is read up to its counter, twelve files at most', () => {
  const count = (counter) => noticeFiles({ hazNav_: { counter } }).length;

  assert.equal(count(1), 1);
  assert.equal(count(5), 5);
  assert.equal(count('3'), 3);
  assert.equal(count(2.9), 2);
  assert.equal(count(12), 12);
  assert.equal(count(13), 12);
  assert.equal(count(4000), 12);
  for (const none of [0, -1, 0.5, null, undefined, '', 'many', Number.NaN])
    assert.equal(count(none), 0, String(none));
  for (const entry of [null, undefined, 3, 'three', {}, []])
    assert.deepEqual(noticeFiles({ hazNav_: entry }), [], String(entry));

  assert.deepEqual(
    noticeFiles({ hazNav_: { counter: 40 } }).map((file) => file.name),
    Array.from({ length: 12 }, (_, index) => `hazNav_${index + 1}.geojson`),
  );
});

test('no more than sixty files are read in all, in the order the index lists them', () => {
  const files = noticeFiles({
    hazNav_: { counter: 12 },
    marCon_: { counter: 12 },
    safeZone_: { counter: 12 },
    bridge_: { counter: 12 },
    marEvent_: { counter: 10 },
    discFedAid_: { counter: 12 },
  });

  assert.equal(files.length, 60);
  assert.equal(files[0].name, 'hazNav_1.geojson');
  assert.deepEqual(files.at(-1), { name: 'discFedAid_2.geojson', kind: 'aid' });
  assert.equal(files.filter((file) => file.kind === 'event').length, 10);
});

// ── Local Notices to Mariners: the files ──────────────────────────────────

const FAULTY_AID = point(
  {
    LNM_UID: 100119400001,
    ESRI_OID: 17,
    NAME: 'Chesapeake Channel Lighted Buoy 12',
    DISCREP_STATUS: 'LT EXT',
    LLNR: 7245,
    BNM_NUM: '0412-26 BAL',
    WATERWAY_NAME: 'Chesapeake Bay',
    ATU: 5,
    CREATE_DATE: Date.UTC(2026, 11, 10, 14, 35, 34),
  },
  -76.2,
  37.5,
);
const SHOALING = point(
  {
    MSI_UID: 46578,
    ESRI_OID: 3,
    TYPE: 'Shoaling Reported',
    SUB_CATEGORY: 'Hazards To Navigation',
    WATERWAY_NAME: 'Cape Cod Canal',
    BEGIN_DATE: Date.UTC(2026, 11, 1),
    END_DATE: Date.UTC(2026, 11, 31, 23, 59, 59),
    DESCRIPTION:
      'Hazards To Navigation/Shoaling Reported\nFrom: 12/01/2026\nTo: 12/31/2026\nShoaling to 9 feet has been reported at the east entrance.',
    MODIFIED_DATE: Date.UTC(2026, 11, 17, 18, 55, 42),
    CREATE_DATE: Date.UTC(2026, 10, 30, 9),
    ATU: 1,
  },
  -70.5,
  41.77,
);

test('a faulty aid becomes a point feature with its fault in words', () => {
  assert.deepEqual(noticeFeatures(collection([FAULTY_AID]), 'aid'), [
    {
      id: 'uscg-aid:100119400001',
      kind: 'aid',
      name: 'Chesapeake Channel Lighted Buoy 12',
      lat: 37.5,
      lon: -76.2,
      time: Date.UTC(2026, 11, 10, 14, 35, 34),
      url: NAVCEN_PAGE,
      props: {
        fault: 'Light extinguished (LT EXT)',
        waterway: 'Chesapeake Bay',
        lightList: 7245,
        broadcast: '0412-26 BAL',
        district: 5,
      },
    },
  ]);

  // The least an aid row can say, identified by its row number.
  assert.deepEqual(
    noticeFeatures(collection([point({ ESRI_OID: 18 }, -76.3, 37.6)]), 'aid'),
    [
      {
        id: 'uscg-aid:18',
        kind: 'aid',
        name: null,
        lat: 37.6,
        lon: -76.3,
        url: NAVCEN_PAGE,
        props: {},
      },
    ],
  );
  const [texted] = noticeFeatures(
    collection([
      point(
        {
          LNM_UID: '100119400002',
          LLNR: '7250.5',
          ATU: '5',
          CREATE_DATE: '2026-12-10T14:35:34Z',
          DISCREP_STATUS: 'Status Unreported',
        },
        -76.2,
        37.5,
      ),
    ]),
    'aid',
  );
  assert.equal(texted.id, 'uscg-aid:100119400002');
  assert.equal(texted.time, Date.UTC(2026, 11, 10, 14, 35, 34));
  assert.deepEqual(texted.props, {
    fault: 'Status Unreported',
    lightList: 7250.5,
    district: 5,
  });
});

test('a notice becomes a feature of the kind its file is, with its dates and its words', () => {
  assert.deepEqual(noticeFeatures(collection([SHOALING]), 'hazard'), [
    {
      id: 'uscg-lnm:46578',
      kind: 'hazard',
      name: 'Shoaling Reported',
      lat: 41.77,
      lon: -70.5,
      time: Date.UTC(2026, 11, 17, 18, 55, 42),
      url: NAVCEN_PAGE,
      props: {
        category: 'Hazards To Navigation',
        waterway: 'Cape Cod Canal',
        begins: Date.UTC(2026, 11, 1),
        until: Date.UTC(2026, 11, 31, 23, 59, 59),
        note: 'Shoaling to 9 feet has been reported at the east entrance.',
        district: 1,
      },
    },
  ]);

  // The same row in a bridge file is a bridge notice.
  assert.deepEqual(kinds(noticeFeatures(collection([SHOALING]), 'bridge')), [
    'bridge',
  ]);

  // Without a type the category names it; without an edit, its filing dates it.
  const [bare] = noticeFeatures(
    collection([
      point(
        {
          ESRI_OID: 4,
          TYPE: ' ',
          SUB_CATEGORY: 'Marine Events',
          MODIFIED_DATE: null,
          CREATE_DATE: Date.UTC(2026, 10, 30, 9),
        },
        -70.3,
        41.9,
      ),
    ]),
    'event',
  );
  assert.deepEqual(bare, {
    id: 'uscg-lnm:4',
    kind: 'event',
    name: 'Marine Events',
    lat: 41.9,
    lon: -70.3,
    time: Date.UTC(2026, 10, 30, 9),
    url: NAVCEN_PAGE,
    props: { category: 'Marine Events' },
  });
});

test('a notice drawn as a line or an area keeps its shape', () => {
  const cable = [
    [-76.3, 37.2],
    [-76.2, 37.3],
    [-76.1, 37.35],
  ];
  const [line, zone, parts] = noticeFeatures(
    collection([
      {
        type: 'Feature',
        properties: { MSI_UID: 1, TYPE: 'Cable Laying' },
        geometry: { type: 'LineString', coordinates: cable },
      },
      area({ MSI_UID: 2, TYPE: 'Safety Zone' }, box(CAPE_COD_BAY)),
      {
        type: 'Feature',
        properties: { MSI_UID: 3, TYPE: 'Naval Gunnery Exercises' },
        geometry: {
          type: 'MultiPolygon',
          coordinates: [[box(CAPE_COD_BAY)], [box(CHESAPEAKE_BAY)]],
        },
      },
    ]),
    'safety-zone',
  );

  assert.deepEqual(labelledInside(line, CHESAPEAKE_BAY), {
    id: 'uscg-lnm:1',
    kind: 'safety-zone',
    name: 'Cable Laying',
    geometry: { type: 'lines', paths: [cable] },
    url: NAVCEN_PAGE,
    props: {},
  });
  assert.deepEqual(labelledInside(zone, CAPE_COD_BAY), {
    id: 'uscg-lnm:2',
    kind: 'safety-zone',
    name: 'Safety Zone',
    geometry: { type: 'areas', rings: [box(CAPE_COD_BAY)] },
    url: NAVCEN_PAGE,
    props: {},
  });
  assert.deepEqual(parts.geometry, {
    type: 'areas',
    rings: [box(CAPE_COD_BAY), box(CHESAPEAKE_BAY)],
  });

  // A long outline is thinned to at most six hundred vertices.
  const long = Array.from({ length: 3001 }, (_, index) => [
    -76 + index / 10_000,
    37 + index / 10_000,
  ]);
  const [thinned] = noticeFeatures(
    collection([
      {
        type: 'Feature',
        properties: { MSI_UID: 4 },
        geometry: { type: 'LineString', coordinates: long },
      },
    ]),
    'construction',
  );
  const [path] = thinned.geometry.paths;
  assert.ok(path.length <= 600, `${path.length} vertices`);
  assert.ok(path.length >= 300, `${path.length} vertices`);
  assert.deepEqual(path[0], [-76, 37]);
  assert.deepEqual(path.at(-1), [-75.7, 37.3]);
});

test('rows that cannot be placed are dropped, and a file with no rows is empty', () => {
  const unplaced = [
    { type: 'Feature', properties: { MSI_UID: 1, LNM_UID: 1 }, geometry: null },
    { type: 'Feature', properties: { MSI_UID: 2, LNM_UID: 2 } },
    point({ MSI_UID: 3, LNM_UID: 3 }, null, null),
    point({ MSI_UID: 4, LNM_UID: 4 }, -76.2, 95),
    {
      type: 'Feature',
      properties: { MSI_UID: 5, LNM_UID: 5 },
      geometry: { type: 'LineString', coordinates: [[-76.2, 37.5]] },
    },
  ];

  assert.deepEqual(
    ids(noticeFeatures(collection([...unplaced, SHOALING]), 'hazard')),
    ['uscg-lnm:46578'],
  );
  assert.deepEqual(
    ids(noticeFeatures(collection([...unplaced, FAULTY_AID]), 'aid')),
    ['uscg-aid:100119400001'],
  );
  for (const payload of [
    null,
    undefined,
    {},
    collection([]),
    { features: null },
    'Not Found',
  ])
    for (const kind of ['aid', 'hazard'])
      assert.deepEqual(noticeFeatures(payload, kind), [], String(payload));
});

test('rows without an id are skipped', async () => {
  const zones = await whaleSlowZones.load(
    upstream(
      collection([
        area({ NAME: 'Zone with no number' }, box(CAPE_COD_BAY)),
        area({ ID: 412, NAME: 'Cape Cod Bay Slow Zone' }, box(CAPE_COD_BAY)),
      ]),
    ),
  );
  assert.deepEqual(ids(zones.features), ['whale-zone:412']);

  const stations = await whaleListening.load(
    upstream(
      collection([
        point({ STATUS: 'Detected' }, -70.3, 41.9),
        point({ OBJECTID: 7, STATUS: 'Detected' }, -70.3, 41.9),
      ]),
    ),
  );
  assert.deepEqual(ids(stations.features), ['whale-listening:7']);

  assert.deepEqual(
    ids(
      noticeFeatures(
        collection([
          point({ NAME: 'Buoy with no number' }, -76.2, 37.5),
          FAULTY_AID,
        ]),
        'aid',
      ),
    ),
    ['uscg-aid:100119400001'],
  );
  assert.deepEqual(
    ids(
      noticeFeatures(
        collection([point({ TYPE: 'Dredging' }, -70.5, 41.77), SHOALING]),
        'hazard',
      ),
    ),
    ['uscg-lnm:46578'],
  );
});

// ── Local Notices to Mariners: the load ───────────────────────────────────

const INDEX_URL = `${NAVCEN}fileIndexNew.json`;
const fileName = (call) => call.url.slice(NAVCEN.length);
/** Answer the index with `index` and each notice file from `files` by name. */
const navcen = (index, files) =>
  upstream((call) =>
    call.url === INDEX_URL
      ? index
      : (files[fileName(call)] ??
        Object.assign(new Error('HTTP 404'), { status: 404 })),
  );

test('the notices are read from the index and then from each file it names', async () => {
  const caller = new AbortController();
  const closure = area(
    { MSI_UID: 50001, TYPE: 'Closure' },
    box(CHESAPEAKE_BAY),
  );
  const { calls, fetchUpstream } = navcen(
    {
      hazNav_: { counter: 1, updated: '2026-12-18' },
      bridgePoly_: { counter: 1 },
      weather_: { counter: 4 },
      discFedAid_: { counter: 2 },
    },
    {
      'hazNav_1.geojson': collection([SHOALING]),
      'bridgePoly_1.geojson': collection([closure]),
      'discFedAid_1.geojson': collection([FAULTY_AID]),
      'discFedAid_2.geojson': collection([
        point(
          { LNM_UID: 100119400009, DISCREP_STATUS: 'MISSING' },
          -70.4,
          41.8,
        ),
      ]),
    },
  );

  const answer = await uscgLocalNotices.load({
    fetchUpstream,
    signal: caller.signal,
  });

  assert.equal(answer.partial, false);
  assert.deepEqual(
    answer.features.map(({ id, kind }) => [id, kind]),
    [
      ['uscg-lnm:46578', 'hazard'],
      ['uscg-lnm:50001', 'bridge'],
      ['uscg-aid:100119400001', 'aid'],
      ['uscg-aid:100119400009', 'aid'],
    ],
  );
  assert.deepEqual(
    calls.map((call) => call.url),
    [
      INDEX_URL,
      `${NAVCEN}hazNav_1.geojson`,
      `${NAVCEN}bridgePoly_1.geojson`,
      `${NAVCEN}discFedAid_1.geojson`,
      `${NAVCEN}discFedAid_2.geojson`,
    ],
  );
  for (const call of calls) {
    assert.equal(new URL(call.url).hostname, 'navcen.uscg.gov');
    assert.deepEqual(Object.keys(call.options), ['signal']);
    assert.equal(call.options.signal, caller.signal);
  }
});

test('notice files are read four at a time', async () => {
  let inFlight = 0;
  const started = [];
  const { calls, fetchUpstream } = upstream(async (call) => {
    if (call.url === INDEX_URL) return { hazNav_: { counter: 10 } };
    inFlight += 1;
    started.push(inFlight);
    // Stay in flight while the rest of the batch is started.
    await null;
    await null;
    inFlight -= 1;
    const part = Number(/_(\d+)\.geojson$/.exec(call.url)[1]);
    return collection([point({ MSI_UID: part }, -70.5, 41.77)]);
  });

  const { features } = await uscgLocalNotices.load({ fetchUpstream });

  // Three waves: four files, four files, two files.
  assert.deepEqual(started, [1, 2, 3, 4, 1, 2, 3, 4, 1, 2]);
  assert.equal(calls.length, 11);
  assert.deepEqual(
    ids(features),
    Array.from({ length: 10 }, (_, index) => `uscg-lnm:${index + 1}`),
  );
});

test('a file that cannot be read is skipped, and the rest still answer', async () => {
  const index = {
    hazNav_: { counter: 2 },
    marCon_: { counter: 1 },
    discFedAid_: { counter: 1 },
  };
  const { calls, fetchUpstream } = navcen(index, {
    // hazNav_1 is listed but no longer served.
    'hazNav_2.geojson': collection([SHOALING]),
    // A file that answers with nothing at all.
    'marCon_1.geojson': null,
    'discFedAid_1.geojson': collection([FAULTY_AID]),
  });

  const { features, partial } = await uscgLocalNotices.load({ fetchUpstream });

  assert.equal(calls.length, 5);
  assert.deepEqual(ids(features), ['uscg-lnm:46578', 'uscg-aid:100119400001']);
  // Nothing is missing when a listed file has gone (HTTP 404).
  assert.equal(partial, false);

  // A file that is read and holds no notices is an answer too.
  assert.deepEqual(
    await uscgLocalNotices.load(
      navcen(
        { hazNav_: { counter: 1 } },
        { 'hazNav_1.geojson': collection([]) },
      ),
    ),
    { features: [], partial: false },
  );
});

test('a notice file that fails for any other reason leaves the answer partial', async () => {
  const down = Object.assign(new Error('HTTP 502'), { status: 502 });
  for (const failure of [down, new Error('The operation timed out')]) {
    const { features, partial, keep } = await uscgLocalNotices.load(
      upstream(async (call) => {
        if (call.url === INDEX_URL) return { hazNav_: { counter: 2 } };
        if (call.url.endsWith('hazNav_1.geojson')) throw failure;
        return collection([SHOALING]);
      }),
    );
    assert.deepEqual(ids(features), ['uscg-lnm:46578']);
    assert.equal(partial, true, failure.message);
    // The notices in hand of that kind may be from the file that failed.
    assert.equal(keep({ kind: features[0].kind }), true);
    assert.equal(keep({ kind: 'aid' }), false);
  }
});

test('an index that lists nothing, or files that all fail, fail the load', async () => {
  for (const index of [
    {},
    null,
    [],
    'Not Found',
    { weather_: { counter: 4 } },
    { hazNav_: { counter: 0 } },
    { hazNav_: {} },
  ]) {
    const { calls, fetchUpstream } = navcen(index, {});
    await assert.rejects(
      uscgLocalNotices.load({ fetchUpstream }),
      { message: 'USCG notice index lists no files' },
      JSON.stringify(index),
    );
    assert.equal(calls.length, 1);
  }

  const none = navcen(
    { hazNav_: { counter: 2 }, discFedAid_: { counter: 1 } },
    {},
  );
  await assert.rejects(uscgLocalNotices.load(none), {
    message: 'No USCG notice file could be read',
  });
  assert.equal(none.calls.length, 4);

  const down = Object.assign(new Error('HTTP 503'), { status: 503 });
  await assert.rejects(
    uscgLocalNotices.load(upstream(down)),
    (error) => error === down,
  );
});

test('however long the index, sixty files are read at most', async () => {
  const { calls, fetchUpstream } = upstream((call) =>
    call.url === INDEX_URL
      ? {
          hazNav_: { counter: 500 },
          marCon_: { counter: 500 },
          safeZone_: { counter: 500 },
          bridge_: { counter: 500 },
          marEvent_: { counter: 500 },
          discFedAid_: { counter: 500 },
        }
      : collection([]),
  );

  await uscgLocalNotices.load({ fetchUpstream });

  assert.equal(calls.length, 61);
  assert.equal(calls.at(-1).url, `${NAVCEN}marEvent_12.geojson`);
  assert.equal(
    calls.some((call) => call.url.includes('discFedAid_')),
    false,
  );
});

// ── Dataset descriptors ───────────────────────────────────────────────────

test('each US marine dataset names itself, its source and its cadence', () => {
  const datasets = [
    nwsMarineHazards,
    nwsAlert,
    whaleSlowZones,
    whaleSeasonalAreas,
    whaleListening,
    uscgLocalNotices,
  ];

  assert.deepEqual(
    datasets.map(({ id, label, refreshMs, staleMaxMs }) => [
      id,
      label,
      refreshMs,
      staleMaxMs,
    ]),
    [
      ['nws-marine-hazards', 'NWS marine hazards', 5 * MINUTE_MS, 2 * HOUR_MS],
      ['nws-alert', 'NWS alert text', 5 * MINUTE_MS, HOUR_MS],
      [
        'noaa-whale-slow-zones',
        'Right whale Slow Zones',
        30 * MINUTE_MS,
        DAY_MS,
      ],
      [
        'noaa-whale-seasonal-areas',
        'Right whale Seasonal Management Areas in effect',
        12 * HOUR_MS,
        3 * DAY_MS,
      ],
      [
        'noaa-whale-listening',
        'Right whale listening stations',
        15 * MINUTE_MS,
        6 * HOUR_MS,
      ],
      [
        'uscg-local-notices',
        'USCG Local Notices to Mariners',
        30 * MINUTE_MS,
        2 * DAY_MS,
      ],
    ],
  );
  for (const dataset of datasets) {
    assert.equal(typeof dataset.attribution, 'string', dataset.id);
    assert.ok(dataset.attribution.trim(), dataset.id);
    assert.ok(dataset.refreshMs > 0, dataset.id);
    assert.ok(dataset.staleMaxMs > dataset.refreshMs, dataset.id);
    assert.equal(dataset.enabled, undefined, dataset.id);
    assert.equal(typeof dataset.load, 'function', dataset.id);
  }
  assert.equal(nwsMarineHazards.attribution, 'NOAA National Weather Service');
  assert.equal(nwsAlert.attribution, 'NOAA National Weather Service');
  // The whale zones are not a chart: their credit says so.
  assert.match(whaleSlowZones.attribution, /^NOAA Fisheries/);
  assert.match(whaleSlowZones.attribution, /not for navigational purposes/);
  assert.equal(whaleSeasonalAreas.attribution, whaleSlowZones.attribution);
  assert.match(whaleListening.attribution, /^NOAA Fisheries/);
  assert.match(uscgLocalNotices.attribution, /Coast Guard/);

  // Only the alert wording is asked for one at a time.
  assert.equal(typeof nwsAlert.query, 'function');
  assert.equal(nwsAlert.maxEntries, 120);
  for (const dataset of datasets.filter((dataset) => dataset !== nwsAlert))
    assert.equal(dataset.query, undefined, dataset.id);
  // Live warnings and zones are never read back from disk; slow-changing
  // answers are.
  assert.deepEqual(
    datasets.filter((dataset) => dataset.persist).map((dataset) => dataset.id),
    ['noaa-whale-seasonal-areas', 'uscg-local-notices'],
  );
});

test('through the store, an alert is refused without an id and a place, then fetched once', async () => {
  const requests = [];
  const store = createMarineStore({
    datasets: [nwsAlert],
    persist: false,
    now: () => NOW,
    warn: () => {},
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return Response.json(ALERT);
    },
  });
  const params = (fields) => new URLSearchParams(fields);

  await assert.rejects(store.get('nws-alert'), {
    code: 'invalid_alert',
    status: 400,
  });
  await assert.rejects(store.get('nws-alert', params({ id: CAP_GALE })), {
    code: 'invalid_position',
    status: 400,
  });
  assert.equal(requests.length, 0);

  const answer = await store.get('nws-alert', params({ id: CAP_GALE, ...AT }));
  assert.equal(answer.ok, true);
  assert.equal(answer.attribution, 'NOAA National Weather Service');
  assert.deepEqual(ids(answer.features), [`nws-alert:${CAP_GALE}`]);
  assert.equal(
    answer.features[0].props.summary,
    'North winds 35 kt. Seas 14 ft.',
  );
  assert.equal(requests.length, 1);
  assert.equal(new URL(requests[0].url).hostname, 'api.weather.gov');
  assert.equal(requests[0].options.headers.Accept, 'application/geo+json');
  assert.equal(requests[0].options.redirect, 'error');

  // The same alert again is answered from memory; another alert is fetched.
  await store.get('nws-alert', params({ id: CAP_GALE, ...AT }));
  assert.equal(requests.length, 1);
  await store.get(
    'nws-alert',
    params({ id: CAP_SQUALL, lat: '37.5', lon: '-76.2' }),
  );
  assert.equal(requests.length, 2);
});

test('through the store, hazards stay up when only the short-fuse layer is down', async () => {
  let clock = NOW;
  let zonesDown = false;
  const store = createMarineStore({
    datasets: [nwsMarineHazards],
    persist: false,
    now: () => clock,
    warn: () => {},
    fetchImpl: async (url) => {
      const zoned = new URL(url).pathname.endsWith('/MapServer/1/query');
      if (!zoned || zonesDown) return new Response('down', { status: 503 });
      return Response.json(collection([area(GALE, box(GULF_OF_ALASKA_WEST))]));
    },
  });

  const answer = await store.get('nws-marine-hazards');
  assert.equal(answer.ok, true);
  assert.deepEqual(ids(answer.features), [`nws:${CAP_GALE}:GLW`]);

  // Five minutes on the zone layer is down too: the last answer stays, stale.
  zonesDown = true;
  clock += nwsMarineHazards.refreshMs;
  const kept = await store.get('nws-marine-hazards');
  assert.equal(kept.ok, false);
  assert.equal(kept.stale, true);
  assert.equal(kept.error, 'HTTP 503');
  assert.deepEqual(ids(kept.features), [`nws:${CAP_GALE}:GLW`]);
});
