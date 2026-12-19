import assert from 'node:assert/strict';
import test from 'node:test';
import {
  gridPoints,
  parseGridBox,
  seaPoint,
  seaStateGrid,
  seaStateKind,
} from './seastate.js';

const HOUR = 60 * 60_000;
const MARINE = 'marine-api.open-meteo.com';
const FORECAST = 'api.open-meteo.com';
const RELIEF = 'gis.ngdc.noaa.gov';

// The grid's request budget is kept for the life of the process, so every
// test reads the sea a day after the one before it.
let day = Date.parse('2026-12-18T00:00:00Z');
const later = () => (day += 24 * HOUR);

const query = (text) => new URLSearchParams(text);
const budgetSpent = (minutes) => ({
  message: `Sea state request budget reached; more in ${minutes} min`,
});

// ── Sea-state bands ───────────────────────────────────────────────────────

test('wave height sorts the sea into bands', () => {
  const cases = [
    [0, 'calm'],
    [0.49, 'calm'],
    [0.5, 'slight'],
    [1.24, 'slight'],
    [1.25, 'moderate'],
    [2.49, 'moderate'],
    [2.5, 'rough'],
    [3.99, 'rough'],
    [4, 'veryrough'],
    [5.99, 'veryrough'],
    [6, 'high'],
    [14.2, 'high'],
  ];

  assert.deepEqual(
    cases.map(([height]) => [height, seaStateKind(height)]),
    cases,
  );
});

test('a height that is not a number is an unknown sea, not a calm one', () => {
  for (const height of [null, undefined, NaN, Infinity, '', '3.4', {}])
    assert.equal(seaStateKind(height), 'unknown', String(height));
});

// ── The box a view asks for ───────────────────────────────────────────────

test('a view box is read as west, south, east, north', () => {
  assert.deepEqual(parseGridBox('-10,40,6,52'), [-10, 40, 6, 52]);
  assert.deepEqual(
    parseGridBox('-10.5,40.25,6.75,52.125'),
    [-10.5, 40.25, 6.75, 52.125],
  );
  assert.deepEqual(parseGridBox(' -10 , 40 , 6 , 52 '), [-10, 40, 6, 52]);
  // East may run past 180 degrees, so a view over the Pacific is one box.
  assert.deepEqual(parseGridBox('170,-10,190,10'), [170, -10, 190, 10]);
  assert.deepEqual(parseGridBox('179.5,-1,180.5,1'), [179.5, -1, 180.5, 1]);
  // The whole world, from either edge.
  assert.deepEqual(parseGridBox('-180,-90,180,90'), [-180, -90, 180, 90]);
  assert.deepEqual(parseGridBox('0,-90,360,90'), [0, -90, 360, 90]);
});

test('a box that is not a box is refused', () => {
  const refused = [
    undefined,
    null,
    '',
    'north sea',
    '1,2,3',
    '1,2,3,4,5',
    'a,b,c,d',
    '-10,40,6,north',
    ',,,',
    // Upside down, flat, or past a pole.
    '-10,52,6,40',
    '-10,40,6,40',
    '-10,-91,6,40',
    '-10,40,6,90.5',
    // Backwards, empty, starting off the map, or wider than the world.
    '6,40,-10,52',
    '6,40,6,52',
    '-181,40,6,52',
    '180,40,190,52',
    '-10,40,351,52',
  ];

  for (const text of refused)
    assert.equal(parseGridBox(text), null, String(text));
});

test('a box with an edge left out is refused', () => {
  assert.equal(parseGridBox('-10,,10,5'), null);
  assert.equal(parseGridBox('-10, ,10,5'), null);
  assert.equal(parseGridBox(',-5,10,5'), null);
});

test('a box is sampled at the centres of an eight by six grid', () => {
  const points = gridPoints([-10, 40, 6, 52]);

  assert.equal(points.length, 48);
  // Row by row from the south, each row from the west.
  assert.deepEqual(
    points.slice(0, 8),
    [-9, -7, -5, -3, -1, 1, 3, 5].map((lon) => ({ lat: 41, lon })),
  );
  assert.deepEqual(
    points.filter((_, index) => index % 8 === 0).map((point) => point.lat),
    [41, 43, 45, 47, 49, 51],
  );
  assert.deepEqual(points[47], { lat: 51, lon: 5 });
  // No sample sits on the edge of the view.
  for (const { lat, lon } of points)
    assert.ok(lon > -10 && lon < 6 && lat > 40 && lat < 52, `${lat},${lon}`);

  // Positions are kept to a thousandth of a degree.
  assert.deepEqual(gridPoints([0, 0, 1, 1])[0], { lat: 0.083, lon: 0.063 });
  assert.deepEqual(gridPoints([0, 0, 1, 1])[47], { lat: 0.917, lon: 0.938 });
});

test('a box across the date line is sampled on both sides of it', () => {
  const points = gridPoints([170, -10, 190, 10]);

  assert.deepEqual(
    points.slice(0, 8).map((point) => point.lon),
    [171.25, 173.75, 176.25, 178.75, -178.75, -176.25, -173.75, -171.25],
  );
  assert.deepEqual(
    points.filter((_, index) => index % 8 === 0).map((point) => point.lat),
    [-8.333, -5, -1.667, 1.667, 5, 8.333],
  );

  // The whole world is still forty-eight samples.
  const world = gridPoints([-180, -90, 180, 90]);
  assert.equal(world.length, 48);
  assert.deepEqual(
    world.slice(0, 8).map((point) => point.lon),
    [-157.5, -112.5, -67.5, -22.5, 22.5, 67.5, 112.5, 157.5],
  );
  assert.deepEqual(
    world.filter((_, index) => index % 8 === 0).map((point) => point.lat),
    [-75, -45, -15, 15, 45, 75],
  );
});

// ── Sea state across a view ───────────────────────────────────────────────

const ROUGH_SEA = {
  time: '2026-12-18T21:45',
  interval: 900,
  wave_height: 3.42,
  wave_direction: 288,
  wave_period: 13.65,
  wind_wave_height: 0.32,
  swell_wave_height: 3.32,
  swell_wave_direction: 289,
  swell_wave_period: 11.3,
  ocean_current_velocity: 0.8,
  ocean_current_direction: 117,
  sea_surface_temperature: 19.1,
};
/** A sample over land answers every variable with null. */
const LAND = Object.fromEntries(
  Object.keys(ROUGH_SEA).map((name) => [
    name,
    name === 'time' || name === 'interval' ? ROUGH_SEA[name] : null,
  ]),
);
const ROUGH_PROPS = {
  waveHeight: 3.42,
  waveDir: 288,
  wavePeriod: 13.65,
  swellHeight: 3.32,
  swellDir: 289,
  swellPeriod: 11.3,
  windWaveHeight: 0.32,
  seaTemp: 19.1,
  // 0.8 km/h.
  currentKn: 0.43,
  currentDir: 117,
};
const OBSERVED = Date.UTC(2026, 11, 18, 21, 45);

const cell = (current) => ({
  latitude: 41.0,
  longitude: -9.0,
  generationtime_ms: 0.4,
  utc_offset_seconds: 0,
  timezone: 'GMT',
  timezone_abbreviation: 'GMT',
  elevation: 0,
  current_units: { time: 'iso8601', interval: 'seconds', wave_height: 'm' },
  current,
});

const NORTH_ATLANTIC = { key: '-10,40,6,52', bbox: [-10, 40, 6, 52] };

/** Answer every marine request with `answer` (an Error fails it). */
function gridUpstream(answer) {
  const calls = [];
  return {
    calls,
    fetchUpstream: async (url, options) => {
      calls.push({ url: new URL(url), options });
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
}

test('the sea state of a view is keyed by its box', () => {
  assert.deepEqual(seaStateGrid.query(query('bbox=-10,40,6,52')), {
    key: '-10,40,6,52',
    bbox: [-10, 40, 6, 52],
  });
  // The same box written another way is the same cache entry.
  assert.equal(
    seaStateGrid.query(query('bbox=-10.0,40.00,6,52')).key,
    '-10,40,6,52',
  );
  assert.deepEqual(seaStateGrid.query(query('bbox=170,-10,190,10')), {
    key: '170,-10,190,10',
    bbox: [170, -10, 190, 10],
  });

  for (const text of ['', 'bbox=', 'bbox=1,2,3', 'bbox=6,40,-10,52', 'box=1'])
    assert.throws(
      () => seaStateGrid.query(query(text)),
      { code: 'bbox_required', queryError: true, status: 400 },
      text,
    );
});

test('each sample of a view at sea becomes a cell with its waves, swell, current and temperature', async () => {
  const at = later();
  const caller = new AbortController();
  const { time, ...undated } = ROUGH_SEA;
  const answer = gridPoints(NORTH_ATLANTIC.bbox).map(() => cell(LAND));
  answer[0] = cell(ROUGH_SEA);
  // Sea temperature without a wave model: still sea, of unknown state.
  answer[9] = cell({ ...LAND, sea_surface_temperature: 11.4 });
  answer[47] = cell({ ...undated, wave_height: 0.3 });
  const { calls, fetchUpstream } = gridUpstream(answer);

  const features = await seaStateGrid.load({
    args: NORTH_ATLANTIC,
    fetchUpstream,
    now: () => at,
    signal: caller.signal,
  });

  assert.deepEqual(features, [
    {
      id: 'sea-state:41,-9',
      kind: 'rough',
      name: '3.4 m',
      lat: 41,
      lon: -9,
      time: OBSERVED,
      props: ROUGH_PROPS,
    },
    {
      id: 'sea-state:43,-7',
      kind: 'unknown',
      name: null,
      lat: 43,
      lon: -7,
      time: OBSERVED,
      props: { seaTemp: 11.4 },
    },
    {
      id: 'sea-state:51,5',
      kind: 'calm',
      name: '0.3 m',
      lat: 51,
      lon: 5,
      props: { ...ROUGH_PROPS, waveHeight: 0.3 },
    },
  ]);

  // One request for the whole grid.
  assert.equal(calls.length, 1);
  const [{ url, options }] = calls;
  assert.equal(`${url.origin}${url.pathname}`, `https://${MARINE}/v1/marine`);
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    latitude: [41, 43, 45, 47, 49, 51]
      .flatMap((lat) => Array(8).fill(lat))
      .join(','),
    longitude: Array(6).fill('-9,-7,-5,-3,-1,1,3,5').join(','),
    current:
      'wave_height,wave_direction,wave_period,swell_wave_height,swell_wave_direction,swell_wave_period,wind_wave_height,sea_surface_temperature,ocean_current_velocity,ocean_current_direction',
    cell_selection: 'sea',
  });
  assert.deepEqual(options, { signal: caller.signal });
});

test('cells are placed by the order of the samples asked for', async () => {
  const load = (answer, args = NORTH_ATLANTIC) => {
    const at = later();
    return seaStateGrid.load({
      args,
      ...gridUpstream(answer),
      now: () => at,
      signal: null,
    });
  };
  const ids = (features) => features.map((feature) => feature.id);

  // Across the date line, a cell is placed on the side its sample is on.
  const pacific = gridPoints([170, -10, 190, 10]).map(() => cell(LAND));
  pacific[3] = cell(ROUGH_SEA);
  pacific[4] = cell(ROUGH_SEA);
  assert.deepEqual(
    ids(
      await load(pacific, { key: '170,-10,190,10', bbox: [170, -10, 190, 10] }),
    ),
    ['sea-state:-8.333,178.75', 'sea-state:-8.333,-178.75'],
  );

  // An answer for one place is not wrapped in a list.
  assert.deepEqual(ids(await load(cell(ROUGH_SEA))), ['sea-state:41,-9']);
  // More cells than samples: the extra ones have nowhere to go.
  assert.deepEqual(
    ids(await load(Array.from({ length: 50 }, () => cell(ROUGH_SEA)))).length,
    48,
  );
  // A view of nothing but land, and answers with nothing to read.
  assert.deepEqual(
    await load(gridPoints(NORTH_ATLANTIC.bbox).map(() => cell(LAND))),
    [],
  );
  assert.deepEqual(await load([]), []);
  assert.deepEqual(await load(null), []);
  assert.deepEqual(await load([null, {}, { current: null }]), []);
});

test('a failed marine request fails the grid', async () => {
  const at = later();
  const { calls, fetchUpstream } = gridUpstream(new Error('HTTP 502'));

  await assert.rejects(
    seaStateGrid.load({
      args: NORTH_ATLANTIC,
      fetchUpstream,
      now: () => at,
      signal: null,
    }),
    { message: 'HTTP 502' },
  );
  assert.equal(calls.length, 1);
});

test('no more than seventy grids are asked for in any hour, or 150 in a day', async () => {
  const start = later();
  let clock = start;
  const { calls, fetchUpstream } = gridUpstream([]);
  const load = () =>
    seaStateGrid.load({
      args: NORTH_ATLANTIC,
      fetchUpstream,
      now: () => clock,
      signal: null,
    });

  // Seventy views, a second apart: all answered.
  for (let index = 0; index < 70; index += 1) {
    clock = start + index * 1000;
    await load();
  }
  assert.equal(calls.length, 70);

  // The next one is refused without a request being made.
  clock = start + 59 * 60_000;
  await assert.rejects(load(), budgetSpent(1));
  await assert.rejects(load(), budgetSpent(1));
  assert.equal(calls.length, 70);

  // An hour after the first load, one more fits; the others are still
  // inside the hour.
  clock = start + HOUR + 1;
  assert.deepEqual(await load(), []);
  assert.equal(calls.length, 71);
  await assert.rejects(load(), budgetSpent(1));
  assert.equal(calls.length, 71);

  // An hour after the last of them, the budget is whole again.
  clock = start + 3 * HOUR;
  for (let index = 0; index < 70; index += 1) await load();
  assert.equal(calls.length, 141);
  await assert.rejects(load(), budgetSpent(60));

  // The day has a budget of its own, which the hours do not refill.
  clock = start + 6 * HOUR;
  for (let index = 0; index < 9; index += 1) await load();
  assert.equal(calls.length, 150);
  await assert.rejects(load(), budgetSpent(18 * 60));
  clock = start + 24 * HOUR + 1;
  await load();
  assert.equal(calls.length, 151);
});

// ── The sea at one point ──────────────────────────────────────────────────

const WIND = {
  latitude: 56.5,
  longitude: 3.25,
  current: {
    time: '2026-12-18T21:45',
    interval: 900,
    wind_speed_10m: 11.0,
    wind_direction_10m: 308,
    wind_gusts_10m: 11.5,
    temperature_2m: 16.4,
    pressure_msl: 1019.8,
    visibility: 22300,
    weather_code: 2,
  },
};
const relief = (value) => ({
  objectId: 0,
  name: 'Pixel',
  value,
  location: { x: 3.25, y: 56.5, spatialReference: { wkid: 4326 } },
  properties: null,
  catalogItems: null,
  catalogItemVisibilities: [],
});
const NORTH_SEA_POINT = { key: '56.5,3.25', lat: 56.5, lon: 3.25 };

/** Answer the three services a point is read from; an Error fails one. */
function pointUpstream({ marine, wind, depth }) {
  const calls = [];
  const answers = { [MARINE]: marine, [FORECAST]: wind, [RELIEF]: depth };
  return {
    calls,
    fetchUpstream: async (url, options) => {
      const target = new URL(url);
      calls.push({ url: target, options });
      if (!(target.hostname in answers))
        throw new Error(`Unexpected request to ${target.hostname}`);
      const answer = answers[target.hostname];
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
}

test('a point is asked for by latitude and longitude, to the nearest hundredth', () => {
  assert.deepEqual(seaPoint.query(query('lat=56.5&lon=3.25')), {
    key: '56.5,3.25',
    lat: 56.5,
    lon: 3.25,
  });
  // About a kilometre: nearby clicks share one answer.
  assert.deepEqual(seaPoint.query(query('lat=1.2649&lon=103.8251')), {
    key: '1.26,103.83',
    lat: 1.26,
    lon: 103.83,
  });
  assert.equal(
    seaPoint.query(query('lat=1.2551&lon=103.8349')).key,
    '1.26,103.83',
  );
  assert.equal(
    seaPoint.query(query('lat=-33.861&lon=-151.209')).key,
    '-33.86,-151.21',
  );
  // The poles and the date line are points too.
  assert.equal(seaPoint.query(query('lat=90&lon=180')).key, '90,180');
  assert.equal(seaPoint.query(query('lat=-90&lon=-180')).key, '-90,-180');
  assert.equal(seaPoint.query(query('lat=0&lon=0')).key, '0,0');
});

test('a point that is not on the globe is refused', () => {
  const refused = [
    '',
    'lat=56.5',
    'lon=3.25',
    'lat=&lon=',
    'lat=north&lon=east',
    'lat=56.5&lon=east',
    'lat=90.01&lon=3.25',
    'lat=-90.01&lon=3.25',
    'lat=56.5&lon=180.01',
    'lat=56.5&lon=-180.01',
    'lat=Infinity&lon=0',
    'latitude=56.5&longitude=3.25',
  ];

  for (const text of refused)
    assert.throws(
      () => seaPoint.query(query(text)),
      { code: 'invalid_point', queryError: true, status: 400 },
      text,
    );
});

test('a blank latitude or longitude is refused', () => {
  for (const text of ['lat=%20&lon=%20', 'lat=+&lon=3.25', 'lat=56.5&lon=%09'])
    assert.throws(
      () => seaPoint.query(query(text)),
      { code: 'invalid_point' },
      text,
    );
});

test('a point at sea is answered with its surface state, wind and depth', async () => {
  const caller = new AbortController();
  const { calls, fetchUpstream } = pointUpstream({
    marine: {
      latitude: 56.5,
      longitude: 3.25,
      current: { ...ROUGH_SEA, sea_level_height_msl: -0.07 },
      hourly: {
        time: ['2026-12-18T21:00', '2026-12-18T22:00', '2026-12-18T23:00'],
        wave_height: [3.42, 3.9, null],
        swell_wave_height: [3.32, 3.1, 3.6],
        sea_level_height_msl: [-0.07, 0.1, 0.3],
      },
    },
    wind: WIND,
    depth: relief('-68.25'),
  });

  const answer = await seaPoint.load({
    args: NORTH_SEA_POINT,
    fetchUpstream,
    signal: caller.signal,
  });

  assert.deepEqual(answer, {
    features: [
      {
        id: 'sea-point:56.5,3.25',
        kind: 'rough',
        name: null,
        lat: 56.5,
        lon: 3.25,
        time: OBSERVED,
        props: {
          ...ROUGH_PROPS,
          seaLevel: -0.07,
          depth: 68.25,
          windKn: 11,
          windDir: 308,
          gustKn: 11.5,
          airTemp: 16.4,
          pressure: 1019.8,
          visibilityM: 22300,
          waveHeightMax24h: 3.9,
          swellHeightMax24h: 3.6,
          atSea: true,
        },
      },
    ],
    partial: false,
  });

  const request = (host) => calls.find((call) => call.url.hostname === host);
  assert.equal(calls.length, 3);
  for (const call of calls)
    assert.deepEqual(call.options, { signal: caller.signal });
  assert.equal(request(MARINE).url.pathname, '/v1/marine');
  assert.deepEqual(Object.fromEntries(request(MARINE).url.searchParams), {
    latitude: '56.5',
    longitude: '3.25',
    current:
      'wave_height,wave_direction,wave_period,swell_wave_height,swell_wave_direction,swell_wave_period,wind_wave_height,sea_surface_temperature,ocean_current_velocity,ocean_current_direction,sea_level_height_msl',
    hourly: 'wave_height,swell_wave_height,sea_level_height_msl',
    forecast_hours: '24',
    cell_selection: 'sea',
  });
  assert.equal(request(FORECAST).url.pathname, '/v1/forecast');
  assert.deepEqual(Object.fromEntries(request(FORECAST).url.searchParams), {
    latitude: '56.5',
    longitude: '3.25',
    current:
      'wind_speed_10m,wind_direction_10m,wind_gusts_10m,temperature_2m,pressure_msl,visibility,weather_code',
    wind_speed_unit: 'kn',
  });
  assert.equal(
    request(RELIEF).url.pathname,
    '/arcgis/rest/services/DEM_mosaics/DEM_global_mosaic/ImageServer/identify',
  );
  const { geometry, ...identify } = Object.fromEntries(
    request(RELIEF).url.searchParams,
  );
  assert.deepEqual(JSON.parse(geometry), {
    x: 3.25,
    y: 56.5,
    spatialReference: { wkid: 4326 },
  });
  assert.deepEqual(identify, {
    geometryType: 'esriGeometryPoint',
    returnGeometry: 'false',
    returnCatalogItems: 'false',
    f: 'json',
  });
});

test('a point on land says so, with its height', async () => {
  const { features } = await seaPoint.load({
    args: { key: '52.37,9.73', lat: 52.37, lon: 9.73 },
    ...pointUpstream({
      marine: { current: LAND, hourly: { wave_height: [null, null] } },
      wind: WIND,
      depth: relief('55.4'),
    }),
    signal: null,
  });

  assert.deepEqual(features, [
    {
      id: 'sea-point:52.37,9.73',
      kind: 'unknown',
      name: null,
      lat: 52.37,
      lon: 9.73,
      time: OBSERVED,
      props: {
        elevation: 55.4,
        windKn: 11,
        windDir: 308,
        gustKn: 11.5,
        airTemp: 16.4,
        pressure: 1019.8,
        visibilityM: 22300,
        atSea: false,
      },
    },
  ]);
});

test('wind and depth are optional; the marine answer is not', async () => {
  const marine = { current: ROUGH_SEA };
  const load = (answers) =>
    seaPoint.load({
      args: NORTH_SEA_POINT,
      ...pointUpstream(answers),
      signal: null,
    });
  const props = async (answers) => {
    const { features } = await load(answers);
    assert.equal(features.length, 1);
    return features[0].props;
  };

  // A part that failed is asked for again soon; one with nothing to say is not.
  const failed = new Error('HTTP 429');
  const depth = relief('-68.25');
  assert.equal((await load({ marine, wind: failed, depth })).partial, true);
  assert.equal(
    (await load({ marine, wind: WIND, depth: failed })).partial,
    true,
  );
  assert.equal((await load({ marine, wind: {}, depth: {} })).partial, false);
  // The relief service sends its faults with a 200.
  const faulty = { error: { code: 500, message: 'Unable to complete' } };
  assert.equal(
    (await load({ marine, wind: WIND, depth: faulty })).partial,
    true,
  );

  assert.deepEqual(
    await props({
      marine,
      wind: new Error('HTTP 429'),
      depth: new Error('HTTP 500'),
    }),
    { ...ROUGH_PROPS, atSea: true },
  );
  // Answers with nothing in them are the same as no answer.
  assert.deepEqual(await props({ marine, wind: {}, depth: {} }), {
    ...ROUGH_PROPS,
    atSea: true,
  });
  assert.deepEqual(
    await props({ marine, wind: null, depth: relief('NoData') }),
    {
      ...ROUGH_PROPS,
      atSea: true,
    },
  );
  // The shoreline itself is land of no height, not water of no depth.
  assert.deepEqual(await props({ marine, wind: null, depth: relief('0') }), {
    ...ROUGH_PROPS,
    elevation: 0,
    atSea: true,
  });
  assert.deepEqual(await props({ marine, wind: null, depth: relief(-4203) }), {
    ...ROUGH_PROPS,
    depth: 4203,
    atSea: true,
  });

  await assert.rejects(
    seaPoint.load({
      args: NORTH_SEA_POINT,
      ...pointUpstream({
        marine: new Error('HTTP 503'),
        wind: WIND,
        depth: relief('-68.25'),
      }),
      signal: null,
    }),
    { message: 'HTTP 503' },
  );
});

test('the day ahead is summed up by its highest waves and swell', async () => {
  const peaks = async (hourly) => {
    const { features } = await seaPoint.load({
      args: NORTH_SEA_POINT,
      ...pointUpstream({
        marine: { current: ROUGH_SEA, hourly },
        wind: null,
        depth: null,
      }),
      signal: null,
    });
    const { waveHeightMax24h, swellHeightMax24h } = features[0].props;
    return [waveHeightMax24h, swellHeightMax24h];
  };

  assert.deepEqual(
    await peaks({
      wave_height: [1.2, 4.75, 2.2, 0.4],
      swell_wave_height: [0.9, 0.8, 1.1, 1.05],
    }),
    [4.75, 1.1],
  );
  // Hours the model has not reached are null.
  assert.deepEqual(
    await peaks({
      wave_height: [null, 0, null],
      swell_wave_height: [null, null],
    }),
    [0, undefined],
  );
  assert.deepEqual(await peaks({}), [undefined, undefined]);
  assert.deepEqual(await peaks(undefined), [undefined, undefined]);
});

// ── Dataset descriptors ───────────────────────────────────────────────────

test('sea-state answers are kept per view and per point, never on disk', () => {
  assert.equal(seaStateGrid.id, 'sea-state');
  assert.equal(seaStateGrid.refreshMs, 30 * 60_000);
  assert.equal(seaStateGrid.staleMaxMs, 6 * HOUR);
  assert.equal(seaStateGrid.maxEntries, 40);

  assert.equal(seaPoint.id, 'sea-point');
  assert.equal(seaPoint.refreshMs, 20 * 60_000);
  assert.equal(seaPoint.staleMaxMs, 6 * HOUR);
  assert.equal(seaPoint.maxEntries, 200);

  for (const dataset of [seaStateGrid, seaPoint]) {
    assert.equal(typeof dataset.query, 'function', dataset.id);
    assert.equal(dataset.persist, undefined, dataset.id);
    assert.match(dataset.attribution, /Open-Meteo/, dataset.id);
  }
  assert.match(seaPoint.attribution, /NOAA/);
});
