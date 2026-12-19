import assert from 'node:assert/strict';
import test from 'node:test';
import { fakeMarine, feature, httpError } from './seaTestDoubles.mjs';

// Sea layers exist only in the sea edition, which the layer registry reads
// as it loads: name the edition before loading anything that reaches it.
process.env.GEV_EDITION = 'poseidon';
const { composeCatalog } = await import('../catalog.js');
const { layerDatasets } = await import('./seaData.js');
const { getCyclones } = await import('./environment.js');
const { getMarineHazards, getNavigationalWarnings, getUsCyclones } =
  await import('./seaHazards.js');

const NOW = Date.UTC(2026, 5, 1, 12);
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const catalogOver = (marine, services = {}) =>
  composeCatalog({
    tools: [getNavigationalWarnings, getMarineHazards],
    services: { marine, clock: { now: () => NOW }, ...services },
  });

// ── Navigational warnings ─────────────────────────────────────────────────

const WARNINGS_URL = 'https://msi.nga.mil/NavWarnings';
const warnings = () =>
  fakeMarine({
    'nga-nav-warnings': {
      label: 'NGA navigational warnings',
      features: [
        feature({
          id: 'navwarn:NAVAREA IV 512/26',
          kind: 'drifting',
          name: 'NAVAREA IV 512/26',
          lat: 36.9,
          lon: -75.2,
          time: NOW - 2 * DAY,
          url: WARNINGS_URL,
          props: {
            series: 'NAVAREA IV',
            region: 'WESTERN NORTH ATLANTIC',
            issued: NOW - 2 * DAY,
            charts: '12200',
            text: 'DERELICT VESSEL ADRIFT IN 36-54N 075-12W.',
          },
        }),
        // Labelled far out to sea; its outline is what a mariner must avoid.
        feature({
          id: 'navwarn:HYDROLANT 901/26',
          kind: 'operations',
          name: 'HYDROLANT 901/26',
          lat: 40,
          lon: -60,
          time: NOW - 4 * DAY,
          url: WARNINGS_URL,
          geometry: {
            type: 'areas',
            rings: [
              [
                [-76.5, 36],
                [-74, 36],
                [-74, 37.5],
                [-76.5, 37.5],
                [-76.5, 36],
              ],
            ],
          },
          props: {
            series: 'HYDROLANT',
            issued: NOW - 4 * DAY,
            cancels: NOW + 3 * DAY,
            text: 'HAZARDOUS OPERATIONS, ROCKET LAUNCHING.',
          },
        }),
        feature({
          id: 'navwarn:HYDROPAC 77/26',
          kind: 'works',
          name: 'HYDROPAC 77/26',
          lat: 1.2,
          lon: 103.8,
          time: NOW - DAY,
          url: WARNINGS_URL,
          geometry: {
            type: 'lines',
            paths: [
              [
                [103.7, 1.15],
                [103.9, 1.25],
              ],
            ],
          },
          props: { series: 'HYDROPAC', issued: NOW - DAY },
        }),
      ],
    },
  });

test('navigational warnings come newest first worldwide, counted by kind', async () => {
  const marine = warnings();
  const result = await catalogOver(marine).call(
    'get_navigational_warnings',
    {},
  );
  assert.equal(
    result.summary,
    '3 navigational warnings in force worldwide; ' +
      'most by kind: drifting (1), operations (1), works (1).',
  );
  assert.deepEqual(marine.calls, [
    { dataset: 'nga-nav-warnings', params: null },
  ]);
  assert.deepEqual(
    result.data.rows.map((row) => row.name),
    ['HYDROPAC 77/26', 'NAVAREA IV 512/26', 'HYDROLANT 901/26'],
  );
  assert.deepEqual(result.data.rows[1], {
    id: 'navwarn:NAVAREA IV 512/26',
    name: 'NAVAREA IV 512/26',
    kind: 'drifting',
    lat: 36.9,
    lon: -75.2,
    series: 'NAVAREA IV',
    region: 'WESTERN NORTH ATLANTIC',
    issued: '2026-05-30T12:00:00.000Z',
    charts: '12200',
    text: 'DERELICT VESSEL ADRIFT IN 36-54N 075-12W.',
    source: 'NGA navigational warnings',
    url: WARNINGS_URL,
  });
  assert.deepEqual(result.data.by_kind.groups, [
    { value: 'drifting', count: 1 },
    { value: 'operations', count: 1 },
    { value: 'works', count: 1 },
  ]);
  assert.deepEqual(result.data.view.layers, ['sea-nav-warnings']);
  assert.equal(result.data.view.camera.altitude_m, 15_000_000);
});

test('warnings in an area are matched by their outline, nearest first, and by kind', async () => {
  const catalog = catalogOver(warnings());
  const offVirginia = { lat: 36.85, lon: -75.98, radius_km: 150 };
  const near = await catalog.call('get_navigational_warnings', {
    area: offVirginia,
  });
  assert.equal(
    near.summary,
    '2 navigational warnings in force in 150 km around 36.850, -75.980; ' +
      'most by kind: drifting (1), operations (1).',
  );
  // The area the launch warning outlines holds the center: no distance.
  assert.deepEqual(
    near.data.rows.map((row) => [row.name, row.shape, row.distance_km]),
    [
      ['HYDROLANT 901/26', 'area', 0],
      ['NAVAREA IV 512/26', undefined, near.data.rows[1].distance_km],
    ],
  );
  assert.ok(Math.abs(near.data.rows[1].distance_km - 69.6) < 1);
  assert.equal(near.data.rows[0].cancels, '2026-06-04T12:00:00.000Z');

  // None of one kind is not none at all.
  const ice = await catalog.call('get_navigational_warnings', {
    kinds: ['ice', 'drifting'],
    area: { lat: 60, lon: 0, radius_km: 50 },
  });
  assert.equal(
    ice.summary,
    '0 navigational warnings of kind ice or drifting in force in 50 km ' +
      'around 60.000, 0.000.',
  );
  const works = await catalog.call('get_navigational_warnings', {
    kinds: ['works'],
  });
  assert.match(
    works.summary,
    /^1 navigational warning of kind works in force worldwide;/,
  );
  assert.deepEqual(
    works.data.rows.map((row) => [row.name, row.shape]),
    [['HYDROPAC 77/26', 'line']],
  );
});

/** One warning naming `count` rigs, the way the parser hands them over. */
const rigWarning = (count) =>
  Array.from({ length: count }, (_, index) =>
    feature({
      id: `navwarn:NAVAREA IV 1198/26${index ? `:${index + 1}` : ''}`,
      kind: 'works',
      name: `NAVAREA IV 1198/26 ${index + 1}`,
      lat: 20 + index,
      lon: -90,
      time: NOW - DAY,
      url: WARNINGS_URL,
      props: {
        series: 'NAVAREA IV',
        number: 'NAVAREA IV 1198/26',
        issued: NOW - DAY,
        text: `RIGS ON STATION: ${index + 1}. RIG ${index + 1}.`,
        mark: `${index + 1}. RIG ${index + 1}.`,
      },
    }),
  );

test('a warning that names many places is one row that lists them', async () => {
  const other = feature({
    id: 'navwarn:NAVAREA IV 600/26',
    kind: 'navaid',
    name: 'NAVAREA IV 600/26',
    lat: 24,
    lon: -81,
    time: NOW - 3 * DAY,
    props: {
      series: 'NAVAREA IV',
      number: 'NAVAREA IV 600/26',
      issued: NOW - 3 * DAY,
      text: 'LIGHT UNLIT.',
    },
  });
  const marine = () =>
    fakeMarine({ 'nga-nav-warnings': [...rigWarning(14), other] });
  const worldwide = await catalogOver(marine()).call(
    'get_navigational_warnings',
    {},
  );
  assert.equal(
    worldwide.summary,
    '2 navigational warnings in force worldwide; ' +
      'most by kind: navaid (1), works (1).',
  );
  const [rigs, light] = worldwide.data.rows;
  assert.equal(rigs.name, 'NAVAREA IV 1198/26');
  assert.equal(rigs.id, 'navwarn:NAVAREA IV 1198/26');
  assert.equal(rigs.text, 'RIGS ON STATION: 1. RIG 1.');
  assert.equal(rigs.places_total, 14);
  assert.equal(rigs.places.length, 12, 'a row stays short');
  assert.deepEqual(rigs.places[1], { lat: 21, lon: -90, text: '2. RIG 2.' });
  assert.equal(light.name, 'NAVAREA IV 600/26');
  assert.equal(Object.hasOwn(light, 'places'), false);
  assert.equal(worldwide.data.sources[0].count, 2, 'warnings, not places');

  // In an area: only the places inside it, and the row is the nearest one.
  const near = await catalogOver(marine()).call('get_navigational_warnings', {
    area: { lat: 30.1, lon: -90, radius_km: 150 },
  });
  assert.match(near.summary, /^1 navigational warning in force in 150 km/);
  const [row] = near.data.rows;
  assert.deepEqual(
    [row.id, row.name, row.lat, row.places_total],
    ['navwarn:NAVAREA IV 1198/26:11', 'NAVAREA IV 1198/26', 30, 3],
  );
  assert.equal(row.distance_km, row.places[0].distance_km);
  assert.deepEqual(
    row.places.map((place) => place.text),
    ['11. RIG 11.', '12. RIG 12.', '10. RIG 10.'],
  );

  // The same warning reads the same way in the list of all hazards.
  const hazardList = await catalogOver(marine()).call('get_marine_hazards', {
    types: ['navigational_warnings'],
  });
  assert.equal(hazardList.summary, '2 navigational warnings worldwide.');
  assert.deepEqual(
    hazardList.data.navigational_warnings.rows,
    worldwide.data.rows,
  );
  assert.equal(hazardList.data.sources[0].count, 2);
});

test('warnings failing, or a kind that does not exist, is an error', async () => {
  await assert.rejects(
    catalogOver(fakeMarine({ 'nga-nav-warnings': httpError(502) })).call(
      'get_navigational_warnings',
      {},
    ),
    (error) =>
      error.code === 'unavailable' &&
      /nga-nav-warnings: Sea data unavailable \(HTTP 502\)/.test(error.message),
  );
  await assert.rejects(
    catalogOver(warnings()).call('get_navigational_warnings', {
      kinds: ['pirates'],
    }),
    (error) => error.code === 'invalid_arguments',
  );
});

// ── Everything a vessel is warned about, by type ──────────────────────────

const hazards = (overrides = {}) =>
  fakeMarine({
    'tsunami-bulletins': {
      label: 'US tsunami warning centers',
      features: [
        feature({
          id: 'tsunami:1',
          kind: 'information',
          name: 'Tsunami Information Statement Number 1',
          lat: 51,
          lon: -178,
          time: NOW - 2 * DAY,
          url: 'https://www.tsunami.gov/',
          props: {
            category: 'Information',
            magnitude: 6.4,
            region: 'Aleutian Islands',
            center: 'NTWC',
          },
        }),
        feature({
          id: 'tsunami:2',
          kind: 'warning',
          name: 'Tsunami Warning Number 2',
          lat: -20,
          lon: -175,
          time: NOW - HOUR,
          props: { category: 'Warning', magnitude: 8.1, region: 'Tonga' },
        }),
      ],
    },
    'gdacs-cyclones': {
      label: 'Tropical cyclones worldwide',
      features: [
        feature({
          id: 'gdacs-tc:100',
          kind: 'orange',
          name: 'EXAMPLE-26',
          lat: 15,
          lon: 135,
          time: NOW - 3 * HOUR,
          props: {
            status: 'Typhoon',
            maxWindKmh: 185,
            maxWindKn: 100,
            alert: 'Orange',
            area: 'Philippines, Japan',
            since: NOW - 5 * DAY,
            agency: 'JTWC',
          },
        }),
        // The same storm's track and forecast cone: where it reaches, for
        // the globe to draw, and not storms of their own.
        feature({
          id: 'gdacs-tc:100:cone',
          kind: 'cone',
          name: 'EXAMPLE-26',
          lat: 20,
          lon: 131,
          time: NOW - 3 * HOUR,
          geometry: {
            type: 'areas',
            rings: [
              [
                [135, 15],
                [133, 24],
                [127, 22],
              ],
            ],
          },
        }),
        feature({
          id: 'gdacs-tc:100:track',
          kind: 'track',
          name: 'EXAMPLE-26',
          lat: 14,
          lon: 137,
          time: NOW - 3 * HOUR,
          geometry: {
            type: 'lines',
            paths: [
              [
                [140, 12],
                [135, 15],
              ],
            ],
          },
        }),
      ],
    },
    'noaa-spill-incidents': {
      label: 'NOAA IncidentNews',
      features: [
        feature({
          id: 'incidentnews:3',
          kind: 'oil',
          name: 'Sheen reported offshore',
          lat: 30,
          lon: -88,
          time: NOW - 20 * DAY,
          props: { threat: 'Oil', opened: NOW - 20 * DAY },
        }),
        feature({
          id: 'incidentnews:1',
          kind: 'oil',
          name: 'Tug aground',
          lat: 37.8,
          lon: -122.4,
          time: NOW - 10 * DAY,
          url: 'https://incidentnews.noaa.gov/incident/1',
          props: {
            threat: 'Oil',
            commodity: 'Diesel',
            location: 'San Francisco Bay, CA',
            opened: NOW - 10 * DAY,
            maxReleaseGallons: 5000,
            summary: 'A tug grounded near the harbor entrance.',
          },
        }),
        feature({
          id: 'incidentnews:2',
          kind: 'chemical',
          name: 'Barge leak',
          lat: 29,
          lon: -90,
          time: NOW - 200 * DAY,
          props: { threat: 'Chemical', opened: NOW - 200 * DAY },
        }),
      ],
    },
    'ukmto-incidents': {
      label: 'UKMTO incidents',
      features: [
        feature({
          id: 'ukmto:1',
          kind: 'suspicious',
          name: 'UKMTO Warning 041/26',
          lat: 13,
          lon: 48,
          time: NOW - 4 * DAY,
          props: {
            type: 'Suspicious approach',
            place: 'Gulf of Aden',
            vesselType: 'Tanker',
            issuer: 'UKMTO',
          },
        }),
      ],
    },
    'nws-marine-hazards': {
      label: 'NWS marine hazards',
      features: [
        feature({
          id: 'nws:urn:oid:1:GLW',
          kind: 'gale',
          name: 'Gale Warning',
          lat: 37.6,
          lon: -123.2,
          time: NOW - 3 * HOUR,
          url: 'https://api.weather.gov/alerts/urn:oid:1',
          geometry: {
            type: 'areas',
            rings: [
              [
                [-124, 37.2],
                [-122.8, 37.2],
                [-122.8, 38.2],
                [-124, 38.2],
              ],
            ],
          },
          props: {
            level: 'warning',
            onset: NOW - 2 * HOUR,
            ends: NOW + 10 * HOUR,
            office: 'MTR',
            alertId: 'urn:oid:1',
            zones: ['PZZ545'],
          },
        }),
        feature({
          id: 'nws:urn:oid:2:SCY',
          kind: 'small-craft',
          name: 'Small Craft Advisory',
          lat: 41.5,
          lon: -70.5,
          time: NOW - HOUR,
          geometry: {
            type: 'areas',
            rings: [
              [
                [-71, 41],
                [-70, 41],
                [-70, 42],
                [-71, 42],
              ],
            ],
          },
          props: {
            level: 'advisory',
            ends: NOW + 5 * HOUR,
            alertId: 'urn:oid:2',
          },
        }),
      ],
    },
    // A warning's own words are asked for one alert at a time.
    'nws-alert': ({ id, lat, lon }) => [
      feature({
        id: `nws-alert:${id}`,
        lat,
        lon,
        time: NOW,
        props: {
          summary: `Forecast for ${id}.`,
          areas: 'Coastal waters',
          severity: 'Moderate',
          sender: 'NWS',
        },
      }),
    ],
    'uscg-local-notices': {
      label: 'USCG Local Notices to Mariners',
      features: [
        feature({
          id: 'uscg-lnm:7',
          kind: 'hazard',
          name: 'Sunken vessel',
          lat: 37.82,
          lon: -122.42,
          time: NOW - 400 * DAY,
          props: {
            category: 'Wreck',
            waterway: 'San Francisco Bay',
            begins: NOW - 400 * DAY,
            note: 'Marked by a lighted buoy.',
          },
        }),
      ],
    },
    'nga-nav-warnings': {
      label: 'NGA navigational warnings',
      features: [
        feature({
          id: 'navwarn:HYDROPAC 100/26',
          kind: 'operations',
          name: 'HYDROPAC 100/26',
          lat: 20,
          lon: -150,
          time: NOW - 200 * DAY,
          props: {
            series: 'HYDROPAC',
            issued: NOW - 200 * DAY,
            text: 'HAZARDOUS OPERATIONS.',
          },
        }),
      ],
    },
    ...overrides,
  });
const farallones = {
  resolve: async () => ({
    name: 'Gulf of the Farallones',
    bounds: { west: -123.5, south: 37, east: -122, north: 38.5 },
  }),
};

const HAZARD_LAYERS = [
  'sea-marine-warnings',
  'sea-local-notices',
  'sea-nav-warnings',
  'sea-cyclones',
  'sea-tsunami',
  'sea-security',
  'sea-spills',
];
const HAZARD_LISTS = [
  'weather_warnings',
  'local_notices',
  'navigational_warnings',
  'tropical_cyclones',
  'tsunami_bulletins',
  'security_incidents',
  'spill_responses',
];
const iso = (ms) => new Date(ms).toISOString();
const ids = (list) => list.rows.map((row) => row.id);

test('marine hazards worldwide are listed by type, newest first, with what each card shows', async () => {
  const marine = hazards();
  const result = await catalogOver(marine).call('get_marine_hazards', {});
  assert.equal(
    result.summary,
    '2 marine weather warnings, 1 local notice to mariners, ' +
      '1 navigational warning, 1 tropical cyclone and 2 latest tsunami ' +
      'bulletins worldwide; in the last 90 days, 1 security incident and 2 ' +
      'spill responses. Tsunami warning in effect: Tsunami Warning Number 2.',
  );
  assert.deepEqual(Object.keys(result.data), [
    'view',
    ...HAZARD_LISTS,
    'sources',
  ]);
  // Only a log looks back: the other lists are as of now.
  assert.deepEqual(
    HAZARD_LISTS.filter((type) => result.data[type].since),
    ['security_incidents', 'spill_responses'],
  );
  assert.equal(result.data.spill_responses.since, iso(NOW - 90 * DAY));
  assert.deepEqual(
    [...result.data.view.layers].sort(),
    [...HAZARD_LAYERS].sort(),
  );

  // In force now, whenever issued: nothing is dropped for its age.
  assert.deepEqual(ids(result.data.local_notices), ['uscg-lnm:7']);
  assert.deepEqual(ids(result.data.navigational_warnings), [
    'navwarn:HYDROPAC 100/26',
  ]);
  // Logs keep to the days asked for.
  assert.deepEqual(ids(result.data.spill_responses), [
    'incidentnews:1',
    'incidentnews:3',
  ]);
  assert.deepEqual(ids(result.data.tsunami_bulletins), [
    'tsunami:2',
    'tsunami:1',
  ]);

  // A warning is its outline, what the list says of it, and its own words.
  assert.deepEqual(result.data.weather_warnings.rows[0], {
    id: 'nws:urn:oid:2:SCY',
    name: 'Small Craft Advisory',
    kind: 'small-craft',
    lat: 41.5,
    lon: -70.5,
    shape: 'area',
    ends: iso(NOW + 5 * HOUR),
    time: iso(NOW - HOUR),
    level: 'advisory',
    alert_id: 'urn:oid:2',
    source: 'NWS marine hazards',
    summary: 'Forecast for urn:oid:2.',
    areas: 'Coastal waters',
    sender: 'NWS',
    severity: 'Moderate',
  });
  assert.deepEqual(
    marine.calls
      .filter((call) => call.dataset === 'nws-alert')
      .map((call) => call.params),
    [
      { id: 'urn:oid:2', lat: 41.5, lon: -70.5 },
      { id: 'urn:oid:1', lat: 37.6, lon: -123.2 },
    ],
  );

  // A storm is one record: its track and cone are not storms of their own.
  assert.deepEqual(result.data.tropical_cyclones.rows, [
    {
      id: 'gdacs-tc:100',
      name: 'EXAMPLE-26',
      kind: 'orange',
      lat: 15,
      lon: 135,
      status: 'Typhoon',
      max_wind_kn: 100,
      max_wind_kmh: 185,
      alert: 'Orange',
      area: 'Philippines, Japan',
      since: iso(NOW - 5 * DAY),
      time: iso(NOW - 3 * HOUR),
      agency: 'JTWC',
      source: 'Tropical cyclones worldwide',
    },
  ]);
  assert.deepEqual(result.data.security_incidents.rows[0], {
    id: 'ukmto:1',
    name: 'UKMTO Warning 041/26',
    kind: 'suspicious',
    lat: 13,
    lon: 48,
    time: iso(NOW - 4 * DAY),
    place: 'Gulf of Aden',
    vessel_type: 'Tanker',
    type: 'Suspicious approach',
    issuer: 'UKMTO',
    source: 'UKMTO incidents',
  });
  assert.deepEqual(
    result.data.sources.map((source) => [source.dataset, source.count]),
    [
      ['nws-marine-hazards', 2],
      ['uscg-local-notices', 1],
      ['nga-nav-warnings', 1],
      ['gdacs-cyclones', 1],
      ['tsunami-bulletins', 2],
      ['ukmto-incidents', 1],
      ['noaa-spill-incidents', 2],
    ],
  );
});

test('an area narrows each list to it: a storm where its cone reaches, a tsunami bulletin anywhere', async () => {
  const marine = hazards();
  const result = await catalogOver(marine, { places: farallones }).call(
    'get_marine_hazards',
    { area: { place: 'Gulf of the Farallones' } },
  );
  assert.equal(
    result.summary,
    '1 marine weather warning, 1 local notice to mariners, ' +
      '0 navigational warnings, 0 tropical cyclones and 2 latest tsunami ' +
      'bulletins for Gulf of the Farallones; in the last 90 days, 0 security ' +
      'incidents and 1 spill response. Tsunami warning in effect: Tsunami ' +
      'Warning Number 2.',
  );
  // A warning is matched by its outline, and measured to its edge.
  const [gale] = result.data.weather_warnings.rows;
  assert.equal(gale.id, 'nws:urn:oid:1:GLW');
  assert.ok(gale.distance_km < 10);
  assert.equal(gale.summary, 'Forecast for urn:oid:1.');
  assert.deepEqual(ids(result.data.spill_responses), ['incidentnews:1']);
  // A bulletin's distance says nothing about who it is for.
  assert.deepEqual(ids(result.data.tsunami_bulletins), [
    'tsunami:2',
    'tsunami:1',
  ]);
  // Lists matched by a record's own place are asked for the area; a storm
  // and a tsunami are read whole, since they reach beyond their own point.
  const asked = (dataset) =>
    marine.calls.find((call) => call.dataset === dataset).params;
  assert.deepEqual(asked('nws-marine-hazards'), {
    bbox: '-123.5,37,-122,38.5',
  });
  assert.deepEqual(asked('noaa-spill-incidents'), {
    bbox: '-123.5,37,-122,38.5',
  });
  assert.equal(asked('gdacs-cyclones'), null);
  assert.equal(asked('tsunami-bulletins'), null);

  // 780 km from the storm's center, inside its forecast cone.
  const ahead = await catalogOver(hazards()).call('get_marine_hazards', {
    area: { lat: 22, lon: 131, radius_km: 150 },
    types: ['tropical_cyclones'],
  });
  assert.equal(
    ahead.summary,
    '1 tropical cyclone for 150 km around 22.000, 131.000.',
  );
  const [storm] = ahead.data.tropical_cyclones.rows;
  assert.equal(storm.id, 'gdacs-tc:100');
  assert.ok(storm.distance_km > 150);
});

test('types, days and limit choose the lists, how far back the logs look and how long each is', async () => {
  const marine = hazards();
  const result = await catalogOver(marine).call('get_marine_hazards', {
    types: ['spill_responses', 'local_notices'],
    days: 365,
    limit: 1,
  });
  assert.equal(
    result.summary,
    '1 local notice to mariners worldwide; in the last 365 days, 3 spill responses.',
  );
  assert.deepEqual(Object.keys(result.data), [
    'view',
    'local_notices',
    'spill_responses',
    'sources',
  ]);
  const { rows, ...counts } = result.data.spill_responses;
  assert.deepEqual(counts, {
    since: iso(NOW - 365 * DAY),
    total: 3,
    returned: 1,
    truncated: true,
  });
  assert.deepEqual(
    rows.map((row) => row.id),
    ['incidentnews:1'],
  );
  // Only what was asked for is read, or shown.
  assert.deepEqual(
    marine.calls.map((call) => call.dataset),
    ['uscg-local-notices', 'noaa-spill-incidents'],
  );
  assert.deepEqual([...result.data.view.layers].sort(), [
    'sea-local-notices',
    'sea-spills',
  ]);

  const inForce = await catalogOver(hazards()).call('get_marine_hazards', {
    types: ['navigational_warnings'],
  });
  assert.equal(inForce.summary, '1 navigational warning worldwide.');
  await assert.rejects(
    catalogOver(hazards()).call('get_marine_hazards', { types: ['pirates'] }),
    (error) => error.code === 'invalid_arguments',
  );
});

test('each log says how far back it goes, whatever was asked', async () => {
  const far = await catalogOver(hazards()).call('get_marine_hazards', {
    types: ['security_incidents', 'spill_responses'],
    days: 1095,
  });
  // UKMTO's list holds a year, NOAA's three.
  assert.equal(
    far.summary,
    'In the last 365 days, 1 security incident worldwide; ' +
      'in the last 1095 days, 3 spill responses.',
  );
  assert.equal(far.data.security_incidents.since, iso(NOW - 365 * DAY));
  assert.equal(far.data.spill_responses.since, iso(NOW - 1095 * DAY));
  const today = await catalogOver(hazards()).call('get_marine_hazards', {
    types: ['spill_responses'],
    days: 1,
  });
  assert.equal(today.summary, 'In the last day, 0 spill responses worldwide.');
});

test('a tsunami bulletin is listed whenever it was sent, and in effect only while recent', async () => {
  const bulletins = (time) =>
    catalogOver(
      hazards({
        'tsunami-bulletins': [
          feature({
            id: 'tsunami:9',
            kind: 'warning',
            name: 'Tsunami Warning Number 4',
            lat: 10,
            lon: 170,
            time,
          }),
        ],
      }),
    ).call('get_marine_hazards', { types: ['tsunami_bulletins'], days: 1 });
  const old = await bulletins(NOW - 200 * DAY);
  assert.equal(old.summary, '1 latest tsunami bulletin worldwide.');
  assert.equal(old.data.tsunami_bulletins.returned, 1);
  assert.match((await bulletins(NOW - 2 * HOUR)).summary, /in effect/);
  // A feed that gives no time leaves nothing to say it is over by.
  assert.match((await bulletins(null)).summary, /in effect/);
});

test('every list is short unless a limit asks for more', async () => {
  const spills = Array.from({ length: 12 }, (_, index) =>
    feature({
      id: `incidentnews:${index}`,
      kind: 'oil',
      lat: 30,
      lon: -88,
      time: NOW - index * DAY,
    }),
  );
  const listed = async (args) => {
    const { data } = await catalogOver(
      hazards({ 'noaa-spill-incidents': spills }),
    ).call('get_marine_hazards', args);
    const { total, returned, truncated } = data.spill_responses;
    return [total, returned, truncated];
  };
  assert.deepEqual(await listed({}), [12, 5, true]);
  assert.deepEqual(await listed({ limit: 10 }), [12, 10, true]);
  assert.deepEqual(await listed({ limit: 50 }), [12, 12, false]);
});

test('a list whose source is slow is left, and said to be unknown rather than empty', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const answering = hazards();
  let asked = 0;
  const marine = {
    getDataset(dataset, options) {
      if (dataset !== 'gdacs-cyclones')
        return answering.getDataset(dataset, options);
      asked += 1;
      return new Promise(() => {});
    },
  };
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const reading = catalogOver(marine).call('get_marine_hazards', {});
  await settle();
  t.mock.timers.tick(8_000);
  const result = await reading;
  assert.equal(
    result.summary,
    '2 marine weather warnings, 1 local notice to mariners, 1 navigational ' +
      'warning and 2 latest tsunami bulletins worldwide; in the last 90 ' +
      'days, 1 security incident and 2 spill responses. Unknown: tropical ' +
      'cyclones. Tsunami warning in effect: Tsunami Warning Number 2. ' +
      'gdacs-cyclones did not answer in time: ask again shortly.',
  );
  assert.deepEqual(result.data.tropical_cyclones, {
    total: null,
    returned: 0,
    truncated: null,
    rows: [],
  });

  // Asked for alone there is nothing else to give, so it is waited for longer.
  let settled = false;
  const alone = catalogOver(marine)
    .call('get_marine_hazards', { types: ['tropical_cyclones'] })
    .finally(() => {
      settled = true;
    });
  await settle();
  t.mock.timers.tick(29_000);
  await settle();
  assert.equal(asked, 2);
  assert.equal(settled, false);
  t.mock.timers.tick(1_000);
  await assert.rejects(alone, { code: 'retry_later' });
});

test("a warning's own words are not waited for long", async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  // Awaited, an answer with a `then` that calls nothing back never comes.
  const never = () => ({ then() {} });
  const reading = catalogOver(hazards({ 'nws-alert': never })).call(
    'get_marine_hazards',
    { types: ['weather_warnings'] },
  );
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(8_000);
  const [warning] = (await reading).data.weather_warnings.rows;
  assert.equal(warning.alert_id, 'urn:oid:2');
  assert.equal(warning.summary, undefined);
});

test('a list whose source does not answer is unknown and named; nothing answering is an error', async () => {
  const result = await catalogOver(
    hazards({
      // An app older than the dataset answers 404 for it.
      'nws-marine-hazards': undefined,
      'ukmto-incidents': httpError(502),
    }),
  ).call('get_marine_hazards', {});
  assert.equal(
    result.summary,
    '1 local notice to mariners, 1 navigational warning, 1 tropical cyclone ' +
      'and 2 latest tsunami bulletins worldwide; in the last 90 days, 2 ' +
      'spill responses. Unknown: marine weather warnings and security ' +
      'incidents. Tsunami warning in effect: Tsunami Warning Number 2. No ' +
      'answer from nws-marine-hazards, ukmto-incidents.',
  );
  assert.deepEqual(result.data.security_incidents, {
    since: iso(NOW - 90 * DAY),
    total: null,
    returned: 0,
    truncated: null,
    rows: [],
  });
  assert.deepEqual(
    result.data.sources.find(
      (source) => source.dataset === 'nws-marine-hazards',
    ),
    {
      dataset: 'nws-marine-hazards',
      name: 'nws-marine-hazards',
      error: 'this app does not serve it',
    },
  );

  // A warning whose own words do not come is still listed.
  const wordless = await catalogOver(
    hazards({ 'nws-alert': httpError(502) }),
  ).call('get_marine_hazards', { types: ['weather_warnings'] });
  const [warning] = wordless.data.weather_warnings.rows;
  assert.equal(warning.alert_id, 'urn:oid:2');
  assert.equal(warning.summary, undefined);

  await assert.rejects(
    catalogOver(fakeMarine({})).call('get_marine_hazards', {}),
    (error) =>
      error.code === 'unavailable' &&
      /nws-marine-hazards: this app does not serve it/.test(error.message),
  );
  const limited = Object.fromEntries(
    layerDatasets(HAZARD_LAYERS).map((dataset) => [dataset, httpError(429)]),
  );
  await assert.rejects(
    catalogOver(fakeMarine(limited)).call('get_marine_hazards', {}),
    (error) => error.code === 'retry_later' && error.retryAfterSeconds === 15,
  );
});

// ── Cyclones in the US centers' basins ────────────────────────────────────

test('the US cyclone list names its basins and the tool for the others', async () => {
  const cyclones = {
    getSnapshot: async () => ({
      storms: [
        {
          id: 'al012026',
          name: 'Alpha',
          position: { latitude: 25, longitude: -70 },
          windKt: 65,
        },
      ],
    }),
  };
  const call = (tool, args) =>
    composeCatalog({ tools: [tool], services: { cyclones } }).call(
      'get_cyclones',
      args,
    );
  const covers =
    ' This covers only the Atlantic and the eastern and central North ' +
    'Pacific; get_marine_hazards covers every basin.';
  const everywhere = await call(getUsCyclones, {});
  assert.equal(
    everywhere.summary,
    `1 active tropical cyclone; strongest Alpha at 65 kt.${covers}`,
  );
  assert.equal(
    (await call(getUsCyclones, { area: { place: 'Bay of Bengal' } })).summary,
    '0 active tropical cyclones in the Bay of Bengal (approximate box).' +
      covers,
  );
  // Only the words differ from Core's tool.
  const core = await call(getCyclones, {});
  assert.deepEqual(everywhere.data, core.data);
  assert.equal(core.summary + covers, everywhere.summary);
  // The type it sends an assistant to is one get_marine_hazards takes.
  const [, type] = getUsCyclones.description.match(/types \["(\w+)"\]/);
  assert.ok(
    getMarineHazards.inputSchema.properties.types.items.enum.includes(type),
  );
});
