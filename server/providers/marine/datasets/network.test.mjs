import assert from 'node:assert/strict';
import test from 'node:test';
import { createMarineStore } from '../store.js';
import {
  icebergFeatures,
  iocSeaLevel,
  observingKind,
  observingPlatformFeatures,
  osmcPlatforms,
  osmcUrl,
  seaLevelStationFeatures,
  usnicIcebergs,
} from './network.js';

const NOW = Date.UTC(2026, 11, 18, 12);
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

const OSMC_TABLE = 'https://osmc.noaa.gov/erddap/tabledap/OSMC_flattened.json';
const IOC_STATIONS =
  'https://www.ioc-sealevelmonitoring.org/service.php?query=stationlist&showall=all';
const IOC_STATION_PAGE =
  'https://www.ioc-sealevelmonitoring.org/station.php?code=';
const USNIC_TABLE = 'https://usicecenter.gov/File/DownloadCurrent?pId=134';
const USNIC_PAGE = 'https://usicecenter.gov/Products/AntarcIcebergs';

/** Record every request and answer it from `answer(url, options)`. */
function upstream(answer) {
  const calls = [];
  return {
    calls,
    fetchUpstream: async (url, options) => {
      calls.push({ url, options });
      const value = await answer(url, options);
      if (value instanceof Error) throw value;
      return value;
    },
  };
}

const ids = (features) => features.map((feature) => feature.id);
const kinds = (features) => features.map((feature) => feature.kind);

// ── Observing platforms (OSMC) ────────────────────────────────────────────

const OSMC_COLUMNS = [
  'platform_code',
  'platform_type',
  'country',
  'time',
  'latitude',
  'longitude',
  'sst',
  'atmp',
  'slp',
  'windspd',
  'winddir',
  'wvht',
  'waterlevel',
];

/** One platform's newest report, keyed by ERDDAP column name. */
const report = (overrides = {}) => ({
  platform_code: '46026',
  platform_type: 'MOORED BUOYS (GENERIC)',
  country: 'UNITED STATES',
  time: '2026-12-18T11:50:00Z',
  latitude: 37.75,
  longitude: -122.84,
  sst: 12.9,
  atmp: 12.1,
  slp: 1019.2,
  windspd: 6,
  winddir: 310,
  wvht: 2.1,
  waterlevel: null,
  ...overrides,
});

/** ERDDAP's JSON table for reports, with its columns in the order given. */
const table = (reports, columns = OSMC_COLUMNS) => ({
  table: {
    columnNames: columns,
    columnTypes: columns.map(() => 'String'),
    rows: reports.map((entry) => columns.map((name) => entry[name] ?? null)),
  },
});

const platform = (overrides) =>
  observingPlatformFeatures(table([report(overrides)]))[0];

test('OSMC platform types map to the layer kinds', () => {
  for (const [type, kind] of [
    ['DRIFTING BUOYS (GENERIC)', 'drifter'],
    ['ICE BUOYS', 'ice'],
    ['TSUNAMI WARNING STATIONS', 'tsunami'],
    ['PROFILING FLOATS AND GLIDERS (GENERIC)', 'float'],
    ['GLIDERS', 'float'],
    ['UNCREWED SURFACE VEHICLE', 'usv'],
    ['UNMANNED SURFACE VEHICLE', 'usv'],
    ['SHIPS (GENERIC)', 'ship'],
    ['VOLUNTEER OBSERVING SHIPS', 'ship'],
    ['MOORED BUOYS (GENERIC)', 'moored'],
    ['TROPICAL MOORED BUOYS', 'moored'],
    ['WEATHER BUOYS', 'moored'],
    ['TIDE GAUGE STATIONS (GENERIC)', 'shore'],
    ['SHORE AND BOTTOM STATIONS (GENERIC)', 'shore'],
    ['C-MAN WEATHER STATIONS', 'shore'],
    // However the type is cased.
    ['Drifting Buoys', 'drifter'],
    ['gliders', 'float'],
    // Types the layer has no kind for.
    ['WEATHER OBS', 'other'],
    ['RESEARCH', 'other'],
    ['UNKNOWN', 'other'],
    ['', 'other'],
    [null, 'other'],
    [undefined, 'other'],
    [0, 'other'],
  ])
    assert.equal(observingKind(type), kind, String(type));
});

test('a buoy is drifting, on ice or tsunami-watching before it is moored', () => {
  // Every one of these names a buoy; the more specific word wins.
  assert.equal(observingKind('DRIFTING BUOYS'), 'drifter');
  assert.equal(observingKind('ICE BUOYS'), 'ice');
  assert.equal(observingKind('TSUNAMI WARNING BUOYS'), 'tsunami');
  assert.equal(observingKind('BUOYS'), 'moored');
  // An uncrewed vessel is not a crewed ship.
  assert.equal(observingKind('UNCREWED SHIPS'), 'usv');
});

test('the OSMC request asks ERDDAP for the newest report of every platform in six hours', () => {
  const url = osmcUrl(NOW);

  assert.equal(
    url,
    `${OSMC_TABLE}?${OSMC_COLUMNS.join(',')}` +
      '&time%3E=2026-12-18T06:00:00Z' +
      '&time%3C=2026-12-18T12:00:00Z' +
      '&orderByMax(%22platform_code,time%22)',
  );
  const [path, query] = url.split('?');
  const [columns, ...constraints] = query.split('&');
  assert.equal(path, OSMC_TABLE);
  assert.deepEqual(columns.split(','), OSMC_COLUMNS);
  assert.deepEqual(constraints.map(decodeURIComponent), [
    'time>=2026-12-18T06:00:00Z',
    // Nothing stamped later than now: some platforms report from the future.
    'time<=2026-12-18T12:00:00Z',
    'orderByMax("platform_code,time")',
  ]);
  // ERDDAP reads the query as written, so operators and quotes are encoded.
  assert.doesNotMatch(query, /[<>"\s]/);
});

test('the OSMC window follows the clock to the second', () => {
  const [, from, until] = osmcUrl(NOW + 59_999).split('&');
  assert.equal(from, 'time%3E=2026-12-18T06:00:59Z');
  assert.equal(until, 'time%3C=2026-12-18T12:00:59Z');

  const [, earlier, later] = osmcUrl(Date.UTC(2027, 0, 1, 2, 30)).split('&');
  assert.equal(earlier, 'time%3E=2026-12-31T20:30:00Z');
  assert.equal(later, 'time%3C=2027-01-01T02:30:00Z');
});

test('a platform report becomes a feature with its readings', () => {
  assert.deepEqual(observingPlatformFeatures(table([report()])), [
    {
      id: 'osmc:46026',
      kind: 'moored',
      name: '46026',
      lat: 37.75,
      lon: -122.84,
      time: Date.UTC(2026, 11, 18, 11, 50),
      props: {
        platform: '46026',
        type: 'Moored buoys (generic)',
        country: 'United States',
        seaTemp: 12.9,
        airTemp: 12.1,
        pressure: 1019.2,
        windKn: 11.7,
        windDir: 310,
        waveHeight: 2.1,
      },
    },
  ]);
});

test('readings are found by column name, wherever the column sits', () => {
  const reports = [
    report(),
    report({
      platform_code: '62304',
      country: 'UNITED KINGDOM',
      latitude: 51.1,
      longitude: 1.8,
      waterlevel: 0.42,
    }),
  ];
  const shuffled = [...OSMC_COLUMNS].reverse();

  assert.deepEqual(
    observingPlatformFeatures(table(reports, shuffled)),
    observingPlatformFeatures(table(reports)),
  );
  // A column the table does not carry is simply a reading nobody took.
  const sparse = ['platform_code', 'latitude', 'longitude'];
  assert.deepEqual(observingPlatformFeatures(table(reports, sparse)), [
    {
      id: 'osmc:46026',
      kind: 'other',
      name: '46026',
      lat: 37.75,
      lon: -122.84,
      props: { platform: '46026' },
    },
    {
      id: 'osmc:62304',
      kind: 'other',
      name: '62304',
      lat: 51.1,
      lon: 1.8,
      props: { platform: '62304' },
    },
  ]);
});

test('readings a platform did not take are left out, and wind is given in knots', () => {
  const drifter = platform({
    platform_code: '5601234',
    platform_type: 'DRIFTING BUOYS (GENERIC)',
    country: 'SINGAPORE',
    latitude: 1.2,
    longitude: 104.1,
    sst: 28.5,
    atmp: null,
    slp: 1009.1,
    windspd: null,
    winddir: null,
    wvht: null,
    waterlevel: null,
  });
  assert.deepEqual(drifter.props, {
    platform: '5601234',
    type: 'Drifting buoys (generic)',
    country: 'Singapore',
    seaTemp: 28.5,
    pressure: 1009.1,
  });

  // Metres per second to knots, to one decimal.
  for (const [metresPerSecond, knots] of [
    [0, 0],
    [1, 1.9],
    [5.5, 10.7],
    [10, 19.4],
    ['12.5', 24.3],
    [25.7, 50],
  ])
    assert.equal(
      platform({ windspd: metresPerSecond }).props.windKn,
      knots,
      String(metresPerSecond),
    );
  for (const missing of [null, '', 'NaN', 'calm'])
    assert.equal(
      'windKn' in platform({ windspd: missing }).props,
      false,
      String(missing),
    );

  // Zero is a reading: a calm sea, a level at datum, freezing water.
  const calm = platform({ sst: 0, wvht: 0, waterlevel: 0, winddir: 0 });
  assert.equal(calm.props.seaTemp, 0);
  assert.equal(calm.props.waveHeight, 0);
  assert.equal(calm.props.waterLevel, 0);
  assert.equal(calm.props.windDir, 0);
});

test('a reading no sea or sky has is left out, and the platform stays', () => {
  for (const [column, prop, kept, dropped] of [
    // Sea ice reads far below the point at which sea water freezes.
    ['sst', 'seaTemp', [-1.9, 35.94], [-2.6, -26.4, 45]],
    // Air at -0.4 °C, sent as a hundred degrees colder.
    ['atmp', 'airTemp', [-41.2, 51], [-100.4, -131.6, 80]],
    ['slp', 'pressure', [912.3, 1079.7], [850, 101.3, 1200]],
    ['wvht', 'waveHeight', [0, 19.1], [-1, 99]],
  ]) {
    for (const value of kept)
      assert.equal(platform({ [column]: value }).props[prop], value);
    for (const value of dropped) {
      const { id, props } = platform({ [column]: value });
      assert.equal(prop in props, false, `${prop} ${value}`);
      assert.equal(id, 'osmc:46026');
    }
  }
  assert.equal('windKn' in platform({ windspd: 999 }).props, false);
});

test('type and country are put in reading case, and unknown ones left out', () => {
  const labels = (platform_type, country) => {
    const { props } = platform({ platform_type, country });
    return [props.type, props.country];
  };

  assert.deepEqual(labels('SHIPS (GENERIC)', 'UNITED KINGDOM'), [
    'Ships (generic)',
    'United Kingdom',
  ]);
  assert.deepEqual(labels('tide gauge stations', 'GUINEA-BISSAU'), [
    'Tide gauge stations',
    'Guinea-Bissau',
  ]);
  assert.deepEqual(labels('C-MAN WEATHER STATIONS', 'korea (republic of)'), [
    'C-man weather stations',
    'Korea (Republic Of)',
  ]);
  for (const unknown of ['UNKNOWN', 'Unknown', '', '   ', null])
    assert.deepEqual(
      labels(unknown, unknown),
      [undefined, undefined],
      String(unknown),
    );
});

test('a report with no readable time is placed without one', () => {
  for (const time of [null, '', 'not a time']) {
    const feature = platform({ time });
    assert.equal(feature.id, 'osmc:46026');
    assert.equal('time' in feature, false, String(time));
  }
});

test('reports without a platform code or a usable position are dropped', () => {
  const features = observingPlatformFeatures({
    table: {
      columnNames: OSMC_COLUMNS,
      rows: [
        ...table([
          report({ platform_code: null }),
          report({ platform_code: '' }),
          report({ platform_code: '   ' }),
          report({ platform_code: 'NOLAT', latitude: null }),
          report({ platform_code: 'NOLON', longitude: null }),
          report({
            platform_code: 'TEXT',
            latitude: 'north',
            longitude: 'east',
          }),
          report({ platform_code: 'POLE', latitude: 91 }),
          report({
            platform_code: ' SHIP ',
            latitude: '12.5',
            longitude: '47',
          }),
        ]).table.rows,
        // Rows that are not rows at all.
        null,
        'junk',
        { platform_code: 'OBJECT' },
      ],
    },
  });

  assert.equal(features.length, 1);
  assert.equal(features[0].id, 'osmc:SHIP');
  assert.equal(features[0].name, 'SHIP');
  assert.equal(features[0].lat, 12.5);
  assert.equal(features[0].lon, 47);
});

test('an answer that is not an ERDDAP table yields nothing', () => {
  for (const payload of [
    null,
    undefined,
    '',
    'Query error',
    [],
    {},
    { table: null },
    { table: {} },
    { table: { columnNames: OSMC_COLUMNS } },
    { table: { rows: [['46026']] } },
    { table: { columnNames: 'platform_code', rows: 'none' } },
    // A table with rows but no platform column names no platform.
    {
      table: {
        columnNames: ['latitude', 'longitude'],
        rows: [[37.75, -122.84]],
      },
    },
  ])
    assert.deepEqual(
      observingPlatformFeatures(payload),
      [],
      JSON.stringify(payload),
    );
});

test('the OSMC dataset asks for its window from the clock it is given', async () => {
  const caller = new AbortController();
  const { calls, fetchUpstream } = upstream(() =>
    table([
      report(),
      report({
        platform_code: '5601234',
        platform_type: 'DRIFTING BUOYS (GENERIC)',
        latitude: 12.5,
        longitude: 47,
      }),
    ]),
  );

  const features = await osmcPlatforms.load({
    fetchUpstream,
    now: () => NOW,
    signal: caller.signal,
  });

  assert.deepEqual(ids(features), ['osmc:46026', 'osmc:5601234']);
  assert.deepEqual(kinds(features), ['moored', 'drifter']);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, osmcUrl(NOW));
  assert.deepEqual(Object.keys(calls[0].options).sort(), [
    'signal',
    'timeoutMs',
  ]);
  assert.equal(calls[0].options.signal, caller.signal);
  assert.equal(calls[0].options.timeoutMs, 60_000);
});

test('an OSMC answer with no platforms is a failed load, not an empty sea', async () => {
  for (const payload of [
    table([]),
    {},
    null,
    table([report({ latitude: null })]),
  ])
    await assert.rejects(
      osmcPlatforms.load({ ...upstream(() => payload), now: () => NOW }),
      { message: 'OSMC returned no platforms' },
    );

  await assert.rejects(
    osmcPlatforms.load({
      ...upstream(() => Object.assign(new Error('HTTP 502'), { status: 502 })),
      now: () => NOW,
    }),
    { message: 'HTTP 502', status: 502 },
  );
});

// ── Tide gauges worldwide (IOC) ───────────────────────────────────────────

/** `2026-12-18 11:50:00.000`: how IOC stamps a reading (UTC, no zone). */
const iocStamp = (ms) =>
  new Date(ms).toISOString().replace('T', ' ').replace('Z', '');

/** One row of the IOC station list: one sensor of one station. */
const sensorRow = (overrides = {}) => ({
  Code: 'sfba',
  Location: 'San Francisco',
  countryname: 'USA',
  Lat: '37.807',
  Lon: '-122.465',
  sensor: 'rad',
  rate: '1',
  lasttime: iocStamp(NOW - 10 * MINUTE_MS),
  lastvalue: '1.234',
  ...overrides,
});

const gauges = (rows, nowMs = NOW) => seaLevelStationFeatures(rows, { nowMs });
const gauge = (overrides) => gauges([sensorRow(overrides)])[0];

test('a tide gauge becomes a feature with its latest level', () => {
  assert.deepEqual(gauges([sensorRow()]), [
    {
      id: 'ioc:sfba',
      kind: 'gauge',
      name: 'San Francisco',
      lat: 37.807,
      lon: -122.465,
      time: NOW - 10 * MINUTE_MS,
      url: `${IOC_STATION_PAGE}sfba`,
      props: {
        station: 'sfba',
        country: 'USA',
        gaugeLevel: 1.234,
        sensor: 'Radar',
        intervalMin: 1,
        source: 'IOC',
      },
    },
  ]);
});

test('a station with several sensors is one feature, from the sensor heard last', () => {
  const features = gauges([
    sensorRow({
      Code: 'SOLE',
      Location: 'The Solent',
      countryname: 'United Kingdom',
      Lat: '50.78',
      Lon: '-1.29',
      sensor: 'prs',
      lasttime: iocStamp(NOW - 2 * DAY_MS),
      lastvalue: '9.87',
    }),
    sensorRow({
      Code: 'sole',
      Location: 'The Solent',
      countryname: 'United Kingdom',
      Lat: '50.78',
      Lon: '-1.29',
      sensor: 'bub',
      rate: '5',
      lasttime: iocStamp(NOW - 5 * MINUTE_MS),
      lastvalue: '2.5',
    }),
    // Heard at the same moment as the bubbler: the first of the two stands.
    sensorRow({
      Code: 'Sole',
      Location: 'The Solent',
      sensor: 'flt',
      lasttime: iocStamp(NOW - 5 * MINUTE_MS),
      lastvalue: '3.3',
    }),
    sensorRow(),
  ]);

  assert.deepEqual(ids(features), ['ioc:sole', 'ioc:sfba']);
  const [solent] = features;
  assert.equal(solent.kind, 'gauge');
  assert.equal(solent.time, NOW - 5 * MINUTE_MS);
  assert.equal(solent.url, `${IOC_STATION_PAGE}sole`);
  assert.deepEqual(solent.props, {
    station: 'sole',
    country: 'United Kingdom',
    gaugeLevel: 2.5,
    sensor: 'Bubbler',
    intervalMin: 5,
    source: 'IOC',
  });

  // Row order does not matter: the newest sensor stands either way.
  const reversed = gauges([
    sensorRow({
      Code: 'sole',
      sensor: 'bub',
      lasttime: iocStamp(NOW - HOUR_MS),
    }),
    sensorRow({
      Code: 'sole',
      sensor: 'prs',
      lasttime: iocStamp(NOW - DAY_MS),
    }),
  ]);
  assert.equal(reversed.length, 1);
  assert.equal(reversed[0].props.sensor, 'Bubbler');
  assert.equal(reversed[0].time, NOW - HOUR_MS);
});

test('a gauge heard within three hours is live; one silent over thirty days is dropped', () => {
  const SECOND_MS = 1000;
  const heard = (agoMs) => sensorRow({ lasttime: iocStamp(NOW - agoMs) });
  const kindAfter = (agoMs) => gauges([heard(agoMs)])[0]?.kind ?? null;

  assert.equal(kindAfter(0), 'gauge');
  assert.equal(kindAfter(3 * HOUR_MS), 'gauge');
  assert.equal(kindAfter(3 * HOUR_MS + SECOND_MS), 'gauge-quiet');
  assert.equal(kindAfter(29 * DAY_MS), 'gauge-quiet');
  assert.equal(kindAfter(30 * DAY_MS), 'gauge-quiet');
  assert.equal(kindAfter(30 * DAY_MS + SECOND_MS), null);
  assert.equal(kindAfter(400 * DAY_MS), null);

  // One live sensor keeps a station whose other sensor died long ago.
  const mixed = gauges([
    sensorRow({ sensor: 'prs', lasttime: iocStamp(NOW - 90 * DAY_MS) }),
    sensorRow({ sensor: 'rad', lasttime: iocStamp(NOW - HOUR_MS) }),
  ]);
  assert.deepEqual(kinds(mixed), ['gauge']);
  assert.equal(mixed[0].props.sensor, 'Radar');
});

test('a stamp more than an hour ahead of the clock is not believed', () => {
  const SECOND_MS = 1000;
  const ahead = (ms) => gauges([sensorRow({ lasttime: iocStamp(NOW + ms) })]);

  // A clock that runs a little fast is still a live gauge.
  assert.deepEqual(kinds(ahead(10 * MINUTE_MS)), ['gauge']);
  assert.deepEqual(kinds(ahead(HOUR_MS)), ['gauge']);
  assert.deepEqual(ahead(HOUR_MS + SECOND_MS), []);
  assert.deepEqual(ahead(300 * DAY_MS), []);

  // The impossible stamp does not hide the same station's honest sensor.
  const [station] = gauges([
    sensorRow({ sensor: 'bub', lasttime: iocStamp(NOW + 5 * DAY_MS) }),
    sensorRow({ sensor: 'rad', lasttime: iocStamp(NOW - 4 * HOUR_MS) }),
  ]);
  assert.equal(station.kind, 'gauge-quiet');
  assert.equal(station.time, NOW - 4 * HOUR_MS);
  assert.equal(station.props.sensor, 'Radar');
});

test('IOC stamps are read as UTC, with or without a fraction', () => {
  const nowMs = Date.UTC(2026, 10, 12, 15);
  const timeOf = (lasttime) =>
    gauges([sensorRow({ lasttime })], nowMs)[0]?.time ?? null;

  assert.equal(timeOf('2026-11-12 14:00:00.000'), Date.UTC(2026, 10, 12, 14));
  assert.equal(timeOf('2026-11-12 14:00:00'), Date.UTC(2026, 10, 12, 14));
  assert.equal(
    timeOf(' 2026-11-12 14:30:15.250 '),
    Date.UTC(2026, 10, 12, 14, 30, 15),
  );
  assert.equal(timeOf('2026-11-12T14:00:00'), Date.UTC(2026, 10, 12, 14));

  // A sensor that has never reported, or whose stamp cannot be read.
  for (const lasttime of [null, undefined, '', '   ', 'never', '12/11/2026'])
    assert.equal(timeOf(lasttime), null, String(lasttime));
});

test('sensor codes are spelled out, and unknown ones shown as written', () => {
  const sensorOf = (sensor) => gauge({ sensor }).props.sensor;

  for (const [code, label] of [
    ['rad', 'Radar'],
    ['ra2', 'Radar'],
    ['prs', 'Pressure'],
    ['pr1', 'Pressure'],
    ['pr2', 'Pressure'],
    ['pwl', 'Primary water level'],
    ['bwl', 'Backup water level'],
    ['bub', 'Bubbler'],
    ['flt', 'Float'],
    ['enc', 'Encoder'],
    ['aqu', 'Acoustic'],
    ['wls', 'Water level sensor'],
    ['prt', 'Deep-ocean pressure'],
    ['atm', 'Atmospheric pressure'],
    ['bat', 'Battery voltage'],
    ['RAD', 'Radar'],
    ['Flt', 'Float'],
    // Codes the table does not list.
    ['ecs', 'ecs'],
    ['STP', 'stp'],
    ['a-very-long-sensor-code', 'a-very-long…'],
  ])
    assert.equal(sensorOf(code), label, code);

  for (const none of [null, undefined, '', '  '])
    assert.equal(
      'sensor' in gauge({ sensor: none }).props,
      false,
      String(none),
    );
});

test('a station is named by its location, else by its code, and links to its page', () => {
  assert.equal(
    gauge({ Location: ' Singapore  Strait ' }).name,
    'Singapore Strait',
  );
  for (const blank of [null, undefined, '', '   '])
    assert.equal(gauge({ Location: blank }).name, 'SFBA', String(blank));

  const odd = gauge({ Code: ' St H/1 ' });
  assert.equal(odd.id, 'ioc:st h/1');
  assert.equal(odd.props.station, 'st h/1');
  assert.equal(odd.url, `${IOC_STATION_PAGE}st%20h%2F1`);

  for (const blank of [null, undefined, '', '   '])
    assert.equal('country' in gauge({ countryname: blank }).props, false);
});

test('rows without a station code or a usable position are dropped', () => {
  for (const overrides of [
    { Code: null },
    { Code: undefined },
    { Code: '' },
    { Code: '   ' },
    { Lat: null, Lon: null },
    { Lat: '', Lon: '' },
    { Lat: '37.8', Lon: null },
    { Lat: 'north', Lon: 'west' },
    { Lat: '95', Lon: '-122.4' },
  ])
    assert.deepEqual(
      gauges([sensorRow(overrides)]),
      [],
      JSON.stringify(overrides),
    );

  // Numbers as numbers, and the lower-case keys some rows carry.
  const numeric = gauge({ Lat: 1.25, Lon: 103.75 });
  assert.deepEqual([numeric.lat, numeric.lon], [1.25, 103.75]);
  const lower = gauge({
    Lat: undefined,
    Lon: undefined,
    lat: '50.78',
    lon: '-1.29',
  });
  assert.deepEqual([lower.lat, lower.lon], [50.78, -1.29]);
});

test('a level of zero is a reading, and a blank one is not', () => {
  const readings = (lastvalue, rate) => {
    const { gaugeLevel, intervalMin } = gauge({ lastvalue, rate }).props;
    return [gaugeLevel, intervalMin];
  };

  assert.deepEqual(readings(0, 15), [0, 15]);
  assert.deepEqual(readings('0.000', '15'), [0, 15]);
  assert.deepEqual(readings('-0.42', '0.5'), [-0.42, 0.5]);
  assert.deepEqual(readings('', ''), [undefined, undefined]);
  assert.deepEqual(readings(null, null), [undefined, undefined]);
  assert.deepEqual(readings('n/a', 'fast'), [undefined, undefined]);
});

test('a row of nines is a sensor without a reading, on a gauge still shown', () => {
  for (const lastvalue of [-999, '-999', '-999.000', -99, -9999, -99999.9]) {
    const station = gauge({ lastvalue });
    assert.equal('gaugeLevel' in station.props, false, String(lastvalue));
    assert.equal(station.kind, 'gauge');
    assert.equal(station.props.sensor, 'Radar');
  }
  // As low, and as high, as the list's own readings go.
  for (const lastvalue of [-9.985, 87.138])
    assert.equal(gauge({ lastvalue }).props.gaugeLevel, lastvalue);
});

test("a battery's voltage, the air pressure and an ocean's depth are not sea levels", () => {
  for (const [sensor, lastvalue, label] of [
    // DART SSE of Adak Island: the height of the water above its sensor.
    ['prt', 5603.808, 'Deep-ocean pressure'],
    ['bat', 4.19, 'Battery voltage'],
    ['BAT', '0.013', 'Battery voltage'],
    ['atm', 1.01786, 'Atmospheric pressure'],
  ]) {
    const station = gauge({ sensor, lastvalue });
    assert.equal('gaugeLevel' in station.props, false, sensor);
    assert.equal(station.props.sensor, label);
    assert.equal(station.kind, 'gauge');
  }
  // A code the table does not know may well be a level.
  assert.equal(
    gauge({ sensor: 'ecs', lastvalue: 2.49 }).props.gaugeLevel,
    2.49,
  );
});

test('anything that is not a station list yields nothing', () => {
  for (const payload of [
    null,
    undefined,
    '',
    '<html>Service unavailable</html>',
    {},
    { stations: [sensorRow()] },
    [null, undefined, 7, 'row', [], {}],
  ])
    assert.deepEqual(gauges(payload), [], JSON.stringify(payload));
});

test('the IOC dataset reads the whole station list against the clock it is given', async () => {
  const caller = new AbortController();
  const { calls, fetchUpstream } = upstream(() => [
    sensorRow(),
    sensorRow({ Code: 'sole', lasttime: iocStamp(NOW - 5 * HOUR_MS) }),
    sensorRow({ Code: 'gone', lasttime: iocStamp(NOW - 31 * DAY_MS) }),
  ]);

  const features = await iocSeaLevel.load({
    fetchUpstream,
    now: () => NOW,
    signal: caller.signal,
  });

  assert.deepEqual(ids(features), ['ioc:sfba', 'ioc:sole']);
  assert.deepEqual(kinds(features), ['gauge', 'gauge-quiet']);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, IOC_STATIONS);
  assert.deepEqual(Object.keys(calls[0].options).sort(), [
    'signal',
    'timeoutMs',
  ]);
  assert.equal(calls[0].options.signal, caller.signal);
  assert.equal(calls[0].options.timeoutMs, 60_000);

  // The same list a month and a day later holds no gauge worth drawing.
  await assert.rejects(
    iocSeaLevel.load({
      ...upstream(() => [sensorRow()]),
      now: () => NOW + 31 * DAY_MS,
    }),
    { message: 'IOC returned no stations' },
  );
});

test('an IOC answer with no stations is a failed load', async () => {
  for (const payload of [[], null, {}, 'Too many requests'])
    await assert.rejects(
      iocSeaLevel.load({ ...upstream(() => payload), now: () => NOW }),
      { message: 'IOC returned no stations' },
    );

  await assert.rejects(
    iocSeaLevel.load({
      ...upstream(() => new Error('HTTP 503')),
      now: () => NOW,
    }),
    { message: 'HTTP 503' },
  );
});

// ── Named Antarctic icebergs (US National Ice Center) ─────────────────────

const ICEBERG_HEADER =
  'Iceberg,Length (NM),Width (NM),Latitude,Longitude,Last Update,Area (sqKM)';
const icebergCsv = (...rows) => [ICEBERG_HEADER, ...rows, ''].join('\r\n');
const ICEBERGS = icebergCsv(
  'B51,15,3,-74.25,-131.45,12/18/2026,75.05',
  'D15A,51,22,-66.63,81.92,12/18/2026,3037.47',
  'C36,23,16,-67.47,146.55,12/4/2026,848.13',
);
const iceberg = (row) => icebergFeatures(icebergCsv(row))[0];

test('the iceberg table becomes features, largest first', () => {
  assert.deepEqual(icebergFeatures(ICEBERGS), [
    {
      id: 'iceberg:D15A',
      kind: 'giant',
      name: 'Iceberg D15A',
      lat: -66.63,
      lon: 81.92,
      time: Date.UTC(2026, 11, 18),
      url: USNIC_PAGE,
      props: { lengthNm: 51, widthNm: 22, areaKm2: 3037.47 },
    },
    {
      id: 'iceberg:C36',
      kind: 'iceberg',
      name: 'Iceberg C36',
      lat: -67.47,
      lon: 146.55,
      time: Date.UTC(2026, 11, 4),
      url: USNIC_PAGE,
      props: { lengthNm: 23, widthNm: 16, areaKm2: 848.13 },
    },
    {
      id: 'iceberg:B51',
      kind: 'iceberg',
      name: 'Iceberg B51',
      lat: -74.25,
      lon: -131.45,
      time: Date.UTC(2026, 11, 18),
      url: USNIC_PAGE,
      props: { lengthNm: 15, widthNm: 3, areaKm2: 75.05 },
    },
  ]);
});

test('an iceberg of a thousand square kilometres or more is a giant', () => {
  const kindFor = (area) => iceberg(`A1,20,10,-70,10,12/18/2026,${area}`).kind;

  assert.equal(kindFor('1000'), 'giant');
  assert.equal(kindFor('1000.01'), 'giant');
  assert.equal(kindFor('5800'), 'giant');
  assert.equal(kindFor('999.99'), 'iceberg');
  assert.equal(kindFor('0'), 'iceberg');
  // An iceberg nobody has measured is not assumed to be a giant.
  assert.equal(kindFor(''), 'iceberg');
  assert.equal(kindFor('large'), 'iceberg');
});

test('icebergs nobody has sized come after the measured ones', () => {
  const features = icebergFeatures(
    icebergCsv(
      'U1,,,-70,10,12/18/2026,',
      'S1,5,2,-70,11,12/18/2026,40',
      'G1,40,30,-70,12,12/18/2026,4000',
      'U2,3,1,-70,13,12/18/2026,unknown',
      'M1,22,12,-70,14,12/18/2026,900',
    ),
  );

  assert.deepEqual(ids(features), [
    'iceberg:G1',
    'iceberg:M1',
    'iceberg:S1',
    'iceberg:U1',
    'iceberg:U2',
  ]);
  assert.deepEqual(features[3].props, {});
  assert.deepEqual(features[4].props, { lengthNm: 3, widthNm: 1 });
});

test('the table is read by column name, with or without a byte-order mark', () => {
  const reordered = [
    '\uFEFFLatitude,Longitude,Area (sqKM), Iceberg ,Last Update,Width (NM),Length (NM)',
    '-66.63,81.92,3037.47,D15A,12/18/2026,22,51',
  ].join('\n');

  assert.deepEqual(icebergFeatures(reordered), [
    {
      id: 'iceberg:D15A',
      kind: 'giant',
      name: 'Iceberg D15A',
      lat: -66.63,
      lon: 81.92,
      time: Date.UTC(2026, 11, 18),
      url: USNIC_PAGE,
      props: { lengthNm: 51, widthNm: 22, areaKm2: 3037.47 },
    },
  ]);
  assert.deepEqual(
    icebergFeatures(`\uFEFF${ICEBERGS}`),
    icebergFeatures(ICEBERGS),
  );
});

test('the update date is read as a UTC day', () => {
  const timeOf = (date) => iceberg(`A1,20,10,-70,10,${date},500`).time;

  assert.equal(timeOf('12/18/2026'), Date.UTC(2026, 11, 18));
  assert.equal(timeOf('1/2/2026'), Date.UTC(2026, 0, 2));
  assert.equal(timeOf('01/02/2026'), Date.UTC(2026, 0, 2));
  assert.equal(timeOf(' 2/29/2028 '), Date.UTC(2028, 1, 29));

  // Any other way of writing a date is no date, rather than a guess.
  for (const date of [
    '',
    '2026-12-18',
    '12/18/26',
    '18 Dec 2026',
    '12/18/2026 14:00',
  ])
    assert.equal(timeOf(date), undefined, date);
});

test('rows without a name or a usable position are dropped', () => {
  const features = icebergFeatures(
    icebergCsv(
      ',20,10,-70,10,12/18/2026,500',
      '   ,20,10,-70,10,12/18/2026,500',
      'NOPOS,20,10,,,12/18/2026,500',
      'NOLON,20,10,-70,,12/18/2026,500',
      'TEXT,20,10,south,east,12/18/2026,500',
      'POLE,20,10,-95,10,12/18/2026,500',
      'SHORT',
      'A23A,40,32,-75.5,-41.25,12/18/2026,3500',
    ),
  );

  assert.deepEqual(ids(features), ['iceberg:A23A']);
});

test('anything that is not the iceberg table yields nothing', () => {
  for (const payload of [
    null,
    undefined,
    '',
    '\uFEFF',
    `${ICEBERG_HEADER}\r\n`,
    '<html><body>Service unavailable</body></html>',
    // A table of something else entirely.
    'Station,Latitude,Longitude\r\nSolent,50.78,-1.29\r\n',
    42,
    {},
  ])
    assert.deepEqual(icebergFeatures(payload), [], JSON.stringify(payload));
});

test('the iceberg dataset downloads the current table as text', async () => {
  const caller = new AbortController();
  const { calls, fetchUpstream } = upstream(() => ICEBERGS);

  const features = await usnicIcebergs.load({
    fetchUpstream,
    signal: caller.signal,
  });

  assert.deepEqual(ids(features), [
    'iceberg:D15A',
    'iceberg:C36',
    'iceberg:B51',
  ]);
  assert.deepEqual(kinds(features), ['giant', 'iceberg', 'iceberg']);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, USNIC_TABLE);
  assert.deepEqual(Object.keys(calls[0].options).sort(), [
    'json',
    'redirect',
    'signal',
  ]);
  // The download address answers with a redirect to the dated file.
  assert.equal(calls[0].options.json, false);
  assert.equal(calls[0].options.redirect, 'follow');
  assert.equal(calls[0].options.signal, caller.signal);
});

test('a download with no icebergs in it is a failed load', async () => {
  for (const payload of [
    '',
    null,
    `${ICEBERG_HEADER}\r\n`,
    '<html><body>File not found</body></html>',
  ])
    await assert.rejects(
      usnicIcebergs.load(upstream(() => payload)),
      { message: 'No icebergs in the USNIC table' },
      JSON.stringify(payload),
    );

  await assert.rejects(
    usnicIcebergs.load(upstream(() => new Error('HTTP 404'))),
    {
      message: 'HTTP 404',
    },
  );
});

// ── Dataset descriptors ───────────────────────────────────────────────────

test('each network dataset is a whole-world answer on its own cadence', () => {
  const datasets = [osmcPlatforms, iocSeaLevel, usnicIcebergs];

  assert.deepEqual(
    datasets.map((dataset) => dataset.id),
    ['osmc-platforms', 'ioc-sea-level', 'usnic-icebergs'],
  );
  for (const dataset of datasets) {
    assert.equal(typeof dataset.label, 'string', dataset.id);
    assert.ok(dataset.label.trim(), dataset.id);
    assert.equal(typeof dataset.attribution, 'string', dataset.id);
    assert.ok(dataset.attribution.trim(), dataset.id);
    assert.ok(
      Number.isFinite(dataset.refreshMs) && dataset.refreshMs > 0,
      dataset.id,
    );
    assert.ok(dataset.staleMaxMs > dataset.refreshMs, dataset.id);
    assert.equal(dataset.query, undefined, dataset.id);
    assert.equal(dataset.enabled, undefined, dataset.id);
    assert.equal(typeof dataset.load, 'function', dataset.id);
  }
  // Live readings are refetched within the hour and never kept on disk; the
  // iceberg table changes weekly and is.
  assert.ok(osmcPlatforms.refreshMs <= HOUR_MS);
  assert.ok(iocSeaLevel.refreshMs <= HOUR_MS);
  assert.equal(osmcPlatforms.persist, undefined);
  assert.equal(iocSeaLevel.persist, undefined);
  assert.equal(usnicIcebergs.persist, true);
  // The IOC's terms are part of its credit line.
  assert.match(iocSeaLevel.attribution, /non-commercial/i);
});

test('through the store, each feed is asked for in its own form', async () => {
  const requests = [];
  const store = createMarineStore({
    datasets: [osmcPlatforms, iocSeaLevel, usnicIcebergs],
    persist: false,
    now: () => NOW,
    warn: () => {},
    fetchImpl: async (url, options) => {
      const { hostname } = new URL(url);
      requests.push({
        hostname,
        url,
        asksForJson: /json/.test(options.headers.Accept),
        redirect: options.redirect,
      });
      if (hostname === 'osmc.noaa.gov') return Response.json(table([report()]));
      if (hostname === 'www.ioc-sealevelmonitoring.org')
        return Response.json([sensorRow()]);
      return new Response(ICEBERGS, {
        headers: { 'content-type': 'text/csv' },
      });
    },
  });

  const platforms = await store.get('osmc-platforms');
  const stations = await store.get('ioc-sea-level');
  const icebergs = await store.get('usnic-icebergs');

  assert.deepEqual(ids(platforms.features), ['osmc:46026']);
  assert.deepEqual(ids(stations.features), ['ioc:sfba']);
  assert.deepEqual(ids(icebergs.features), [
    'iceberg:D15A',
    'iceberg:C36',
    'iceberg:B51',
  ]);
  for (const answer of [platforms, stations, icebergs]) {
    assert.equal(answer.ok, true, answer.dataset);
    assert.equal(answer.fetchedAt, NOW, answer.dataset);
  }
  assert.deepEqual(requests, [
    {
      hostname: 'osmc.noaa.gov',
      url: osmcUrl(NOW),
      asksForJson: true,
      redirect: 'error',
    },
    {
      hostname: 'www.ioc-sealevelmonitoring.org',
      url: IOC_STATIONS,
      asksForJson: true,
      redirect: 'error',
    },
    {
      // The iceberg table is text behind a redirect to the dated file.
      hostname: 'usicecenter.gov',
      url: USNIC_TABLE,
      asksForJson: false,
      redirect: 'follow',
    },
  ]);
});
