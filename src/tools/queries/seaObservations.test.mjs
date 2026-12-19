import assert from 'node:assert/strict';
import test from 'node:test';
import {
  fakeMarine,
  feature,
  httpError,
  neverLoaded,
} from './seaTestDoubles.mjs';

// Sea layers exist only in the sea edition, which the layer registry reads
// as it loads: name the edition before loading anything that reaches it.
process.env.GEV_EDITION = 'poseidon';
const { composeCatalog } = await import('../catalog.js');
const { layerDatasets } = await import('./seaData.js');
const { getBuoyObservations, getSeaConditions, getTides, parseTideLine } =
  await import('./seaObservations.js');

const catalogOver = (marine, services = {}) =>
  composeCatalog({
    tools: [getBuoyObservations, getTides, getSeaConditions],
    services: { marine, ...services },
  });

// ── Buoys ─────────────────────────────────────────────────────────────────

const OBSERVED = Date.UTC(2026, 5, 1, 11, 50);
const buoys = () =>
  fakeMarine({
    'ndbc-buoys': {
      label: 'NDBC stations',
      attribution: 'NOAA National Data Buoy Center',
      features: [
        feature({
          id: 'ndbc:FTPC1',
          kind: 'fixed',
          name: 'FTPC1 · Fort Point',
          lat: 37.81,
          lon: -122.47,
          time: OBSERVED,
          props: { station: 'FTPC1', windSpeed: 4.1, airTemp: 14.2 },
        }),
        feature({
          id: 'ndbc:46026',
          kind: 'buoy',
          name: '46026 · San Francisco',
          lat: 37.75,
          lon: -122.84,
          time: OBSERVED,
          url: 'https://www.ndbc.noaa.gov/station_page.php?station=46026',
          props: {
            station: '46026',
            owner: 'NDBC',
            waveHeight: 2.1,
            wavePeriod: 12,
            waveDir: 290,
            windSpeed: 7.2,
            windDir: 310,
            pressure: 1018.2,
            waterTemp: 12.4,
          },
        }),
        // Listed, with nothing measured lately.
        feature({
          id: 'ndbc:46237',
          kind: 'buoy',
          name: '46237 · San Francisco Bar',
          lat: 37.79,
          lon: -122.63,
          props: { station: '46237' },
        }),
        feature({
          id: 'ndbc:51001',
          kind: 'buoy',
          name: '51001 · Northwestern Hawaii',
          lat: 24.45,
          lon: -162,
          props: { station: '51001', waveHeight: 3 },
        }),
      ],
    },
  });
const farallones = {
  resolve: async () => ({
    name: 'Gulf of the Farallones',
    bounds: { west: -123.5, south: 37, east: -122, north: 38.5 },
  }),
};

test('buoy readings in an area come nearest first, without the silent stations', async () => {
  const marine = buoys();
  const result = await catalogOver(marine, { places: farallones }).call(
    'get_buoy_observations',
    { area: { place: 'Gulf of the Farallones' } },
  );
  assert.equal(
    result.summary,
    '2 stations reporting in Gulf of the Farallones; nearest 46026 · San ' +
      'Francisco, 7.9 km from its center: waves 2.1 m, wind 7.2 m/s, water ' +
      '12.4 °C, 1018.2 hPa. 1 more station there is not reporting.',
  );
  assert.deepEqual(marine.calls, [
    { dataset: 'ndbc-buoys', params: { bbox: '-123.5,37,-122,38.5' } },
  ]);
  assert.deepEqual(result.data.rows[0], {
    id: 'ndbc:46026',
    name: '46026 · San Francisco',
    kind: 'buoy',
    lat: 37.75,
    lon: -122.84,
    distance_km: 7.9,
    station: '46026',
    observed_at: '2026-06-01T11:50:00.000Z',
    wave_height_m: 2.1,
    dominant_wave_period_s: 12,
    waves_from_deg: 290,
    wind_speed_mps: 7.2,
    wind_from_deg: 310,
    pressure_hpa: 1018.2,
    water_temp_c: 12.4,
    owner: 'NDBC',
    source: 'NDBC stations',
    url: 'https://www.ndbc.noaa.gov/station_page.php?station=46026',
  });
  assert.deepEqual(
    result.data.rows.map((row) => row.station),
    ['46026', 'FTPC1'],
  );
  assert.equal(result.data.silent_stations, 1);
  assert.deepEqual(result.data.view.layers, ['sea-buoys']);
  assert.equal(result.data.sources[0].count, 2);
});

test('buoy observations need an area and an answer', async () => {
  await assert.rejects(
    catalogOver(buoys()).call('get_buoy_observations', {}),
    (error) => error.code === 'invalid_arguments',
  );
  await assert.rejects(
    catalogOver(fakeMarine({ 'ndbc-buoys': httpError(502) })).call(
      'get_buoy_observations',
      { area: { lat: 37.8, lon: -122.5, radius_km: 50 } },
    ),
    (error) => error.code === 'unavailable',
  );
  const empty = await catalogOver(buoys()).call('get_buoy_observations', {
    area: { bbox: [0, 52, 6, 58] },
  });
  assert.equal(empty.summary, '0 stations reporting in the requested box.');
});

// ── Tides ─────────────────────────────────────────────────────────────────

const LEVEL_AT = Date.UTC(2026, 5, 1, 11, 54);
const STATION_URL =
  'https://tidesandcurrents.noaa.gov/stationhome.html?id=9414290';
const tideStations = (detail) =>
  fakeMarine({
    'coops-stations': {
      label: 'NOAA CO-OPS stations',
      features: [
        feature({
          id: 'coops:9414290',
          kind: 'waterlevel',
          name: 'San Francisco, CA',
          lat: 37.806,
          lon: -122.466,
          url: STATION_URL,
          props: {
            station: '9414290',
            state: 'CA',
            timezone: 'PST',
            tideType: 'Mixed',
          },
        }),
        feature({
          id: 'coops:9414750',
          kind: 'waterlevel',
          name: 'Alameda, CA',
          lat: 37.772,
          lon: -122.3,
          props: { station: '9414750', state: 'CA' },
        }),
      ],
    },
    'ioc-sea-level': {
      label: 'IOC sea level monitoring',
      features: [
        // The same gauge as NOAA's San Francisco station, relayed by the IOC.
        feature({
          id: 'ioc:ftpt',
          kind: 'gauge',
          name: 'Fort Point',
          lat: 37.8065,
          lon: -122.4655,
          props: { station: 'ftpt', gaugeLevel: 1.9, source: 'IOC' },
        }),
        feature({
          id: 'ioc:hmb',
          kind: 'gauge',
          name: 'Half Moon Bay',
          lat: 37.5,
          lon: -122.48,
          props: { station: 'hmb', gaugeLevel: 1.4, source: 'IOC' },
        }),
        feature({
          id: 'ioc:tanj',
          kind: 'gauge',
          name: 'Tanjong Pagar',
          lat: 1.262,
          lon: 103.853,
          time: OBSERVED,
          props: {
            station: 'tanj',
            country: 'Singapore',
            gaugeLevel: 2.31,
            sensor: 'rad',
            source: 'IOC',
          },
        }),
      ],
    },
    'coops-station':
      detail ??
      (({ id }) =>
        id === '9414290'
          ? {
              label: 'NOAA CO-OPS station',
              features: [
                feature({
                  id: 'coops-station:9414290',
                  kind: 'waterlevel',
                  name: '9414290',
                  lat: 0,
                  lon: 0,
                  time: LEVEL_AT,
                  props: {
                    station: '9414290',
                    waterLevel: 1.234,
                    tide1: 'High 1.83 m · 06-01 14:05Z',
                    tide2: 'Low 0.21 m · 06-01 20:40Z',
                    tide3: 'High 1.52 m · 06-02 03:12Z',
                    waterTemp: 13.1,
                    windSpeed: 5.5,
                    windDir: 270,
                    pressure: 1016.4,
                  },
                }),
              ],
            }
          : {
              label: 'NOAA CO-OPS station',
              ...neverLoaded('Station has no live readings'),
            }),
  });

test('a tide station by id gives its live level and the next high and low waters', async () => {
  const marine = tideStations();
  const result = await catalogOver(marine).call('get_tides', {
    station: '9414290',
  });
  assert.equal(
    result.summary,
    'San Francisco, CA: water level 1.23 m above MLLW at 06-01 11:54Z; ' +
      'next high 1.83 m at 06-01 14:05Z, then low 0.21 m at 06-01 20:40Z.',
  );
  // The station lists are whole-world; the detail is asked for by id.
  assert.deepEqual(marine.calls, [
    { dataset: 'coops-stations', params: null },
    { dataset: 'ioc-sea-level', params: null },
    { dataset: 'coops-station', params: { id: '9414290' } },
  ]);
  const { view, nearby, sources, ...data } = result.data;
  assert.deepEqual(data, {
    station: {
      id: 'coops:9414290',
      name: 'San Francisco, CA',
      kind: 'waterlevel',
      lat: 37.806,
      lon: -122.466,
      station: '9414290',
      state: 'CA',
      station_type: 'Mixed',
      timezone: 'PST',
      source: 'NOAA CO-OPS stations',
      url: STATION_URL,
    },
    observed_at: '2026-06-01T11:54:00.000Z',
    water_level_m: 1.23,
    water_temp_c: 13.1,
    wind_speed_mps: 5.5,
    wind_from_deg: 270,
    pressure_hpa: 1016.4,
    datum: 'MLLW',
    // The year is the year the answer was read.
    next_tides: [
      { type: 'high', height_m: 1.83, time: '2026-06-01T14:05:00.000Z' },
      { type: 'low', height_m: 0.21, time: '2026-06-01T20:40:00.000Z' },
      { type: 'high', height_m: 1.52, time: '2026-06-02T03:12:00.000Z' },
    ],
  });
  // Nearest first from the station. The IOC's relay of this very gauge is
  // not a second station: the layer catalog merges it away.
  assert.deepEqual(
    nearby.map((row) => [row.name, row.source]),
    [
      ['Alameda, CA', 'NOAA CO-OPS stations'],
      ['Half Moon Bay', 'IOC sea level monitoring'],
      ['Tanjong Pagar', 'IOC sea level monitoring'],
    ],
  );
  assert.ok(nearby[0].distance_km > 14 && nearby[0].distance_km < 16);
  assert.deepEqual(view.layers, ['sea-tides']);
  assert.deepEqual(
    [view.camera.lat, view.camera.lon, view.camera.altitude_m],
    [37.806, -122.466, 120_000],
  );
  assert.deepEqual(
    sources.map((source) => [source.dataset, source.count]),
    [
      ['coops-stations', 1],
      ['ioc-sea-level', 0],
      ['coops-station', 1],
    ],
  );
});

test('the nearest station with predictions is preferred to a nearer bare gauge', async () => {
  const result = await catalogOver(tideStations()).call('get_tides', {
    location: { lat: 37.5, lon: -122.48 },
  });
  assert.equal(result.data.station.station, '9414290');
  assert.ok(Math.abs(result.data.station.distance_km - 34) < 1);
  assert.match(
    result.summary,
    /^San Francisco, CA, 34(\.\d)? km away: water level 1\.23 m above MLLW/,
  );
  // The gauge that was nearer still is listed first among the others.
  assert.deepEqual(
    [result.data.nearby[0].name, result.data.nearby[0].distance_km],
    ['Half Moon Bay', 0],
  );
});

test('away from NOAA stations the nearest IOC gauge answers with its own level', async () => {
  const marine = tideStations();
  const result = await catalogOver(marine).call('get_tides', {
    location: { lat: 1.26, lon: 103.85 },
  });
  assert.equal(
    result.summary,
    'Tanjong Pagar, 0.4 km away: the gauge reads 2.31 m against its own zero ' +
      'at 06-01 11:50Z; this gauge has no tide predictions.',
  );
  assert.deepEqual(
    [
      result.data.station.country,
      result.data.observed_at,
      result.data.gauge_level_m,
      result.data.sensor,
      result.data.datum,
      result.data.next_tides,
    ],
    ['Singapore', '2026-06-01T11:50:00.000Z', 2.31, 'rad', undefined, []],
  );
  // A gauge has no detail to ask for.
  assert.ok(marine.calls.every((call) => call.dataset !== 'coops-station'));
  // By its code, too.
  const coded = await catalogOver(tideStations()).call('get_tides', {
    station: 'TANJ',
  });
  assert.equal(coded.data.station.id, 'ioc:tanj');
});

test('a station with nothing live still answers, saying so', async () => {
  const result = await catalogOver(tideStations()).call('get_tides', {
    station: '9414750',
  });
  assert.equal(
    result.summary,
    'Alameda, CA: no live water level; no tide predictions came back.' +
      ' NOAA CO-OPS station: Station has no live readings.',
  );
  assert.deepEqual(
    [result.data.observed_at, result.data.next_tides, result.data.datum],
    [null, [], undefined],
  );
  assert.deepEqual(result.data.sources.at(-1), {
    dataset: 'coops-station',
    name: 'NOAA CO-OPS station',
    error: 'Station has no live readings',
  });
});

test('tides need one station or one location that a station is near', async () => {
  const catalog = catalogOver(tideStations());
  for (const args of [
    {},
    { station: '9414290', location: { lat: 37.8, lon: -122.4 } },
  ])
    await assert.rejects(
      catalog.call('get_tides', args),
      (error) =>
        error.code === 'invalid_arguments' &&
        /either station .* or location/.test(error.message),
    );
  await assert.rejects(
    catalog.call('get_tides', { station: '1234567' }),
    (error) =>
      error.code === 'invalid_arguments' &&
      /No tide station has the id "1234567"/.test(error.message),
  );
  // Mid-Pacific: the nearest station is named, with how far it is.
  await assert.rejects(
    catalog.call('get_tides', { location: { lat: 20, lon: -150 } }),
    (error) =>
      error.code === 'unsupported' &&
      /^No tide station within 300 km of 20\.0000, -150\.0000; the nearest is Half Moon Bay \(hmb\), \d+ km away$/.test(
        error.message,
      ),
  );
  await assert.rejects(
    catalogOver(fakeMarine()).call('get_tides', { station: '9414290' }),
    (error) => error.code === 'unavailable',
  );
  // The app's own rate limit on the detail is worth a retry.
  await assert.rejects(
    catalogOver(tideStations(httpError(429))).call('get_tides', {
      station: '9414290',
    }),
    (error) => error.code === 'retry_later' && error.retryAfterSeconds === 15,
  );
});

test("a station card's tide line is read back into numbers, in the right year", () => {
  const newYearsEve = Date.UTC(2026, 11, 31, 22);
  assert.deepEqual(parseTideLine('High 1.83 m · 12-31 23:50Z', newYearsEve), {
    type: 'high',
    height_m: 1.83,
    time: '2026-12-31T23:50:00.000Z',
  });
  // Predictions run on past midnight into the next year.
  assert.deepEqual(parseTideLine('Low -0.12 m · 01-01 05:10Z', newYearsEve), {
    type: 'low',
    height_m: -0.12,
    time: '2027-01-01T05:10:00.000Z',
  });
  assert.equal(
    parseTideLine('High -- m · 06-01 14:05Z', LEVEL_AT).height_m,
    null,
  );
  assert.equal(parseTideLine('High tide soon', LEVEL_AT), null);
  assert.equal(parseTideLine(undefined, LEVEL_AT), null);
});

// ── Sea conditions ────────────────────────────────────────────────────────

const MODEL_TIME = Date.UTC(2026, 5, 1, 11);
const atSea = ({ lat, lon }) => ({
  label: 'Sea conditions at a point',
  attribution: 'Open-Meteo · NOAA NCEI global relief',
  features: [
    feature({
      id: `sea-point:${lat},${lon}`,
      kind: 'moderate',
      lat,
      lon,
      time: MODEL_TIME,
      props: {
        waveHeight: 1.8,
        waveDir: 290,
        wavePeriod: 9,
        swellHeight: 1.2,
        seaTemp: 15.2,
        currentKn: 0.84,
        currentDir: 95,
        depth: 85,
        windKn: 14,
        windDir: 300,
        gustKn: 21,
        pressure: 1012.4,
        waveHeightMax24h: 2.6,
        atSea: true,
      },
    }),
  ],
});
const cell = (lat, lon, kind, waveHeight, seaTemp) =>
  feature({
    id: `sea-state:${lat},${lon}`,
    kind,
    lat,
    lon,
    time: MODEL_TIME,
    props: { waveHeight, seaTemp },
  });
const grid = [
  cell(35.7, -5.8, 'slight', 1, 16.1),
  cell(36, -5.5, 'moderate', 1.6, 15.8),
  cell(36.3, -5.2, 'rough', 2.9, 15.2),
  // Sampled inside the box asked for, outside the circle a radius area is.
  cell(39, -5.5, 'high', 7, 14),
];
/** The stations looked for around a point: none, unless a test places some. */
const NEARBY = layerDatasets(['sea-buoys', 'sea-tides']);
const sea = (overrides = {}) =>
  fakeMarine({
    'sea-point': atSea,
    'sea-state': { label: 'Open-Meteo marine', features: grid },
    ...Object.fromEntries(NEARBY.map((dataset) => [dataset, []])),
    ...overrides,
  });

test('conditions at a point give waves, swell, current, wind and depth', async () => {
  const marine = sea();
  const result = await catalogOver(marine).call('get_sea_conditions', {
    location: { lat: 35.95, lon: -5.6 },
  });
  assert.equal(
    result.summary,
    '35.9500, -5.6000: waves 1.8 m every 9 s, swell 1.2 m, wind 14 kn, ' +
      'current 0.84 kn, sea 15.2 °C, 85 m deep.',
  );
  // One point asked for, then the stations around it; no grid without an area.
  assert.deepEqual(marine.calls[0], {
    dataset: 'sea-point',
    params: { lat: 35.95, lon: -5.6 },
  });
  assert.deepEqual(
    marine.calls.slice(1).map((call) => call.dataset),
    NEARBY,
  );
  const { view, sources, ...data } = result.data;
  assert.deepEqual(data, {
    point: { label: '35.9500, -5.6000', lat: 35.95, lon: -5.6 },
    at_sea: true,
    sea_state: 'moderate',
    conditions: {
      model_time: '2026-06-01T11:00:00.000Z',
      wave_height_m: 1.8,
      waves_from_deg: 290,
      wave_period_s: 9,
      swell_height_m: 1.2,
      wave_height_max_24h_m: 2.6,
      current_kn: 0.84,
      current_toward_deg: 95,
      sea_surface_temp_c: 15.2,
      wind_kn: 14,
      wind_from_deg: 300,
      gust_kn: 21,
      pressure_hpa: 1012.4,
      water_depth_m: 85,
    },
    nearest_buoy: null,
    nearest_tide_station: null,
  });
  assert.deepEqual(view.layers, ['sea-state']);
  assert.deepEqual(
    [view.camera.lat, view.camera.lon, view.camera.altitude_m],
    [35.95, -5.6, 800_000],
  );
  assert.deepEqual(sources[0], {
    dataset: 'sea-point',
    name: 'Sea conditions at a point',
    attribution: 'Open-Meteo · NOAA NCEI global relief',
    count: 1,
    fetched_at: '2026-06-01T12:00:00.000Z',
  });
  assert.deepEqual(
    sources.slice(1).map((source) => [source.dataset, source.count]),
    NEARBY.map((dataset) => [dataset, 0]),
  );
});

test('the nearest reporting buoy and tide station are named beside the model', async () => {
  const buoy = (id, lat, props) =>
    feature({ id, name: id, lat, lon: -5.6, time: OBSERVED, props });
  const stations = {
    'ndbc-buoys': {
      label: 'NDBC stations',
      features: [
        // Nearest of all, with nothing to report.
        buoy('SILNT', 35.96, { station: 'SILNT' }),
        buoy('STRT1', 36.2, {
          station: 'STRT1',
          waveHeight: 1.5,
          waterTemp: 16,
        }),
        buoy('FAR01', 36.9, { station: 'FAR01', waveHeight: 3 }),
      ],
    },
    'coops-stations': {
      label: 'NOAA CO-OPS stations',
      features: [
        feature({
          id: 'coops:1234567',
          kind: 'waterlevel',
          name: 'Harbor',
          lat: 36.15,
          lon: -5.6,
          props: { station: '1234567', waterLevel: 0.8 },
        }),
      ],
    },
  };
  const marine = sea(stations);
  const result = await catalogOver(marine).call('get_sea_conditions', {
    location: { lat: 35.95, lon: -5.6 },
  });
  assert.match(
    result.summary,
    / 85 m deep\. Nearest buoy STRT1, 27\.8 km away: waves 1\.5 m, water 16 °C\. Nearest tide station Harbor \(1234567\), 22\.2 km away\.$/,
  );
  assert.deepEqual(result.data.nearest_buoy, {
    id: 'STRT1',
    name: 'STRT1',
    kind: 'other',
    lat: 36.2,
    lon: -5.6,
    distance_km: 27.8,
    station: 'STRT1',
    observed_at: new Date(OBSERVED).toISOString(),
    wave_height_m: 1.5,
    water_temp_c: 16,
    source: 'NDBC stations',
  });
  // The station's id is what get_tides takes.
  assert.deepEqual(result.data.nearest_tide_station, {
    id: 'coops:1234567',
    name: 'Harbor',
    kind: 'waterlevel',
    lat: 36.15,
    lon: -5.6,
    distance_km: 22.2,
    station: '1234567',
    water_level_m: 0.8,
    source: 'NOAA CO-OPS stations',
  });
  // Stations are asked for the box around the point, and counted when used.
  const asked = marine.calls.find((call) => call.dataset === 'ndbc-buoys');
  assert.match(asked.params.bbox, /^-8\.\d+,33\.7,-2\.\d+,38\.2$/);
  assert.deepEqual(
    result.data.sources
      .filter((source) => NEARBY.includes(source.dataset))
      .map((source) => [source.dataset, source.count]),
    NEARBY.map((dataset) => [dataset, dataset === 'ioc-sea-level' ? 0 : 1]),
  );

  // Farther than a station can speak for the point, or not answering at
  // all, it is left out and the model still answers.
  const far = await catalogOver(
    sea({ 'ndbc-buoys': [buoy('FAR02', 39, { waveHeight: 2 })] }),
  ).call('get_sea_conditions', { location: { lat: 35.95, lon: -5.6 } });
  assert.equal(far.data.nearest_buoy, null);
  const unserved = await catalogOver(fakeMarine({ 'sea-point': atSea })).call(
    'get_sea_conditions',
    { location: { lat: 35.95, lon: -5.6 } },
  );
  assert.equal(unserved.data.nearest_buoy, null);
  assert.equal(unserved.data.conditions.wave_height_m, 1.8);
  assert.match(unserved.summary, / 85 m deep\. No answer from /);
});

test('stations that are slow to answer do not hold the model back', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const answering = sea();
  const marine = {
    getDataset: (dataset, options) =>
      dataset === 'ndbc-buoys'
        ? new Promise(() => {})
        : answering.getDataset(dataset, options),
  };
  const reading = catalogOver(marine).call('get_sea_conditions', {
    location: { place: 'Strait of Gibraltar' },
  });
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(8_000);
  const result = await reading;
  // A whole strait has no one depth: the answer says where in it this is.
  assert.equal(
    result.summary,
    'A point in the Strait of Gibraltar (35.95, -5.55): waves 1.8 m every ' +
      '9 s, swell 1.2 m, wind 14 kn, current 0.84 kn, sea 15.2 °C, 85 m ' +
      'deep. ndbc-buoys did not answer in time: ask again shortly.',
  );
  assert.equal(result.data.nearest_buoy, null);
});

test('an area adds the range of the sea across it, and where it is roughest', async () => {
  const marine = sea();
  const result = await catalogOver(marine).call('get_sea_conditions', {
    area: { bbox: [-6, 35.5, -5, 36.5] },
  });
  assert.equal(
    result.summary,
    'The center of the requested box: waves 1.8 m every 9 s, swell 1.2 m, ' +
      'wind 14 kn, current 0.84 kn, sea 15.2 °C, 85 m deep.' +
      ' Across the requested box: waves 1 to 2.9 m (median 1.6 m) at 3 sampled points.',
  );
  assert.deepEqual(marine.calls.slice(0, 2), [
    { dataset: 'sea-point', params: { lat: 36, lon: -5.5 } },
    { dataset: 'sea-state', params: { bbox: '-6,35.5,-5,36.5' } },
  ]);
  assert.deepEqual(result.data.across_area, {
    cells: 3,
    wave_height_m: { count: 3, min: 1, median: 1.6, mean: 1.8, max: 2.9 },
    swell_height_m: null,
    sea_surface_temp_c: {
      count: 3,
      min: 15.2,
      median: 15.8,
      mean: 15.7,
      max: 16.1,
    },
    current_kn: null,
    by_sea_state: [
      { value: 'moderate', count: 1 },
      { value: 'rough', count: 1 },
      { value: 'slight', count: 1 },
    ],
    roughest: {
      lat: 36.3,
      lon: -5.2,
      sea_state: 'rough',
      model_time: '2026-06-01T11:00:00.000Z',
      wave_height_m: 2.9,
      sea_surface_temp_c: 15.2,
    },
  });
  assert.equal(result.data.view.camera.lat, 36);
  assert.deepEqual(
    result.data.sources
      .slice(0, 2)
      .map((source) => [source.dataset, source.count]),
    [
      ['sea-point', 1],
      ['sea-state', 3],
    ],
  );

  // Across the antimeridian the grid takes one box running east past 180.
  const pacific = sea();
  await catalogOver(pacific).call('get_sea_conditions', {
    area: { bbox: [170, -20, -170, -10] },
  });
  assert.deepEqual(pacific.calls.slice(0, 2), [
    { dataset: 'sea-point', params: { lat: -15, lon: 180 } },
    { dataset: 'sea-state', params: { bbox: '170,-20,190,-10' } },
  ]);
});

test('a point on land is said to be on land', async () => {
  const result = await catalogOver(
    sea({
      'sea-point': ({ lat, lon }) => [
        feature({
          id: 'sea-point:land',
          kind: 'unknown',
          lat,
          lon,
          props: { elevation: 650, windKn: 6, airTemp: 22 },
        }),
      ],
    }),
  ).call('get_sea_conditions', { location: { lat: 40.4, lon: -3.7 } });
  assert.equal(
    result.summary,
    '40.4000, -3.7000 is on land or outside the wave models ' +
      '(650 m above sea level); wind 6 kn.',
  );
  assert.deepEqual(
    [result.data.at_sea, result.data.sea_state, result.data.conditions],
    [false, null, { wind_kn: 6, air_temp_c: 22, land_elevation_m: 650 }],
  );
});

test('sea conditions need a place to look, and one of the models to answer', async () => {
  await assert.rejects(
    catalogOver(sea()).call('get_sea_conditions', {}),
    (error) =>
      error.code === 'invalid_arguments' &&
      /a location, an area, or both/.test(error.message),
  );
  await assert.rejects(
    catalogOver(fakeMarine({ 'sea-point': httpError(502) })).call(
      'get_sea_conditions',
      { location: { lat: 36, lon: -5.6 } },
    ),
    (error) =>
      error.code === 'unavailable' &&
      /sea-point: Sea data unavailable \(HTTP 502\)/.test(error.message),
  );
  // The grid has an hourly budget; the point still answers without it.
  const budget = 'Sea state request budget reached; try again shortly';
  const pointOnly = await catalogOver(
    sea({ 'sea-state': neverLoaded(budget) }),
  ).call('get_sea_conditions', { area: { bbox: [-6, 35.5, -5, 36.5] } });
  // So does the grid without the point, which is then not known to be at sea.
  const gridOnly = await catalogOver(sea({ 'sea-point': httpError(502) })).call(
    'get_sea_conditions',
    { area: { bbox: [-6, 35.5, -5, 36.5] } },
  );
  assert.match(
    gridOnly.summary,
    /^No conditions for the center of the requested box\. Across the requested box: waves 1 to 2\.9 m/,
  );
  assert.deepEqual(
    [gridOnly.data.at_sea, gridOnly.data.conditions],
    [null, null],
  );
  assert.match(pointOnly.summary, /85 m deep\. No answer from sea-state\.$/);
  assert.equal(pointOnly.data.across_area, null);
  assert.deepEqual(pointOnly.data.sources[1], {
    dataset: 'sea-state',
    name: 'sea-state',
    error: budget,
  });
});
