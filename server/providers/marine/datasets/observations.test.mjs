import assert from 'node:assert/strict';
import test from 'node:test';
import {
  coopsStation_ as coopsStationDetail,
  coopsStations,
  createNdbcBuoys,
  decodeXml,
  ndbcBuoys,
  parseNdbcLatest,
  xmlElements,
} from './observations.js';

const NOW = Date.parse('2026-12-18T12:00:00Z');

// ── XML helpers ───────────────────────────────────────────────────────────

test('decodeXml reads the named and numeric entities', () => {
  assert.equal(
    decodeXml(
      'Platform &quot;A&quot; &amp; tender &lt;spare&gt; &apos;B&apos;',
    ),
    'Platform "A" & tender <spare> \'B\'',
  );
  assert.equal(decodeXml('&#65;&#x42;&#X43; 5&#176;N'), 'ABC 5°N');
  assert.equal(decodeXml('&AMP; &Lt;'), '& <');
  // One pass only: an escaped ampersand does not start a second entity.
  assert.equal(decodeXml('&amp;lt;'), '&lt;');
  // Entities this reader does not know are left as they came.
  assert.equal(decodeXml('5&nbsp;NM &copy; &'), '5&nbsp;NM &copy; &');
  // Code points that are not characters are dropped, not thrown on.
  assert.equal(decodeXml('a&#0;b&#x110000;c&#99999999999;d'), 'abcd');
  assert.equal(decodeXml(null), '');
  assert.equal(decodeXml(undefined), '');
  assert.equal(decodeXml(42), '42');
});

test('xmlElements lists the attributes of every element with that tag', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<stations created="2026-12-18T22:00:02UTC" count="3">
  <station id="46026" lat="37.754" lon="-122.839" name="SAN FRANCISCO - 18NM West of San Francisco, CA" type="buoy"/>
  <station id="62145" name="North Sea &quot;A&quot; &amp; tender" type = "oilrig" ></station>
  <STATION id="ftpc1"
           geo:lat="37.806" data-owner="NOS" />
  <station/>
  <stationary id="not-a-station"/>
</stations>`;

  assert.deepEqual(xmlElements(xml, 'station'), [
    {
      id: '46026',
      lat: '37.754',
      lon: '-122.839',
      name: 'SAN FRANCISCO - 18NM West of San Francisco, CA',
      type: 'buoy',
    },
    { id: '62145', name: 'North Sea "A" & tender', type: 'oilrig' },
    { id: 'ftpc1', 'geo:lat': '37.806', 'data-owner': 'NOS' },
    {},
  ]);
  assert.deepEqual(xmlElements(xml, 'stations'), [
    { created: '2026-12-18T22:00:02UTC', count: '3' },
  ]);
  assert.deepEqual(xmlElements(xml, 'buoy'), []);
  assert.deepEqual(xmlElements('', 'station'), []);
  assert.deepEqual(xmlElements(null, 'station'), []);
  assert.deepEqual(xmlElements(undefined, 'station'), []);
});

// ── NDBC latest observations ──────────────────────────────────────────────

const NDBC_HEADER = [
  '#STN       LAT      LON  YYYY MM DD hh mm WDIR WSPD   GST WVHT  DPD APD MWD   PRES  PTDY  ATMP  WTMP  DEWP  VIS   TIDE',
  '#text      deg      deg   yr mo day hr mn degT  m/s   m/s   m   sec sec degT   hPa   hPa  degC  degC  degC  nmi     ft',
];
const ndbcTable = (...rows) => `${[...NDBC_HEADER, ...rows].join('\n')}\n`;

const SF_BUOY =
  '46026    37.754 -122.839 2026 12 18 21 50 310   7.0   9.0  2.1  13  7.6 285 1019.5  -0.5  13.2  12.9  10.1  8.0   0.42';
const BAY_BUOY =
  '46042    36.787 -122.408 2026 12 18 22 00 330   8.0  11.0   MM  MM   MM  MM 1020.2  -2.8  16.3  18.7  13.5   MM     MM';
const FORT_POINT =
  'FTPC1    37.806 -122.466 2026 12 18 21 54 250   4.6   6.2   MM  MM   MM  MM 1019.9    MM  12.8    MM    MM   MM     MM';

test('a wave period of zero is a blank, and other zeros are readings', () => {
  const calm =
    '22101    37.230  126.020 2026 12 18 22 00   0   0.0   0.0  0.0   0    0  MM 1024.0    MM   0.0   0.0    MM   MM     MM';
  const { readings } = parseNdbcLatest(ndbcTable(calm)).get('22101');
  assert.deepEqual(readings, {
    windDir: 0,
    windSpeed: 0,
    windGust: 0,
    waveHeight: 0,
    pressure: 1024,
    airTemp: 0,
    waterTemp: 0,
  });
});

test('the NDBC table is read by column name, leaving out what is missing', () => {
  const byStation = parseNdbcLatest(ndbcTable(SF_BUOY, BAY_BUOY));

  assert.deepEqual(
    [...byStation],
    [
      [
        '46026',
        {
          lat: 37.754,
          lon: -122.839,
          time: Date.UTC(2026, 11, 18, 21, 50),
          readings: {
            windDir: 310,
            windSpeed: 7,
            windGust: 9,
            waveHeight: 2.1,
            wavePeriod: 13,
            avgWavePeriod: 7.6,
            waveDir: 285,
            pressure: 1019.5,
            pressureTrend: -0.5,
            airTemp: 13.2,
            waterTemp: 12.9,
            dewPoint: 10.1,
            visibility: 8,
            tide: 0.42,
          },
        },
      ],
      [
        '46042',
        {
          lat: 36.787,
          lon: -122.408,
          time: Date.UTC(2026, 11, 18, 22, 0),
          readings: {
            windDir: 330,
            windSpeed: 8,
            windGust: 11,
            pressure: 1020.2,
            pressureTrend: -2.8,
            airTemp: 16.3,
            waterTemp: 18.7,
            dewPoint: 13.5,
          },
        },
      ],
    ],
  );
});

test('the NDBC table follows whatever columns its header names', () => {
  const byStation = parseNdbcLatest(
    [
      '#STN  LAT  LON  YYYY MM DD hh mm WTMP WSPD',
      '#text deg  deg  yr   mo day hr mn degC m/s',
      '62145 53.1 2.8  2026 12 18 21 00 7.4  12.5',
      // A reading of zero is a reading; so is a station on the equator.
      '15009 0.0  -3.051 2026 12 18 21 00 28.8 0.0',
    ].join('\r\n'),
  );

  assert.deepEqual(byStation.get('62145'), {
    lat: 53.1,
    lon: 2.8,
    time: Date.UTC(2026, 11, 18, 21, 0),
    readings: { waterTemp: 7.4, windSpeed: 12.5 },
  });
  assert.deepEqual(byStation.get('15009'), {
    lat: 0,
    lon: -3.051,
    time: Date.UTC(2026, 11, 18, 21, 0),
    readings: { waterTemp: 28.8, windSpeed: 0 },
  });
});

test('NDBC rows that cannot be read are skipped', () => {
  const byStation = parseNdbcLatest(
    ndbcTable(
      // Cut short in transit.
      '46001    56.300 -148.000 2026 12 18 21 50 310   7.0',
      // No position.
      '46002        MM       MM 2026 12 18 21 50 310   7.0   9.0  2.1  13  7.6 285 1019.5  -0.5  13.2  12.9  10.1   MM     MM',
      '',
      '# a comment in the middle of the table',
      // No readable time: the reading is kept, undated.
      '46003    51.300 -155.900 2026 12 18 MM MM 310   7.0   9.0  2.1  13  7.6 285 1019.5  -0.5  13.2  12.9  10.1   MM     MM',
      // Sent twice: the later row wins.
      BAY_BUOY,
      BAY_BUOY.replace(' 8.0 ', ' 9.5 '),
    ),
  );

  assert.deepEqual([...byStation.keys()], ['46003', '46042']);
  assert.equal(byStation.get('46003').time, null);
  assert.equal(byStation.get('46003').readings.windSpeed, 7);
  assert.equal(byStation.get('46042').readings.windSpeed, 9.5);

  // Without its header line the table cannot be read at all.
  assert.equal(parseNdbcLatest(`${SF_BUOY}\n${BAY_BUOY}\n`).size, 0);
  assert.equal(parseNdbcLatest('<html>Service unavailable</html>').size, 0);
  assert.equal(parseNdbcLatest('').size, 0);
  assert.equal(parseNdbcLatest(null).size, 0);
});

// ── NDBC buoys ────────────────────────────────────────────────────────────

const NDBC_LATEST = 'https://www.ndbc.noaa.gov/data/latest_obs/latest_obs.txt';
const NDBC_STATIONS = 'https://www.ndbc.noaa.gov/activestations.xml';

const stationsXml = (...stations) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<stations created="2026-12-18T22:00:02UTC" count="${stations.length}">\n${stations.join('\n')}\n</stations>\n`;
const SF_STATION =
  '<station id="46026" lat="37.754" lon="-122.839" elev="0" name="SAN FRANCISCO - 18NM West of San Francisco, CA" owner="NDBC" pgm="NDBC Meteorological/Ocean" type="buoy" met="y" currents="n" waterquality="n" dart="n"/>';
const FORT_POINT_STATION =
  '<station id="ftpc1" lat="37.806" lon="-122.466" name="9414290 - San Francisco, CA" owner="NOS" pgm="NOS/CO-OPS" type="fixed" met="y" currents="n" waterquality="n" dart="n"/>';
const NORTH_SEA_RIG =
  '<station id="62145" lat="53.102" lon="2.8" name="North Sea &quot;A&quot; AWS" owner="Private Industry Oil Platform" pgm="International Partners" type="oilrig" met="n" currents="n" waterquality="n" dart="n"/>';

/** Answer NDBC's two feeds; an Error stands for that request failing. */
function ndbc({ latest, stations }) {
  const calls = [];
  return {
    calls,
    fetchUpstream: async (url, options) => {
      calls.push({ url, options });
      const answer = url === NDBC_LATEST ? latest : stations;
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
}

test('NDBC stations pair their latest reading with their name and type', async () => {
  const caller = new AbortController();
  const { calls, fetchUpstream } = ndbc({
    latest: ndbcTable(SF_BUOY, BAY_BUOY, FORT_POINT),
    stations: stationsXml(SF_STATION, FORT_POINT_STATION, NORTH_SEA_RIG),
  });

  const { features, partial } = await createNdbcBuoys().load({
    fetchUpstream,
    signal: caller.signal,
  });
  assert.equal(partial, false);

  assert.deepEqual(features, [
    {
      id: 'ndbc:46026',
      kind: 'buoy',
      name: '46026 · SAN FRANCISCO - 18NM West of San Francisco, CA',
      lat: 37.754,
      lon: -122.839,
      time: Date.UTC(2026, 11, 18, 21, 50),
      url: 'https://www.ndbc.noaa.gov/station_page.php?station=46026',
      props: {
        station: '46026',
        owner: 'NDBC',
        program: 'NDBC Meteorological/Ocean',
        windDir: 310,
        windSpeed: 7,
        windGust: 9,
        waveHeight: 2.1,
        wavePeriod: 13,
        avgWavePeriod: 7.6,
        waveDir: 285,
        pressure: 1019.5,
        pressureTrend: -0.5,
        airTemp: 13.2,
        waterTemp: 12.9,
        dewPoint: 10.1,
        visibility: 8,
        tide: 0.42,
      },
    },
    // Reporting, but not in the station list: known only by its id.
    {
      id: 'ndbc:46042',
      kind: 'buoy',
      name: '46042',
      lat: 36.787,
      lon: -122.408,
      time: Date.UTC(2026, 11, 18, 22, 0),
      url: 'https://www.ndbc.noaa.gov/station_page.php?station=46042',
      props: {
        station: '46042',
        windDir: 330,
        windSpeed: 8,
        windGust: 11,
        pressure: 1020.2,
        pressureTrend: -2.8,
        airTemp: 16.3,
        waterTemp: 18.7,
        dewPoint: 13.5,
      },
    },
    // The table writes ids in capitals, the station list in lower case.
    {
      id: 'ndbc:FTPC1',
      kind: 'fixed',
      name: 'FTPC1 · 9414290 - San Francisco, CA',
      lat: 37.806,
      lon: -122.466,
      time: Date.UTC(2026, 11, 18, 21, 54),
      url: 'https://www.ndbc.noaa.gov/station_page.php?station=FTPC1',
      props: {
        station: 'FTPC1',
        owner: 'NOS',
        program: 'NOS/CO-OPS',
        windDir: 250,
        windSpeed: 4.6,
        windGust: 6.2,
        pressure: 1019.9,
        airTemp: 12.8,
      },
    },
    // Listed but silent: placed from the station list, with no time.
    {
      id: 'ndbc:62145',
      kind: 'oilrig',
      name: '62145 · North Sea "A" AWS',
      lat: 53.102,
      lon: 2.8,
      url: 'https://www.ndbc.noaa.gov/station_page.php?station=62145',
      props: {
        station: '62145',
        owner: 'Private Industry Oil Platform',
        program: 'International Partners',
      },
    },
  ]);
  assert.deepEqual(calls, [
    { url: NDBC_LATEST, options: { json: false, signal: caller.signal } },
    { url: NDBC_STATIONS, options: { json: false, signal: caller.signal } },
  ]);
});

test('an NDBC station is drawn by its type, tsunami buoys first', async () => {
  const station = (id, type, dart = 'n') =>
    `<station id="${id}" lat="30" lon="-${id}" name="Station ${id}" type="${type}" dart="${dart}"/>`;
  const row = (id) =>
    `${id}   30.000  -${id}.000 2026 12 18 21 50 310   7.0   9.0  2.1  13  7.6 285 1019.5  -0.5  13.2  12.9  10.1   MM     MM`;
  const { fetchUpstream } = ndbc({
    // Stations 80-85 are reporting; 60-67 are only listed.
    latest: ndbcTable(row(80), row(81), row(82), row(83), row(84), row(85)),
    stations: stationsXml(
      station(60, 'buoy'),
      station(61, 'fixed'),
      station(62, 'oilrig'),
      station(63, 'usv'),
      station(64, 'dart'),
      station(65, 'buoy', 'y'),
      station(66, 'other'),
      station(67, 'tao'),
      station(80, 'other'),
      station(81, 'tao'),
      station(82, 'fixed'),
      station(83, 'dart', 'y'),
    ),
  });

  const { features } = await createNdbcBuoys().load({ fetchUpstream });

  assert.deepEqual(
    Object.fromEntries(
      features.map((feature) => [feature.props.station, feature.kind]),
    ),
    {
      60: 'buoy',
      61: 'fixed',
      62: 'oilrig',
      63: 'usv',
      64: 'dart',
      65: 'dart',
      // A type the map has no symbol for is "other" until it reports.
      66: 'other',
      67: 'other',
      80: 'buoy',
      81: 'buoy',
      82: 'fixed',
      83: 'dart',
      // Reporting without a station record at all.
      84: 'buoy',
      85: 'buoy',
    },
  );
});

test('NDBC readings survive the station list failing; nothing survives the table failing', async () => {
  const without = ndbc({
    latest: ndbcTable(SF_BUOY, FORT_POINT),
    stations: new Error('HTTP 503'),
  });
  const { features, partial } = await createNdbcBuoys().load({
    fetchUpstream: without.fetchUpstream,
  });
  // Names, types and the stations that are silent are missing.
  assert.equal(partial, true);

  assert.deepEqual(
    features.map((feature) => [feature.id, feature.kind, feature.name]),
    [
      ['ndbc:46026', 'buoy', '46026'],
      ['ndbc:FTPC1', 'buoy', 'FTPC1'],
    ],
  );
  assert.equal(features[0].props.waveHeight, 2.1);
  assert.equal('owner' in features[0].props, false);

  await assert.rejects(
    createNdbcBuoys().load(
      ndbc({
        latest: new Error('HTTP 500'),
        stations: stationsXml(SF_STATION),
      }),
    ),
    { message: 'HTTP 500' },
  );
});

test('the station list read last stands in for one that does not come', async () => {
  const buoys = createNdbcBuoys();
  await buoys.load(
    ndbc({ latest: ndbcTable(SF_BUOY), stations: stationsXml(SF_STATION) }),
  );

  for (const stations of [new Error('HTTP 503'), '<html>Back soon</html>']) {
    const { features, partial } = await buoys.load(
      ndbc({ latest: ndbcTable(SF_BUOY, FORT_POINT), stations }),
    );
    // The new readings are whole: names do not change by the hour.
    assert.equal(partial, false);
    assert.deepEqual(
      features.map((feature) => feature.id),
      ['ndbc:46026', 'ndbc:FTPC1'],
    );
    assert.match(features[0].name, /^46026 · /);
  }
});

test('NDBC stations with nowhere to draw them are skipped', async () => {
  const { fetchUpstream } = ndbc({
    latest: ndbcTable(
      '99001    95.000 -122.000 2026 12 18 21 50 310   7.0   9.0  2.1  13  7.6 285 1019.5  -0.5  13.2  12.9  10.1   MM     MM',
      SF_BUOY,
    ),
    stations: stationsXml(
      '<station id="99002" name="No position" type="buoy"/>',
      '<station id="99003" lat="north" lon="west" name="Unreadable position" type="buoy"/>',
      '<station id="99004" lat="-91" lon="10" name="Off the globe" type="buoy"/>',
      SF_STATION,
    ),
  });

  const { features } = await createNdbcBuoys().load({ fetchUpstream });

  assert.deepEqual(
    features.map((feature) => feature.id),
    ['ndbc:46026'],
  );
});

test('an NDBC station without an id is skipped', async () => {
  const { fetchUpstream } = ndbc({
    latest: ndbcTable(SF_BUOY),
    stations: stationsXml(
      '<station name="Unnumbered buoy" lat="10" lon="10" type="buoy"/>',
      SF_STATION,
    ),
  });

  const { features } = await createNdbcBuoys().load({ fetchUpstream });

  assert.deepEqual(
    features.map((feature) => feature.id),
    ['ndbc:46026'],
  );
});

test('an NDBC answer without readings is a fault, not a calm sea', async () => {
  for (const latest of ['', '<html>Back soon</html>', ndbcTable()])
    await assert.rejects(
      createNdbcBuoys().load(
        ndbc({ latest, stations: stationsXml(SF_STATION) }),
      ),
      { message: 'NDBC answered without its readings' },
    );
});

// ── CO-OPS stations ───────────────────────────────────────────────────────

const COOPS_META =
  'https://api.tidesandcurrents.noaa.gov/mdapi/prod/webapi/stations.json';

const SF_GAUGE = {
  tidal: true,
  greatlakes: false,
  shefcode: 'FTPC1',
  state: 'CA',
  timezone: 'PST',
  timezonecorr: -8,
  observedst: true,
  stormsurge: true,
  id: '9414290',
  name: 'San Francisco',
  lat: 37.806306,
  lng: -122.465889,
  affiliations: 'NWLON',
};
const LAKE_GAUGE = {
  tidal: false,
  greatlakes: true,
  timezone: 'EST',
  id: '9099004',
  name: 'Lake Superior Gauge',
  lat: 46.501,
  lng: -84.373,
};

/** Answer the two CO-OPS station lists; an Error stands for a failure. */
function coops({ levels, predictions }) {
  const calls = [];
  return {
    calls,
    fetchUpstream: async (url, options) => {
      calls.push({ url, options });
      const answer = url.endsWith('type=waterlevels') ? levels : predictions;
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
}

test('CO-OPS lists its water level stations, then the prediction-only ones', async () => {
  const caller = new AbortController();
  const { calls, fetchUpstream } = coops({
    levels: { count: 2, units: null, stations: [SF_GAUGE, LAKE_GAUGE] },
    predictions: {
      count: 3,
      stations: [
        // Already listed as a gauge: it stays a gauge.
        { ...SF_GAUGE, type: 'R', reference_id: '' },
        {
          state: 'CA',
          type: 'S',
          reference_id: '9414290',
          timezonecorr: -8,
          id: '9414764',
          name: 'Oakland Inner Harbor',
          lat: 37.795,
          lng: -122.282,
        },
        {
          state: 'CA',
          type: 'R',
          reference_id: '',
          id: 9414750,
          name: 'Oakland Middle Harbor',
          lat: 37.8,
          lng: -122.33,
        },
      ],
    },
  });

  const { features, partial } = await coopsStations.load({
    fetchUpstream,
    signal: caller.signal,
  });
  assert.equal(partial, false);

  assert.deepEqual(features, [
    {
      id: 'coops:9414290',
      kind: 'waterlevel',
      name: 'San Francisco, CA',
      lat: 37.80631,
      lon: -122.46589,
      url: 'https://tidesandcurrents.noaa.gov/stationhome.html?id=9414290',
      props: { station: '9414290', state: 'CA', timezone: 'PST' },
    },
    {
      id: 'coops:9099004',
      kind: 'lake',
      name: 'Lake Superior Gauge',
      lat: 46.501,
      lon: -84.373,
      url: 'https://tidesandcurrents.noaa.gov/stationhome.html?id=9099004',
      props: { station: '9099004', timezone: 'EST' },
    },
    {
      id: 'coops:9414764',
      kind: 'prediction',
      name: 'Oakland Inner Harbor, CA',
      lat: 37.795,
      lon: -122.282,
      url: 'https://tidesandcurrents.noaa.gov/stationhome.html?id=9414764',
      props: {
        station: '9414764',
        state: 'CA',
        reference: '9414290',
        tideType: 'Subordinate',
      },
    },
    {
      id: 'coops:9414750',
      kind: 'prediction',
      name: 'Oakland Middle Harbor, CA',
      lat: 37.8,
      lon: -122.33,
      url: 'https://tidesandcurrents.noaa.gov/stationhome.html?id=9414750',
      props: { station: '9414750', state: 'CA', tideType: 'Harmonic' },
    },
  ]);
  assert.deepEqual(calls, [
    {
      url: `${COOPS_META}?type=waterlevels`,
      options: { signal: caller.signal },
    },
    {
      url: `${COOPS_META}?type=tidepredictions`,
      options: { signal: caller.signal },
    },
  ]);
});

test('CO-OPS gauges survive the prediction list failing; nothing survives the gauge list failing', async () => {
  const { features: gauges, partial } = await coopsStations.load(
    coops({
      levels: { stations: [SF_GAUGE] },
      predictions: new Error('HTTP 504'),
    }),
  );
  assert.deepEqual(
    gauges.map((feature) => [feature.id, feature.kind]),
    [['coops:9414290', 'waterlevel']],
  );
  assert.equal(partial, true);

  await assert.rejects(
    coopsStations.load(
      coops({
        levels: new Error('HTTP 500'),
        predictions: { stations: [SF_GAUGE] },
      }),
    ),
    { message: 'HTTP 500' },
  );
});

test('CO-OPS stations without a usable position are skipped', async () => {
  const { features } = await coopsStations.load(
    coops({
      levels: {
        stations: [
          { id: '9410001', name: 'No position' },
          { id: '9410002', name: 'Half a position', lat: 37.8 },
          { id: '9410003', name: 'Off the globe', lat: 137.8, lng: -122.4 },
          { id: '9410004', name: 'Unreadable', lat: 'n/a', lng: 'n/a' },
          SF_GAUGE,
        ],
      },
      predictions: { stations: [{ id: '9410005', name: 'No position' }] },
    }),
  );

  assert.deepEqual(
    features.map((feature) => feature.id),
    ['coops:9414290'],
  );

  // An answer with no station list at all is a failure, not an empty coast.
  await assert.rejects(
    coopsStations.load(
      coops({ levels: {}, predictions: { stations: [SF_GAUGE] } }),
    ),
    { message: 'CO-OPS answered without a station list' },
  );
  const unpredicted = await coopsStations.load(
    coops({ levels: { stations: [SF_GAUGE] }, predictions: {} }),
  );
  assert.equal(unpredicted.features.length, 1);
  assert.equal(unpredicted.partial, true);
});

test('a CO-OPS station without an id is skipped', async () => {
  const { features } = await coopsStations.load(
    coops({
      levels: {
        stations: [{ name: 'Unnumbered gauge', lat: 37.8, lng: -122.4 }],
      },
      predictions: { stations: [] },
    }),
  );

  assert.deepEqual(features, []);
});

// ── One CO-OPS station's live readings ────────────────────────────────────

const params = (values) => new URLSearchParams(values);
const COOPS_DATA = 'https://api.tidesandcurrents.noaa.gov/api/prod/datagetter';
const METADATA = {
  id: '9414290',
  name: 'San Francisco',
  lat: '37.8063',
  lon: '-122.4659',
};
const NO_DATA = {
  error: {
    message:
      'No data was found. This product may not be offered at this station.',
  },
};

/** Ask for one station's detail; `products` maps a product to its answer. */
function detail(products, { now = NOW, id = '9414290' } = {}) {
  const calls = [];
  const caller = new AbortController();
  const loaded = coopsStationDetail.load({
    args: { key: id, id },
    now: () => now,
    signal: caller.signal,
    fetchUpstream: async (url, options) => {
      const parsed = new URL(url);
      const query = Object.fromEntries(parsed.searchParams);
      calls.push({
        base: `${parsed.origin}${parsed.pathname}`,
        params: query,
        options,
      });
      const answer = products[query.product];
      if (answer === undefined) throw new Error('HTTP 400');
      return answer;
    },
  });
  return { loaded, calls, signal: caller.signal };
}

test('a station detail must be asked for by a plain station id', () => {
  assert.deepEqual(coopsStationDetail.query(params({ id: '9414290' })), {
    key: '9414290',
    id: '9414290',
  });
  // However it is written, it is one station.
  for (const id of [' TWC0419 ', 'twc0419'])
    assert.deepEqual(coopsStationDetail.query(params({ id })), {
      key: 'TWC0419',
      id: 'TWC0419',
    });
  assert.deepEqual(
    coopsStationDetail.query(params({ id: '12345' })).id,
    '12345',
  );
  assert.deepEqual(
    coopsStationDetail.query(params({ id: '123456789' })).id,
    '123456789',
  );

  for (const id of [
    undefined,
    '',
    '   ',
    '1234',
    '1234567890',
    '94142-90',
    '9414290&product=wind',
    '9414290/..',
    '94 14290',
    'São1234',
  ])
    assert.throws(
      () => coopsStationDetail.query(params(id === undefined ? {} : { id })),
      { code: 'invalid_station', queryError: true, status: 400 },
      String(id),
    );
});

test('a station detail gathers the live readings and the next four tides', async () => {
  const reading = (v) => ({
    metadata: METADATA,
    data: [{ t: '2026-12-18 11:54', v, f: '0,0,0' }],
  });
  const { loaded, calls, signal } = detail({
    water_level: {
      metadata: METADATA,
      data: [
        { t: '2026-12-18 11:54', v: '1.234', s: '0.012', f: '1,0,0,0', q: 'p' },
      ],
    },
    predictions: {
      predictions: [
        { t: '2026-12-18 05:02', v: '0.310', type: 'L' },
        { t: '2026-12-18 13:12', v: '1.560', type: 'H' },
        { t: '2026-12-18 19:47', v: '-0.118', type: 'L' },
        { t: '2026-12-19 01:30', v: '1.207', type: 'H' },
        { t: '2026-12-19 07:05', v: '0.840', type: 'L' },
        { t: '2026-12-19 13:50', v: '1.600', type: 'H' },
      ],
    },
    water_temperature: reading('12.6'),
    air_temperature: reading('11.3'),
    wind: {
      metadata: METADATA,
      data: [
        {
          t: '2026-12-18 11:54',
          s: '4.10',
          d: '270.00',
          dr: 'W',
          g: '6.30',
          f: '0,0',
        },
      ],
    },
    air_pressure: reading('1019.8'),
  });

  const { features, partial } = await loaded;
  assert.equal(partial, false);
  assert.deepEqual(features, [
    {
      id: 'coops:9414290',
      kind: 'waterlevel',
      name: 'San Francisco',
      lat: 37.8063,
      lon: -122.4659,
      time: Date.UTC(2026, 11, 18, 11, 54),
      props: {
        station: '9414290',
        waterLevel: 1.234,
        // The 05:02 low has passed; the sixth tide is one too many.
        tide1: 'High 1.56 m · 12-18 13:12Z',
        tide2: 'Low -0.12 m · 12-18 19:47Z',
        tide3: 'High 1.21 m · 12-19 01:30Z',
        tide4: 'Low 0.84 m · 12-19 07:05Z',
        waterTemp: 12.6,
        airTemp: 11.3,
        windSpeed: 4.1,
        windDir: 270,
        windGust: 6.3,
        pressure: 1019.8,
      },
    },
  ]);

  const common = {
    station: '9414290',
    units: 'metric',
    time_zone: 'gmt',
    format: 'json',
    application: 'poseidon',
  };
  assert.deepEqual(
    calls.map((call) => call.params),
    [
      { ...common, product: 'water_level', date: 'latest', datum: 'MLLW' },
      {
        ...common,
        product: 'predictions',
        begin_date: '20261218',
        range: '48',
        interval: 'hilo',
        datum: 'MLLW',
      },
      { ...common, product: 'water_temperature', date: 'latest' },
      { ...common, product: 'air_temperature', date: 'latest' },
      { ...common, product: 'wind', date: 'latest' },
      { ...common, product: 'air_pressure', date: 'latest' },
    ],
  );
  for (const call of calls) {
    assert.equal(call.base, COOPS_DATA);
    assert.deepEqual(call.options, { signal });
  }
});

test('tide predictions are asked for from the current UTC day', async () => {
  const asked = async (iso) => {
    const { loaded, calls } = detail(
      { water_temperature: { data: [{ t: '2026-12-18 11:54', v: '12.6' }] } },
      { now: Date.parse(iso) },
    );
    await loaded;
    return calls.find((call) => call.params.product === 'predictions').params
      .begin_date;
  };

  assert.equal(await asked('2026-12-31T23:59:30Z'), '20261231');
  assert.equal(await asked('2027-01-01T00:00:30Z'), '20270101');
  assert.equal(await asked('2026-03-05T20:00:00-10:00'), '20260306');
});

test('a prediction-only station still answers with its tides', async () => {
  const { loaded } = detail(
    {
      // The station has no sensors: every live product answers an error body.
      water_level: NO_DATA,
      water_temperature: NO_DATA,
      air_temperature: NO_DATA,
      wind: NO_DATA,
      air_pressure: NO_DATA,
      predictions: {
        predictions: [
          // Exactly now still counts as upcoming.
          { t: '2026-12-18 12:00', v: '1.560', type: 'H' },
          { t: 'not a time', v: '0.2', type: 'L' },
          // A height that did not arrive is shown as a gap, not as zero.
          { t: '2026-12-18 18:30', v: '', type: 'L' },
        ],
      },
    },
    { id: 'TWC0419' },
  );

  const { features, partial } = await loaded;
  // It lacks nothing: these are sensors it never had.
  assert.equal(partial, false);
  assert.deepEqual(features, [
    {
      id: 'coops:TWC0419',
      kind: 'waterlevel',
      // No metadata came back: the id names it and the map keeps its place.
      name: 'TWC0419',
      lat: 0,
      lon: 0,
      props: {
        station: 'TWC0419',
        tide1: 'High 1.56 m · 12-18 12:00Z',
        tide2: 'Low -- m · 12-18 18:30Z',
      },
    },
  ]);
});

test('a station detail tolerates any product failing, and says so', async () => {
  // Only the water temperature sensor answers; the rest are refused.
  const { loaded, calls } = detail({
    water_temperature: {
      metadata: METADATA,
      data: [
        { t: '2026-12-18 11:42', v: '12.4', f: '0,0,0' },
        { t: '2026-12-18 11:48', v: '12.5', f: '0,0,0' },
      ],
    },
  });

  const { features, partial } = await loaded;
  assert.equal(partial, true);
  assert.deepEqual(features, [
    {
      id: 'coops:9414290',
      kind: 'waterlevel',
      name: 'San Francisco',
      lat: 37.8063,
      lon: -122.4659,
      // The newest row of the answer is the reading; only the water level
      // dates the card.
      props: { station: '9414290', waterTemp: 12.5 },
    },
  ]);
  assert.equal(calls.length, 6);
});

test('a water level with an unreadable time is kept, undated', async () => {
  const { loaded } = detail({
    water_level: { metadata: METADATA, data: [{ t: 'n/a', v: '0.75' }] },
  });

  const [feature] = (await loaded).features;

  assert.equal('time' in feature, false);
  assert.deepEqual(feature.props, { station: '9414290', waterLevel: 0.75 });
});

test('a station with nothing to report is a failed load', async () => {
  // Refused altogether: what the source said, not a word about the station.
  await assert.rejects(detail({}).loaded, { message: 'HTTP 400' });
  await assert.rejects(
    detail({
      water_level: NO_DATA,
      water_temperature: { data: [] },
      air_temperature: NO_DATA,
      air_pressure: NO_DATA,
      wind: { data: 'none' },
      // Every predicted tide has already passed.
      predictions: {
        predictions: [{ t: '2026-12-18 05:02', v: '0.310', type: 'L' }],
      },
    }).loaded,
    { message: 'Station has no live readings' },
  );
});

test('a sensor that answers an empty value is not a reading', async () => {
  const { loaded } = detail({
    predictions: NO_DATA,
    water_temperature: NO_DATA,
    air_temperature: NO_DATA,
    wind: NO_DATA,
    air_pressure: NO_DATA,
    water_level: {
      metadata: METADATA,
      data: [{ t: '2026-12-18 11:54', v: '', s: '', f: '1,1,1,0', q: 'p' }],
    },
  });

  await assert.rejects(loaded, { message: 'Station has no live readings' });
});

// ── Dataset descriptors ───────────────────────────────────────────────────

test('observation datasets refresh on the cadence of their feed', () => {
  assert.equal(ndbcBuoys.id, 'ndbc-buoys');
  assert.equal(ndbcBuoys.refreshMs, 10 * 60_000);
  assert.equal(ndbcBuoys.staleMaxMs, 6 * 60 * 60_000);
  assert.equal(ndbcBuoys.query, undefined);

  assert.equal(coopsStations.id, 'coops-stations');
  assert.equal(coopsStations.refreshMs, 24 * 60 * 60_000);
  assert.equal(coopsStations.persist, true);
  assert.equal(coopsStations.query, undefined);

  // One entry per selected station, never written to disk.
  assert.equal(coopsStationDetail.id, 'coops-station');
  assert.equal(coopsStationDetail.refreshMs, 6 * 60_000);
  assert.equal(coopsStationDetail.staleMaxMs, 3 * 60 * 60_000);
  assert.equal(coopsStationDetail.maxEntries, 200);
  assert.equal(coopsStationDetail.persist, undefined);
  for (const dataset of [ndbcBuoys, coopsStations, coopsStationDetail])
    assert.match(dataset.attribution, /^NOAA /);
});
