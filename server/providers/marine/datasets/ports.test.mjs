import assert from 'node:assert/strict';
import test from 'node:test';
import zlib from 'node:zlib';
import { createMarineStore } from '../store.js';
import {
  chokepointTransits,
  portwatchChokepoints,
  portwatchDisruptions,
  portwatchPorts,
  worldPortIndex,
  worldPortIndexFeatures,
} from './ports.js';

const NOW = Date.parse('2026-12-18T12:00:00Z');
const PORTWATCH =
  'https://services9.arcgis.com/weJ1QsnbMYJlCHdG/arcgis/rest/services';

/** A deflated zip archive built in memory, laid out as NGA's downloads are. */
function zipArchive(entries) {
  const locals = [];
  const directory = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBytes = Buffer.from(name, 'utf8');
    const raw = Buffer.from(data, 'utf8');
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
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, packed);
    directory.push(central, nameBytes);
    offset += local.length + nameBytes.length + packed.length;
  }
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, central, end]));
}

// ── World Port Index ──────────────────────────────────────────────────────

// The columns the adapter reads, in the order Pub 150 publishes them. The
// real file has 109; cells that hold nothing are a single space, numbers that
// were never reported are 0.0 and unknown answers say "Unknown".
const WPI_COLUMNS = [
  'OID_',
  'World Port Index Number',
  'Region Name',
  'Main Port Name',
  'Alternate Port Name',
  'UN/LOCODE',
  'Country Code',
  'World Water Body',
  'Publication Link',
  'Tidal Range (m)',
  'Channel Depth (m)',
  'Anchorage Depth (m)',
  'Cargo Pier Depth (m)',
  'Oil Terminal Depth (m)',
  'Maximum Vessel Length (m)',
  'Maximum Vessel Draft (m)',
  'Harbor Size',
  'Harbor Type',
  'Harbor Use',
  'Shelter Afforded',
  'Pilotage - Compulsory',
  'Tugs - Assistance',
  'NAVAREA',
  'Facilities - Ro-Ro',
  'Facilities - Solid Bulk',
  'Facilities - Liquid Bulk',
  'Facilities - Container',
  'Facilities - Oil Terminal',
  'Facilities - LNG Terminal',
  'Supplies - Fuel Oil',
  'Repairs',
  'Dry Dock',
  'Railway',
  'Latitude',
  'Longitude',
];
const WPI_BLANK = {
  OID_: '0.0',
  'Alternate Port Name': ' ',
  'UN/LOCODE': ' ',
  'Publication Link': ' ',
  'Tidal Range (m)': '0.0',
  'Channel Depth (m)': '0.0',
  'Anchorage Depth (m)': '0.0',
  'Cargo Pier Depth (m)': '0.0',
  'Oil Terminal Depth (m)': '0.0',
  'Maximum Vessel Length (m)': '0.0',
  'Maximum Vessel Draft (m)': '0.0',
};
const csvCell = (value) =>
  /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;

function wpiCsv(rows) {
  const lines = [
    WPI_COLUMNS,
    ...rows.map((row) =>
      WPI_COLUMNS.map(
        (column) => row[column] ?? WPI_BLANK[column] ?? 'Unknown',
      ),
    ),
  ];
  return `\ufeff${lines.map((cells) => cells.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

const OAKLAND = {
  'World Port Index Number': '16610.0',
  'Region Name': 'United States W Coast -- 16000',
  'Main Port Name': 'Oakland',
  'UN/LOCODE': 'US OAK',
  'Country Code': 'United States',
  'World Water Body': 'San Francisco Bay; North Pacific Ocean',
  'Publication Link':
    'https://nauticalcharts.noaa.gov/publications/coast-pilot/files/cp7/CPB7_WEB.pdf',
  'Tidal Range (m)': '1.4',
  'Channel Depth (m)': '15.2',
  'Anchorage Depth (m)': '12.5',
  'Cargo Pier Depth (m)': '15.2',
  'Maximum Vessel Length (m)': '400.0',
  'Maximum Vessel Draft (m)': '15.2',
  'Harbor Size': 'Large',
  'Harbor Type': 'Coastal (Natural)',
  'Harbor Use': 'Cargo',
  'Shelter Afforded': 'Excellent',
  'Pilotage - Compulsory': 'Yes',
  'Tugs - Assistance': 'Yes',
  NAVAREA: 'XII',
  'Facilities - Ro-Ro': 'Yes',
  'Facilities - Solid Bulk': 'No',
  'Facilities - Container': 'Yes',
  'Facilities - Oil Terminal': 'No',
  'Facilities - LNG Terminal': 'No',
  'Supplies - Fuel Oil': 'Yes',
  Repairs: 'Major',
  'Dry Dock': 'Medium',
  Railway: 'Large',
  Latitude: '37.816666999999999',
  Longitude: '-122.316667000000002',
};

const port = (number, name, overrides = {}) => ({
  'World Port Index Number': number,
  'Main Port Name': name,
  'Country Code': 'Norway',
  'Harbor Size': 'Small',
  Latitude: '58.97',
  Longitude: '5.73',
  ...overrides,
});

test('a World Port Index row becomes a port with its depths and facilities', () => {
  assert.deepEqual(worldPortIndexFeatures(wpiCsv([OAKLAND])), [
    {
      id: 'wpi:16610',
      kind: 'large',
      name: 'Oakland',
      lat: 37.81667,
      lon: -122.31667,
      url: 'https://nauticalcharts.noaa.gov/publications/coast-pilot/files/cp7/CPB7_WEB.pdf',
      props: {
        country: 'United States',
        locode: 'US OAK',
        waterBody: 'San Francisco Bay; North Pacific Ocean',
        harborSize: 'Large',
        harborType: 'Coastal (Natural)',
        harborUse: 'Cargo',
        shelter: 'Excellent',
        channelDepth: 15.2,
        anchorageDepth: 12.5,
        cargoPierDepth: 15.2,
        tidalRange: 1.4,
        maxVesselLength: 400,
        maxVesselDraft: 15.2,
        facilities: 'container, ro-ro, dry dock, rail',
        pilotage: 'Yes',
        tugs: 'Yes',
        repairs: 'Major',
        fuel: 'Yes',
        navarea: 'XII',
        wpiNumber: '16610',
      },
    },
  ]);
});

test('a port that reports nothing carries only what is known', () => {
  const [feature] = worldPortIndexFeatures(
    wpiCsv([
      {
        'World Port Index Number': '49975.0',
        'Main Port Name': 'Sebarok Terminal',
        'Country Code': 'Singapore',
        'World Water Body': 'Singapore Strait',
        'Harbor Size': 'Very Small',
        'Publication Link': 'http://example.test/plain-http.pdf',
        Latitude: '1.2',
        Longitude: '103.8',
      },
    ]),
  );

  // "Unknown" words, zero depths and a non-https link are all left out.
  assert.deepEqual(feature, {
    id: 'wpi:49975',
    kind: 'verysmall',
    name: 'Sebarok Terminal',
    lat: 1.2,
    lon: 103.8,
    props: {
      country: 'Singapore',
      waterBody: 'Singapore Strait',
      harborSize: 'Very Small',
      wpiNumber: '49975',
    },
  });
});

test('harbor size decides the kind of port', () => {
  const sizes = [
    ['Large', 'large'],
    ['Medium', 'medium'],
    ['Small', 'small'],
    ['Very Small', 'verysmall'],
    [' very small ', 'verysmall'],
    ['LARGE', 'large'],
    ['Unknown', 'other'],
    [' ', 'other'],
    ['Enormous', 'other'],
  ];
  const features = worldPortIndexFeatures(
    wpiCsv(
      sizes.map(([size], index) =>
        port(`${100 + index}.0`, `Port ${index}`, { 'Harbor Size': size }),
      ),
    ),
  );

  assert.deepEqual(
    features.map((feature) => feature.kind),
    sizes.map(([, kind]) => kind),
  );
});

test('facilities list only what a port says it has', () => {
  const facilities = (row) =>
    worldPortIndexFeatures(wpiCsv([port('1.0', 'Port', row)]))[0].props
      .facilities;

  assert.equal(
    facilities({
      'Facilities - Container': 'Yes',
      'Facilities - Ro-Ro': 'Yes',
      'Facilities - Solid Bulk': 'Yes',
      'Facilities - Liquid Bulk': 'Yes',
      'Facilities - Oil Terminal': 'Yes',
      'Facilities - LNG Terminal': 'Yes',
      'Dry Dock': 'Large',
      Railway: 'Small',
    }),
    'container, ro-ro, solid bulk, liquid bulk, oil terminal, LNG terminal, dry dock, rail',
  );
  assert.equal(
    facilities({
      'Facilities - Container': 'No',
      'Facilities - Ro-Ro': 'Unknown',
      'Facilities - Solid Bulk': ' ',
      'Facilities - Liquid Bulk': 'NONE',
      'Facilities - LNG Terminal': 'Yes',
      'Dry Dock': 'Unknown',
      Railway: 'no',
    }),
    'LNG terminal',
  );
  assert.equal(facilities({}), undefined);
});

test('World Port Index rows without a number, a name or a position are skipped', () => {
  const features = worldPortIndexFeatures(
    wpiCsv([
      port('200.0', 'Stavanger'),
      port(' ', 'No Number'),
      port('201.0', ' '),
      port('202.0', 'No Latitude', { Latitude: '' }),
      port('203.0', 'Worded Position', {
        Latitude: 'north',
        Longitude: 'east',
      }),
      port('204.0', 'Off The Globe', { Latitude: '95.0' }),
      port('205', 'Bergen', { Latitude: '60.4', Longitude: '5.3' }),
      port('206.5', 'Odd Number', { Longitude: '365.73' }),
    ]),
  );

  assert.deepEqual(
    features.map((feature) => [feature.id, feature.name, feature.lon]),
    [
      ['wpi:200', 'Stavanger', 5.73],
      ['wpi:205', 'Bergen', 5.3],
      // A longitude past 180 is folded back onto the globe.
      ['wpi:206.5', 'Odd Number', 5.73],
    ],
  );
  assert.deepEqual(worldPortIndexFeatures(''), []);
  assert.deepEqual(worldPortIndexFeatures(WPI_COLUMNS.join(',')), []);
});

test('two ports the index gives one number are both kept', () => {
  const features = worldPortIndexFeatures(
    wpiCsv([
      port('46135.0', 'Escravos Oil Terminal', {
        Latitude: '5.5',
        Longitude: '5.0',
      }),
      port('46135.0', 'Lekki', { Latitude: '6.4232', Longitude: '4.00824' }),
    ]),
  );

  assert.deepEqual(
    features.map((feature) => [
      feature.id,
      feature.name,
      feature.props.wpiNumber,
    ]),
    [
      ['wpi:46135', 'Escravos Oil Terminal', '46135'],
      ['wpi:46135:2', 'Lekki', '46135'],
    ],
  );
});

const manyPorts = (count) =>
  Array.from({ length: count }, (_, index) =>
    port(`${1000 + index}.0`, `Port ${index + 1}`, {
      Latitude: String(-60 + index * 0.2),
      Longitude: String(-170 + index * 0.6),
    }),
  );

test('the World Port Index is read from the CSV inside its archive', async () => {
  const caller = new AbortController();
  const calls = [];
  const features = await worldPortIndex.load({
    signal: caller.signal,
    fetchUpstream: async (url, options) => {
      calls.push({ url, options });
      return zipArchive([
        { name: 'WPI/ReadMe.txt', data: 'World Port Index, Pub 150' },
        { name: 'WPI/UpdatedPub150.csv', data: wpiCsv(manyPorts(500)) },
      ]);
    },
  });

  assert.deepEqual(calls, [
    {
      url: 'https://msi.nga.mil/apology_objects/WPI.zip',
      options: { bytes: true, signal: caller.signal, timeoutMs: 60_000 },
    },
  ]);
  assert.equal(features.length, 500);
  assert.equal(features[0].id, 'wpi:1000');
  assert.equal(features[499].name, 'Port 500');
  assert.equal(new Set(features.map((feature) => feature.id)).size, 500);
});

test('a World Port Index archive that is wrong or cut short is refused', async () => {
  const load = (answer) =>
    worldPortIndex.load({
      fetchUpstream: async () =>
        answer instanceof Error ? Promise.reject(answer) : answer,
    });

  await assert.rejects(
    load(zipArchive([{ name: 'ReadMe.txt', data: 'nothing else' }])),
    { message: 'World Port Index file missing from archive' },
  );
  // A partial file must not replace a good cached answer.
  await assert.rejects(
    load(
      zipArchive([{ name: 'UpdatedPub150.csv', data: wpiCsv(manyPorts(499)) }]),
    ),
    { message: 'World Port Index answer too small' },
  );
  await assert.rejects(
    load(new TextEncoder().encode('<html>Site maintenance</html>')),
    { message: 'Not a zip archive' },
  );
  await assert.rejects(load(new Error('HTTP 503')), { message: 'HTTP 503' });
});

test('the World Port Index loads through the store from a real response body', async () => {
  const archive = zipArchive([
    { name: 'UpdatedPub150.csv', data: wpiCsv(manyPorts(500)) },
  ]);
  const requests = [];
  const store = createMarineStore({
    datasets: [worldPortIndex],
    persist: false,
    now: () => NOW,
    warn: () => {},
    fetchImpl: async (url) => {
      requests.push(url);
      return new Response(archive, {
        headers: { 'content-type': 'application/zip' },
      });
    },
  });

  const answer = await store.get(
    'nga-wpi',
    new URLSearchParams({ bbox: '-171,-61,-160,-50' }),
  );

  assert.deepEqual(requests, ['https://msi.nga.mil/apology_objects/WPI.zip']);
  assert.equal(answer.ok, true);
  assert.equal(answer.attribution, 'NGA World Port Index (Pub 150)');
  assert.equal(store.describe()[0].count, 500);
  // The cached world answer is narrowed to the view that asked.
  assert.ok(answer.features.length > 0 && answer.features.length < 500);
  for (const feature of answer.features) {
    assert.ok(feature.lon >= -171 && feature.lon <= -160);
    assert.ok(feature.lat >= -61 && feature.lat <= -50);
  }
});

// ── PortWatch ports ───────────────────────────────────────────────────────

const pointRow = (properties, coordinates) => ({
  type: 'Feature',
  id: properties.ObjectId,
  geometry:
    coordinates === null
      ? null
      : {
          type: 'Point',
          coordinates: coordinates ?? [properties.lon, properties.lat],
        },
  properties,
});
const collection = (features, more = false) => ({
  type: 'FeatureCollection',
  ...(more ? { properties: { exceededTransferLimit: true } } : {}),
  features,
});

const SINGAPORE = {
  portid: 'port1201',
  portname: 'Singapore',
  country: 'Singapore',
  ISO3: 'SGP',
  continent: 'Asia & Pacific',
  fullname: 'Singapore, Singapore',
  lat: 1.271989257,
  lon: 103.7074816,
  vessel_count_total: 44369,
  vessel_count_container: 13921,
  vessel_count_dry_bulk: 810,
  vessel_count_general_cargo: 2039,
  vessel_count_RoRo: 1322,
  vessel_count_tanker: 26277,
  industry_top1: 'Mineral Products',
  industry_top2: 'Vegetable Products',
  industry_top3: 'Chemical & Allied Industries',
  share_country_maritime_import: 95.12,
  share_country_maritime_export: 95.45,
  LOCODE: 'SG SIN',
  pageid: '9c50d7b7ca3e4b7690ab89d16029d418',
  ObjectId: 1249,
};

const smallPort = (portid, total, overrides = {}) => ({
  portid,
  portname: `Port ${portid}`,
  country: 'Netherlands',
  lat: 51.95,
  lon: 4.14,
  vessel_count_total: total,
  pageid: null,
  ...overrides,
});

test('a PortWatch port carries its yearly traffic and a link to its page', async () => {
  const calls = [];
  const features = await portwatchPorts.load({
    signal: null,
    fetchUpstream: async (url, options) => {
      calls.push({ url: new URL(url), options });
      return collection([pointRow(SINGAPORE)]);
    },
  });

  assert.deepEqual(features, [
    {
      id: 'portwatch:port1201',
      kind: 'major',
      name: 'Singapore',
      lat: 1.27199,
      lon: 103.70748,
      url: 'https://portwatch.imf.org/pages/9c50d7b7ca3e4b7690ab89d16029d418',
      props: {
        country: 'Singapore',
        locode: 'SG SIN',
        vessels: 44369,
        container: 13921,
        dryBulk: 810,
        generalCargo: 2039,
        roro: 1322,
        tanker: 26277,
        topIndustry: 'Mineral Products',
        secondIndustry: 'Vegetable Products',
        importShare: 95.12,
        exportShare: 95.45,
        portId: 'port1201',
      },
    },
  ]);
  assert.equal(calls.length, 1);
  assert.equal(
    `${calls[0].url.origin}${calls[0].url.pathname}`,
    `${PORTWATCH}/PortWatch_ports_database/FeatureServer/0/query`,
  );
  assert.deepEqual(Object.fromEntries(calls[0].url.searchParams), {
    where: '1=1',
    outFields: '*',
    outSR: '4326',
    f: 'geojson',
    resultOffset: '0',
    resultRecordCount: '1000',
    geometryPrecision: '5',
    orderByFields: 'ObjectId',
  });
});

test('yearly vessel calls decide how busy a port is drawn', async () => {
  const totals = [
    [44369, 'major'],
    [10_000, 'major'],
    [9999, 'busy'],
    [2500, 'busy'],
    [2499, 'regular'],
    [500, 'regular'],
    [499, 'minor'],
    [0, 'minor'],
    ['12000', 'major'],
    [null, 'other'],
    [undefined, 'other'],
    ['many', 'other'],
  ];
  const features = await portwatchPorts.load({
    fetchUpstream: async () =>
      collection(
        totals.map(([total], index) =>
          pointRow(smallPort(`port${index}`, total)),
        ),
      ),
  });

  assert.deepEqual(
    features.map((feature) => feature.kind),
    totals.map(([, kind]) => kind),
  );
  assert.equal(features[0].props.vessels, 44369);
  assert.equal('vessels' in features[9].props, false);
});

test('a PortWatch port falls back to its point and is skipped without a position', async () => {
  const features = await portwatchPorts.load({
    fetchUpstream: async () =>
      collection([
        pointRow(
          smallPort('port1', 900, { lat: null, lon: null }),
          [4.47917, 51.91667],
        ),
        pointRow(smallPort('port2', 900, { lat: null, lon: null }), null),
        pointRow(smallPort('port3', 900, { lat: 'n/a', lon: 4.1 }), null),
        pointRow(smallPort('port4', 900, { lat: 97, lon: 4.1 })),
        pointRow(smallPort('port5', 900, { pageid: 'page 5/α' })),
      ]),
  });

  assert.deepEqual(
    features.map((feature) => [feature.id, feature.lat, feature.lon]),
    [
      ['portwatch:port1', 51.91667, 4.47917],
      ['portwatch:port5', 51.95, 4.14],
    ],
  );
  assert.equal('url' in features[0], false);
  assert.equal(
    features[1].url,
    'https://portwatch.imf.org/pages/page%205%2F%CE%B1',
  );
});

test('PortWatch ports are read page by page, five pages at most', async () => {
  const offsets = [];
  const features = await portwatchPorts.load({
    fetchUpstream: async (url) => {
      const offset = Number(new URL(url).searchParams.get('resultOffset'));
      offsets.push(offset);
      // A service that never stops claiming more rows.
      return collection(
        Array.from({ length: 1000 }, (_, index) =>
          pointRow(smallPort(`port${offset + index}`, 700)),
        ),
        true,
      );
    },
  });

  assert.deepEqual(offsets, [0, 1000, 2000, 3000, 4000]);
  assert.equal(features.length, 5000);

  await assert.rejects(
    portwatchPorts.load({
      fetchUpstream: async () => {
        throw new Error('HTTP 500');
      },
    }),
    { message: 'HTTP 500' },
  );
});

// ── PortWatch chokepoints ─────────────────────────────────────────────────

const MALACCA = {
  portid: 'chokepoint5',
  portname: 'Malacca Strait',
  country: null,
  fullname: 'Malacca Strait',
  lat: 1.516954817,
  lon: 102.6651061,
  vessel_count_total: 71451,
  industry_top1: 'Mineral Products',
  LOCODE: null,
  pageid: '5f51a0d85ac44a6bad02561e25899c4a',
  ObjectId: 5,
};
const DOVER = {
  portid: 'chokepoint9',
  portname: 'Dover Strait',
  lat: 51.0,
  lon: 1.5,
  vessel_count_total: 60123,
  industry_top1: 'Chemical & Allied Industries',
  pageid: null,
  ObjectId: 9,
};
const ORESUND = {
  portid: 'chokepoint12',
  portname: 'Oresund Strait',
  lat: 55.72,
  lon: 12.75,
  vessel_count_total: 30111,
  industry_top1: null,
  pageid: null,
  ObjectId: 12,
};

const day = (portid, date, total, extra = {}) => ({
  attributes: {
    date,
    portid,
    n_total: total,
    n_tanker: 80,
    n_container: 60,
    n_dry_bulk: 50,
    n_cargo: 140,
    capacity: 9_876_543,
    ...extra,
  },
});
// Oldest first, to show the adapter does not rely on the order it asked for.
const DAILY = {
  features: [
    day('chokepoint5', '2026-12-08', 1000),
    day('chokepoint5', '2026-12-09', 210),
    day('chokepoint5', '2026-12-10', 190),
    day('chokepoint5', '2026-12-11', 200),
    day('chokepoint5', '2026-12-12', 205),
    day('chokepoint5', '2026-12-13', 195),
    day('chokepoint5', '2026-12-14', 200),
    day('chokepoint5', '2026-12-15', 210),
    day('chokepoint5', '2026-12-16', 220),
    day('chokepoint9', '2026-12-16', 412, { n_tanker: 101 }),
  ],
};

test('chokepointTransits takes the latest day and the week before it', () => {
  const summary = chokepointTransits(
    DAILY.features.map((feature) => feature.attributes),
  );

  assert.deepEqual([...summary.keys()], ['chokepoint5', 'chokepoint9']);
  const malacca = summary.get('chokepoint5');
  assert.deepEqual(
    { ...malacca, average: Math.round(malacca.average * 1000) / 1000 },
    {
      date: '2026-12-16',
      total: 220,
      tanker: 80,
      container: 60,
      dryBulk: 50,
      cargo: 140,
      capacity: 9_876_543,
      // Seven days before the latest; the eighth (1000) is not counted.
      average: 201.429,
    },
  );
  // One day of data has nothing to compare against.
  assert.equal(summary.get('chokepoint9').average, null);
  assert.equal(summary.get('chokepoint9').total, 412);
  assert.equal(chokepointTransits([]).size, 0);
});

test('a chokepoint carries its latest transits and how they compare', async () => {
  const requests = [];
  const { features, partial } = await portwatchChokepoints.load({
    now: () => NOW,
    signal: null,
    fetchUpstream: async (url) => {
      const parsed = new URL(url);
      requests.push(parsed);
      return parsed.pathname.includes('/Daily_Chokepoints_Data/')
        ? DAILY
        : collection([pointRow(MALACCA), pointRow(DOVER), pointRow(ORESUND)]);
    },
  });

  assert.deepEqual(features, [
    {
      id: 'chokepoint:chokepoint5',
      kind: 'chokepoint',
      name: 'Malacca Strait',
      lat: 1.51695,
      lon: 102.66511,
      time: Date.UTC(2026, 11, 16),
      url: 'https://portwatch.imf.org/pages/5f51a0d85ac44a6bad02561e25899c4a',
      props: {
        transits: 220,
        weekAverage: 201.4,
        change: 9,
        tanker: 80,
        container: 60,
        dryBulk: 50,
        capacity: 9_876_543,
        day: '2026-12-16',
        yearVessels: 71451,
        topIndustry: 'Mineral Products',
      },
    },
    {
      id: 'chokepoint:chokepoint9',
      kind: 'chokepoint',
      name: 'Dover Strait',
      lat: 51,
      lon: 1.5,
      time: Date.UTC(2026, 11, 16),
      props: {
        transits: 412,
        tanker: 101,
        container: 60,
        dryBulk: 50,
        capacity: 9_876_543,
        day: '2026-12-16',
        yearVessels: 60123,
        topIndustry: 'Chemical & Allied Industries',
      },
    },
    // No daily rows at all: the chokepoint is still on the map.
    {
      id: 'chokepoint:chokepoint12',
      kind: 'chokepoint',
      name: 'Oresund Strait',
      lat: 55.72,
      lon: 12.75,
      props: { yearVessels: 30111 },
    },
  ]);

  assert.equal(partial, false);
  const points = requests.find((url) =>
    url.pathname.includes('/PortWatch_chokepoints_database/'),
  );
  assert.equal(
    `${points.origin}${points.pathname}`,
    `${PORTWATCH}/PortWatch_chokepoints_database/FeatureServer/0/query`,
  );
  assert.equal(points.searchParams.get('resultRecordCount'), '200');
  assert.equal(points.searchParams.get('f'), 'geojson');

  const daily = requests.find((url) =>
    url.pathname.includes('/Daily_Chokepoints_Data/'),
  );
  assert.equal(
    `${daily.origin}${daily.pathname}`,
    `${PORTWATCH}/Daily_Chokepoints_Data/FeatureServer/0/query`,
  );
  assert.deepEqual(Object.fromEntries(daily.searchParams), {
    // Three weeks back from the injected clock.
    where: "date >= DATE '2026-11-27'",
    outFields:
      'date,portid,n_total,n_tanker,n_container,n_dry_bulk,n_cargo,capacity',
    orderByFields: 'date DESC',
    resultRecordCount: '1000',
    f: 'json',
  });
  assert.equal(requests.length, 2);
});

test('chokepoints still answer when the daily table does not', async () => {
  for (const daily of [
    () => Promise.reject(new Error('HTTP 504')),
    async () => ({ error: { code: 400, message: 'Invalid query' } }),
    async () => null,
  ]) {
    const { features, partial } = await portwatchChokepoints.load({
      now: () => NOW,
      fetchUpstream: (url) =>
        url.includes('/Daily_Chokepoints_Data/')
          ? daily()
          : Promise.resolve(collection([pointRow(MALACCA)])),
    });

    assert.equal(partial, true);
    assert.equal(features.length, 1);
    assert.equal('time' in features[0], false);
    assert.deepEqual(features[0].props, {
      yearVessels: 71451,
      topIndustry: 'Mineral Products',
    });
  }

  // Without the chokepoints themselves there is nothing to show.
  await assert.rejects(
    portwatchChokepoints.load({
      now: () => NOW,
      fetchUpstream: (url) =>
        url.includes('/Daily_Chokepoints_Data/')
          ? Promise.resolve(DAILY)
          : Promise.reject(new Error('HTTP 503')),
    }),
    { message: 'HTTP 503' },
  );
});

// ── PortWatch disruptions ─────────────────────────────────────────────────

const QUAKE = {
  eventid: 1558059,
  eventtype: 'EQ',
  eventname: 'Earthquake in Indonesia',
  htmldescription:
    'Red M 7.7 Earthquake in Indonesia at: 14 Aug 2026 21:58:21.',
  alertlevel: 'RED',
  country: 'Indonesia',
  fromdate: 1_786_744_701_000,
  todate: 1_786_744_701_000,
  severitytext: 'Magnitude 7.7M, Depth:10km',
  lat: -8.3101,
  long: 121.3517,
  affectedports: 'port325',
  n_affectedports: 1,
  ObjectId: 136,
};
const QUAKE_AREA = {
  type: 'Polygon',
  coordinates: [
    [
      [121.0, -9.2],
      // Closer to the last vertex than the adapter's tolerance: dropped.
      [121.005, -9.205],
      [121.7, -9.2],
      [121.7, -7.4],
      [121.0, -7.4],
      [121.0, -9.2],
    ],
  ],
};
const event = (properties, geometry = null) => ({
  type: 'Feature',
  id: properties.ObjectId,
  geometry,
  properties: { lat: 10, long: 110, ...properties },
});

test('a port disruption carries its alert, its area and when it ran', async () => {
  const calls = [];
  const features = await portwatchDisruptions.load({
    now: () => NOW,
    signal: null,
    fetchUpstream: async (url) => {
      calls.push(new URL(url));
      return collection([
        { type: 'Feature', id: 136, geometry: QUAKE_AREA, properties: QUAKE },
      ]);
    },
  });

  assert.deepEqual(features, [
    {
      id: 'disruption:1558059',
      kind: 'red',
      name: 'Earthquake in Indonesia',
      lat: -8.3101,
      lon: 121.3517,
      geometry: {
        type: 'areas',
        rings: [
          [
            [121, -9.2],
            [121.7, -9.2],
            [121.7, -7.4],
            [121, -7.4],
            [121, -9.2],
          ],
        ],
      },
      time: 1_786_744_701_000,
      props: {
        type: 'Earthquake',
        alert: 'RED',
        severity: 'Magnitude 7.7M, Depth:10km',
        country: 'Indonesia',
        portsAffected: 1,
        from: 1_786_744_701_000,
        to: 1_786_744_701_000,
      },
    },
  ]);
  assert.equal(calls.length, 1);
  assert.equal(
    `${calls[0].origin}${calls[0].pathname}`,
    `${PORTWATCH}/portwatch_disruptions_database/FeatureServer/0/query`,
  );
  assert.deepEqual(Object.fromEntries(calls[0].searchParams), {
    // A year back from the injected clock.
    where: "todate >= DATE '2025-12-18'",
    outFields: '*',
    outSR: '4326',
    f: 'geojson',
    resultOffset: '0',
    resultRecordCount: '80',
    geometryPrecision: '3',
    orderByFields: 'fromdate DESC',
  });
});

test('alert level and event code are read into kinds and plain words', async () => {
  const cases = [
    [{ alertlevel: 'RED', eventtype: 'EQ' }, 'red', 'Earthquake'],
    [{ alertlevel: 'Orange', eventtype: 'TC' }, 'orange', 'Tropical cyclone'],
    [{ alertlevel: 'green', eventtype: 'FL' }, 'green', 'Flood'],
    [{ alertlevel: 'RED', eventtype: 'VO' }, 'red', 'Volcano'],
    [{ alertlevel: 'RED', eventtype: 'DR' }, 'red', 'Drought'],
    [{ alertlevel: 'RED', eventtype: 'WF' }, 'red', 'Wildfire'],
    [{ alertlevel: 'RED', eventtype: 'TS' }, 'red', 'Tsunami'],
    // A code the table does not know is shown as sent.
    [{ alertlevel: 'PURPLE', eventtype: 'ZZ' }, 'other', 'ZZ'],
    [{ alertlevel: null, eventtype: null }, 'other', undefined],
    [{}, 'other', undefined],
  ];
  const features = await portwatchDisruptions.load({
    now: () => NOW,
    fetchUpstream: async () =>
      collection(
        cases.map(([properties], index) =>
          event({ eventid: index + 1, ObjectId: index + 1, ...properties }),
        ),
      ),
  });

  assert.deepEqual(
    features.map((feature) => [feature.kind, feature.props.type]),
    cases.map(([, kind, type]) => [kind, type]),
  );
});

test('a disruption without a point sits on its area, and without either is skipped', async () => {
  const features = await portwatchDisruptions.load({
    now: () => NOW,
    fetchUpstream: async () =>
      collection([
        event({ eventid: 1, lat: null, long: null }, QUAKE_AREA),
        event({ eventid: 2, lat: null, long: null }, null),
        event({ eventid: 3, lat: 'unknown', long: 'unknown' }, null),
        event({ eventid: 4, fromdate: null, todate: 'soon' }, null),
      ]),
  });

  assert.deepEqual(
    features.map((feature) => feature.id),
    ['disruption:1', 'disruption:4'],
  );
  const [onArea, undated] = features;
  assert.ok(onArea.lon > 121 && onArea.lon < 121.7);
  assert.ok(onArea.lat > -9.2 && onArea.lat < -7.4);
  assert.equal(onArea.geometry.type, 'areas');
  assert.equal('time' in undated, false);
  assert.deepEqual(undated.props, {});

  await assert.rejects(
    portwatchDisruptions.load({
      now: () => NOW,
      fetchUpstream: async () => {
        throw new Error('HTTP 503');
      },
    }),
    { message: 'HTTP 503' },
  );
});

test('PortWatch rows without an id are skipped', async () => {
  const nameless = { portname: 'No id', lat: 1, lon: 103, pageid: null };
  const ports = await portwatchPorts.load({
    fetchUpstream: async () => collection([pointRow(nameless)]),
  });
  const { features: chokepoints } = await portwatchChokepoints.load({
    now: () => NOW,
    fetchUpstream: async (url) =>
      url.includes('/Daily_Chokepoints_Data/')
        ? { features: [] }
        : collection([pointRow(nameless)]),
  });
  const disruptions = await portwatchDisruptions.load({
    now: () => NOW,
    fetchUpstream: async () => collection([event({ eventname: 'No id' })]),
  });

  assert.deepEqual(
    [...ports, ...chokepoints, ...disruptions].map((feature) => feature.id),
    [],
  );
});
