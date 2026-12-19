import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AISSTREAM_CACHE_MAX,
  AISSTREAM_STALE_MS,
  aisStreamPosition,
  aisStreamRows,
  ingestAisStreamEnvelope,
  ingestVesselReport,
  isUsablePosition,
  readAisTrack,
} from './ais-store.js';

const START = Date.parse('2026-10-01T12:00:00Z');

/** Pin the clock, so a fix's age is the test's own choice. */
function clock(t, at = START) {
  const state = { now: at };
  t.mock.method(Date, 'now', () => state.now);
  return state;
}

const envelope = (type, mmsi, body = {}, metadata = {}) => ({
  MessageType: type,
  Message: { [type]: { UserID: Number(mmsi), ...body } },
  MetaData: {
    MMSI: Number(mmsi),
    latitude: 51.95,
    longitude: 4.05,
    time_utc: new Date(Date.now()).toISOString(),
    ...metadata,
  },
});

const rowFor = (mmsi) =>
  aisStreamRows(Infinity).find((row) => row.mmsi === String(mmsi));

const NEW_FIELDS = [
  'callsign',
  'nav_status',
  'length',
  'beam',
  'draught',
  'eta',
  'ais_class',
  'source',
];
const pick = (row, keys = NEW_FIELDS) =>
  Object.fromEntries(keys.map((key) => [key, row[key]]));

test('a Class A vessel carries its call sign, size, draught, ETA and status', (t) => {
  clock(t);
  const mmsi = '244700001';
  ingestAisStreamEnvelope(
    envelope('PositionReport', mmsi, {
      Sog: 11.2,
      Cog: 92.4,
      TrueHeading: 93,
      NavigationalStatus: 0,
    }),
  );
  assert.deepEqual(pick(rowFor(mmsi)), {
    callsign: '',
    nav_status: 0,
    length: null,
    beam: null,
    draught: null,
    eta: '',
    ais_class: 'A',
    source: 'AISStream',
  });

  ingestAisStreamEnvelope(
    envelope('ShipStaticData', mmsi, {
      Name: 'NORTHERN STAR       ',
      CallSign: 'PBQR@@@',
      Type: 70,
      ImoNumber: 9876543,
      Destination: 'ROTTERDAM@@@@@@@@@@@',
      Dimension: { A: 150, B: 30, C: 12, D: 14 },
      MaximumStaticDraught: 7.8,
      Eta: { Month: 3, Day: 5, Hour: 6, Minute: 30 },
    }),
  );
  const row = rowFor(mmsi);
  assert.deepEqual(pick(row), {
    callsign: 'PBQR',
    nav_status: 0,
    length: 180,
    beam: 26,
    draught: 7.8,
    eta: '03-05 06:30',
    ais_class: 'A',
    source: 'AISStream',
  });
  assert.equal(row.name, 'NORTHERN STAR');
  assert.equal(row.destination, 'ROTTERDAM');
  assert.equal(row.speed, 11.2);

  // The next position report has none of the static fields; they come back
  // from the cache, and the status follows the new report.
  ingestAisStreamEnvelope(
    envelope('PositionReport', mmsi, { Sog: 0, NavigationalStatus: 5 }),
  );
  assert.deepEqual(pick(rowFor(mmsi)), {
    callsign: 'PBQR',
    nav_status: 5,
    length: 180,
    beam: 26,
    draught: 7.8,
    eta: '03-05 06:30',
    ais_class: 'A',
    source: 'AISStream',
  });
});

test('static data heard before the first position reaches the first row', (t) => {
  clock(t);
  const mmsi = '244700002';
  assert.equal(
    ingestAisStreamEnvelope(
      envelope(
        'ShipStaticData',
        mmsi,
        {
          Name: 'EARLY BIRD',
          CallSign: 'PCAB',
          Dimension: { A: 0, B: 90, C: 0, D: 15 },
          MaximumStaticDraught: 4.25,
          Eta: { Month: 12, Day: 31, Hour: 23, Minute: 59 },
        },
        { latitude: undefined, longitude: undefined },
      ),
    ),
    true,
  );
  assert.equal(rowFor(mmsi), undefined);
  ingestAisStreamEnvelope(
    envelope('PositionReport', mmsi, { NavigationalStatus: 1 }),
  );
  assert.deepEqual(pick(rowFor(mmsi)), {
    callsign: 'PCAB',
    nav_status: 1,
    // Only the stern and starboard distances are set when the reference
    // point is unknown; the sums are still the size.
    length: 90,
    beam: 15,
    draught: 4.3,
    eta: '12-31 23:59',
    ais_class: 'A',
    source: 'AISStream',
  });
});

test("AIS's not-available codes read as unknown", (t) => {
  clock(t);
  const mmsi = '244700003';
  ingestAisStreamEnvelope(
    envelope('PositionReport', mmsi, { NavigationalStatus: 15 }),
  );
  ingestAisStreamEnvelope(
    envelope('ShipStaticData', mmsi, {
      Name: '@@@@@@@@@@@@@@@@@@@@',
      CallSign: '@@@@@@@',
      Type: 0,
      ImoNumber: 0,
      Destination: '                    ',
      Dimension: { A: 0, B: 0, C: 0, D: 0 },
      MaximumStaticDraught: 0,
      Eta: { Month: 0, Day: 0, Hour: 24, Minute: 60 },
    }),
  );
  const row = rowFor(mmsi);
  assert.deepEqual(pick(row), {
    callsign: '',
    nav_status: null,
    length: null,
    beam: null,
    draught: null,
    eta: '',
    ais_class: 'A',
    source: 'AISStream',
  });
  assert.equal(row.name, `MMSI ${mmsi}`);
  assert.equal(row.destination, '');
  assert.equal(row.type, '');

  for (const [eta, expected] of [
    [{ Month: 0, Day: 14, Hour: 9, Minute: 0 }, ''],
    [{ Month: 6, Day: 0, Hour: 9, Minute: 0 }, ''],
    [{ Month: 6, Day: 14, Hour: 24, Minute: 0 }, ''],
    [{ Month: 6, Day: 14, Hour: 9, Minute: 60 }, ''],
    [{ Month: 13, Day: 14, Hour: 9, Minute: 0 }, ''],
    [{ Month: 6, Day: 14, Hour: 0, Minute: 0 }, '06-14 00:00'],
  ]) {
    ingestAisStreamEnvelope(envelope('ShipStaticData', mmsi, { Eta: eta }));
    assert.equal(rowFor(mmsi).eta, expected, JSON.stringify(eta));
  }
});

test('a partial static report keeps the values already known', (t) => {
  clock(t);
  const mmsi = '244700004';
  ingestAisStreamEnvelope(envelope('PositionReport', mmsi));
  ingestAisStreamEnvelope(
    envelope('ShipStaticData', mmsi, {
      CallSign: 'PDXY',
      Dimension: { A: 100, B: 20, C: 9, D: 9 },
      MaximumStaticDraught: 6.1,
      Eta: { Month: 7, Day: 4, Hour: 18, Minute: 5 },
    }),
  );
  const before = rowFor(mmsi);
  ingestAisStreamEnvelope(
    envelope('ShipStaticData', mmsi, {
      CallSign: '',
      Dimension: { A: 0, B: 0, C: 0, D: 0 },
      MaximumStaticDraught: 0,
      Eta: { Month: 0, Day: 0, Hour: 24, Minute: 60 },
    }),
  );
  ingestAisStreamEnvelope(envelope('ShipStaticData', mmsi, {}));
  assert.deepEqual(rowFor(mmsi), before);
  ingestAisStreamEnvelope(
    envelope('ShipStaticData', mmsi, { MaximumStaticDraught: 9.4 }),
  );
  assert.deepEqual(rowFor(mmsi), { ...before, draught: 9.4 });
});

// AISStream carries both Class B parts; the unused part has Valid: false.
const classBPart = (part, fields = {}) => ({
  PartNumber: part === 'B',
  ReportA: { Valid: part === 'A', Name: part === 'A' ? fields.Name : '' },
  ReportB: {
    Valid: part === 'B',
    ShipType: 0,
    CallSign: '',
    Dimension: { A: 0, B: 0, C: 0, D: 0 },
    ...(part === 'B' ? fields : {}),
  },
});

test('a Class B vessel takes its call sign and size from its static data report', (t) => {
  clock(t);
  const mmsi = '244700005';
  ingestAisStreamEnvelope(
    envelope('StandardClassBPositionReport', mmsi, { Sog: 5.5, Cog: 12 }),
  );
  assert.equal(rowFor(mmsi).ais_class, 'B');
  ingestAisStreamEnvelope(
    envelope('StaticDataReport', mmsi, classBPart('A', { Name: 'SEA BREEZE' })),
  );
  ingestAisStreamEnvelope(
    envelope(
      'StaticDataReport',
      mmsi,
      classBPart('B', {
        ShipType: 36,
        CallSign: 'MABC5  ',
        Dimension: { A: 7, B: 5, C: 2, D: 2 },
      }),
    ),
  );
  const row = rowFor(mmsi);
  assert.equal(row.name, 'SEA BREEZE');
  assert.equal(row.type, '36');
  assert.deepEqual(pick(row), {
    callsign: 'MABC5',
    // Class B position reports carry no navigational status.
    nav_status: null,
    length: 12,
    beam: 4,
    draught: null,
    eta: '',
    ais_class: 'B',
    source: 'AISStream',
  });

  // A part flagged invalid is ignored, whatever it holds.
  ingestAisStreamEnvelope(
    envelope('StaticDataReport', mmsi, {
      ReportA: { Valid: false, Name: 'WRONG NAME' },
      ReportB: {
        Valid: false,
        ShipType: 70,
        CallSign: 'WRONG',
        Dimension: { A: 90, B: 90, C: 9, D: 9 },
      },
    }),
  );
  assert.deepEqual(rowFor(mmsi), row);

  ingestAisStreamEnvelope(
    envelope('StandardClassBPositionReport', mmsi, { Sog: 6 }),
  );
  assert.deepEqual(pick(rowFor(mmsi)), pick(row));
});

test("an extended Class B position report's size outlasts it", (t) => {
  clock(t);
  const mmsi = '244700006';
  ingestAisStreamEnvelope(
    envelope('ExtendedClassBPositionReport', mmsi, {
      Name: 'LITTLE WING@@@@@@@@@',
      Type: 37,
      Dimension: { A: 6, B: 4, C: 1, D: 2 },
      Sog: 4,
    }),
  );
  const first = rowFor(mmsi);
  assert.deepEqual(
    [first.name, first.type, first.length, first.beam, first.ais_class],
    ['LITTLE WING', '37', 10, 3, 'B'],
  );
  ingestAisStreamEnvelope(
    envelope('StandardClassBPositionReport', mmsi, { Sog: 4.5 }),
  );
  const next = rowFor(mmsi);
  assert.deepEqual(
    [next.name, next.type, next.length, next.beam, next.ais_class],
    ['LITTLE WING', '37', 10, 3, 'B'],
  );
  assert.equal(next.speed, 4.5);
});

test('the position report decides the AIS class; a static report only hints', (t) => {
  clock(t);
  const tracked = '244700007';
  ingestAisStreamEnvelope(envelope('PositionReport', tracked));
  ingestAisStreamEnvelope(
    envelope('StaticDataReport', tracked, classBPart('A', { Name: 'ANY' })),
  );
  assert.equal(rowFor(tracked).ais_class, 'A');

  // A vessel first heard through static data has only the hint, until a
  // position report says otherwise.
  const hinted = '244700008';
  ingestAisStreamEnvelope(
    envelope('StaticDataReport', hinted, classBPart('A', { Name: 'HINTED' })),
  );
  assert.equal(rowFor(hinted).ais_class, 'B');
  assert.equal(rowFor(hinted).name, 'HINTED');
  ingestAisStreamEnvelope(envelope('PositionReport', hinted));
  assert.equal(rowFor(hinted).ais_class, 'A');
});

test('rows never expose the store bookkeeping', (t) => {
  clock(t);
  ingestAisStreamEnvelope(envelope('PositionReport', '244700009'));
  ingestVesselReport({
    mmsi: '244700010',
    source: 'NMEA',
    position: { lat: 1, lon: 2 },
  });
  for (const mmsi of ['244700009', '244700010']) {
    assert.deepEqual(Object.keys(rowFor(mmsi)).sort(), [
      'ais_class',
      'beam',
      'callsign',
      'course',
      'destination',
      'draught',
      'eta',
      'heading',
      'imo',
      'last_position_UTC',
      'last_position_epoch',
      'lat',
      'length',
      'lon',
      'mmsi',
      'name',
      'nav_status',
      'source',
      'speed',
      'type',
    ]);
  }
});

test('a decoded report from another feed becomes a live row', (t) => {
  const time = clock(t);
  assert.equal(
    ingestVesselReport({
      mmsi: 230700001,
      source: 'Digitraffic',
      position: {
        lat: 60.15,
        lon: 24.95,
        speed: 14.2,
        course: 181.5,
        heading: 180,
        navStatus: 0,
        timeMs: time.now - 20_000,
        aisClass: 'A',
      },
      static: {
        name: 'FINLANDIA  ',
        callsign: 'OJAB@@@',
        imo: 'IMO 9214379',
        type: 60,
        destination: 'TALLINN',
        length: 175.2,
        beam: 29,
        draught: 6.34,
        eta: '10-01 14:30',
      },
    }),
    true,
  );
  assert.deepEqual(rowFor('230700001'), {
    lat: 60.15,
    lon: 24.95,
    name: 'FINLANDIA',
    mmsi: '230700001',
    imo: '9214379',
    type: '60',
    destination: 'TALLINN',
    speed: 14.2,
    course: 181.5,
    heading: 180,
    last_position_UTC: new Date(time.now - 20_000).toISOString(),
    last_position_epoch: Math.floor((time.now - 20_000) / 1000),
    callsign: 'OJAB',
    nav_status: 0,
    length: 175.2,
    beam: 29,
    draught: 6.3,
    eta: '10-01 14:30',
    ais_class: 'A',
    source: 'Digitraffic',
  });
});

test('a report needs a usable MMSI', (t) => {
  clock(t);
  const position = { lat: 10, lon: 10 };
  for (const mmsi of [
    undefined,
    null,
    '',
    0,
    '0',
    '000000000',
    -5,
    12.5,
    '12a45',
    '1234567890',
    1234567890,
    Number.NaN,
    {},
  ]) {
    assert.equal(
      ingestVesselReport({ mmsi, source: 'NMEA', position }),
      false,
      String(mmsi),
    );
  }
  assert.equal(ingestVesselReport(), false);
  // Leading zeros are how some feeds write a coast station; the key has none,
  // as in AISStream's numeric MMSI.
  assert.equal(
    ingestVesselReport({ mmsi: '002300001', source: 'NMEA', position }),
    true,
  );
  assert.equal(rowFor('2300001').mmsi, '2300001');
});

test('out-of-range values in a report are unknown, and a bad fix is no fix', (t) => {
  clock(t);
  const mmsi = '230700002';
  for (const position of [
    undefined,
    null,
    {},
    { lat: 91, lon: 10 },
    { lat: 10, lon: 181 },
    { lat: Number.NaN, lon: 10 },
    { lat: null, lon: null },
    { lat: '', lon: '' },
    { lat: 0, lon: 0 },
    { lat: '0', lon: '0.0' },
  ]) {
    assert.equal(
      ingestVesselReport({ mmsi, source: 'NMEA', position }),
      false,
      JSON.stringify(position),
    );
  }
  assert.equal(rowFor(mmsi), undefined);

  assert.equal(
    ingestVesselReport({
      mmsi,
      source: 'NMEA',
      position: {
        lat: -33.9,
        lon: 151.2,
        speed: 102.3,
        course: 360,
        heading: 511,
        navStatus: 15,
        aisClass: 'C',
      },
      static: {
        name: '@@@@',
        callsign: '   ',
        imo: 0,
        type: 0,
        destination: null,
        length: 0,
        beam: -4,
        draught: 78,
        eta: '00-00 24:60',
      },
    }),
    true,
  );
  const row = rowFor(mmsi);
  assert.deepEqual(
    [row.speed, row.course, row.heading, row.nav_status, row.ais_class],
    [null, null, null, null, ''],
  );
  assert.deepEqual(
    [row.name, row.callsign, row.imo, row.type, row.destination],
    [`MMSI ${mmsi}`, '', '', '', ''],
  );
  assert.deepEqual(
    [row.length, row.beam, row.draught, row.eta],
    [null, null, null, ''],
  );

  // The largest values AIS can encode are readings, not sentinels.
  ingestVesselReport({
    mmsi,
    source: 'NMEA',
    position: {
      lat: 90,
      lon: -180,
      speed: 102.2,
      course: 359.9,
      heading: 359,
      navStatus: 14,
      aisClass: 'b',
    },
    static: { length: 1022, beam: 126, draught: 25.5, type: 'Sailing' },
  });
  const edge = rowFor(mmsi);
  assert.deepEqual(
    [edge.speed, edge.course, edge.heading, edge.nav_status, edge.ais_class],
    [102.2, 359.9, 359, 14, 'B'],
  );
  assert.deepEqual(
    [edge.length, edge.beam, edge.draught, edge.type],
    [1022, 126, 25.5, 'Sailing'],
  );
});

test('a usable position is finite, in range and not exactly 0, 0', () => {
  for (const [lat, lon] of [
    [51.95, 4.05],
    [90, 180],
    [-90, -180],
    // On the equator or the prime meridian is a place like any other.
    [0, 4.05],
    [51.95, 0],
    [0.0001, 0],
    [0, -0.0001],
  ])
    assert.equal(isUsablePosition(lat, lon), true, `${lat}, ${lon}`);
  for (const [lat, lon] of [
    [0, 0],
    [-0, 0],
    [91, 181],
    [91, 10],
    [10, 181],
    [-90.1, 10],
    [10, -180.1],
    [Number.NaN, 10],
    [10, Infinity],
    [null, null],
    [0, null],
    [undefined, undefined],
    ['51.95', '4.05'],
  ])
    assert.equal(isUsablePosition(lat, lon), false, `${lat}, ${lon}`);
});

test("an AISStream envelope's position is its MetaData's, else the message's own", () => {
  const message = { PositionReport: { Latitude: 1, Longitude: '2' } };
  const of = (MetaData) =>
    aisStreamPosition({
      MessageType: 'PositionReport',
      Message: message,
      ...(MetaData ? { MetaData } : {}),
    });
  assert.deepEqual(of({ latitude: 3, longitude: 4 }), { lat: 3, lon: 4 });
  assert.deepEqual(of({ Latitude: 5, Longitude: 6 }), { lat: 5, lon: 6 });
  assert.deepEqual(of({ MMSI: 244700011 }), { lat: 1, lon: 2 });
  assert.deepEqual(of(null), { lat: 1, lon: 2 });
  assert.equal(of({ latitude: 91, longitude: 181 }), null);
  assert.equal(of({ latitude: 0, longitude: 0 }), null);
  assert.equal(aisStreamPosition({}), null);
  assert.equal(aisStreamPosition(undefined), null);
});

test('an AISStream report without a usable position is traffic, not a fix', (t) => {
  const time = clock(t);
  // "Not available", and the zeros of a transponder that has no fix.
  const nowhere = [
    { latitude: 91, longitude: 181 },
    { latitude: 0, longitude: 0 },
  ];

  // A vessel another feed follows keeps its fix, that feed's name and its
  // track, and the report still counts as the feed being alive.
  const followed = '230700012';
  for (const lat of [60, 60.01]) {
    time.now += 60_000;
    ingestVesselReport({
      mmsi: followed,
      source: 'Digitraffic',
      position: { lat, lon: 25, speed: 9, timeMs: time.now },
    });
  }
  const before = rowFor(followed);
  const track = readAisTrack(followed);
  assert.equal(before.source, 'Digitraffic');
  assert.equal(track.length, 2);
  for (const position of nowhere) {
    time.now += 60_000;
    const report = envelope('PositionReport', followed, { Sog: 0 }, position);
    assert.equal(ingestAisStreamEnvelope(report), true);
    assert.deepEqual(rowFor(followed), before);
    assert.deepEqual(readAisTrack(followed), track);
  }

  // A vessel not heard before gets no row from it...
  const unplaced = '230700013';
  for (const position of nowhere) {
    const report = envelope(
      'ExtendedClassBPositionReport',
      unplaced,
      { Name: 'LITTLE WING', Type: 37, Dimension: { A: 6, B: 4, C: 1, D: 2 } },
      position,
    );
    assert.equal(ingestAisStreamEnvelope(report), true);
    assert.equal(rowFor(unplaced), undefined);
  }
  // ...but what it said about the vessel is there with its first real fix.
  ingestAisStreamEnvelope(envelope('StandardClassBPositionReport', unplaced));
  const placed = rowFor(unplaced);
  assert.deepEqual(
    [placed.lat, placed.lon, placed.name, placed.type, placed.length],
    [51.95, 4.05, 'LITTLE WING', '37', 10],
  );

  // A static message repeats the last known position, which may be none.
  const named = '230700014';
  for (const position of nowhere)
    assert.equal(
      ingestAisStreamEnvelope(
        envelope('ShipStaticData', named, { Name: 'NORTHERN STAR' }, position),
      ),
      true,
    );
  assert.equal(rowFor(named), undefined);
  ingestAisStreamEnvelope(envelope('PositionReport', named));
  assert.equal(rowFor(named).name, 'NORTHERN STAR');
});

test("another feed's report without a usable position still adds its static data", (t) => {
  const time = clock(t);
  const mmsi = '230700015';
  const report = (position, fields) =>
    ingestVesselReport({
      mmsi,
      source: 'Open Waters',
      position,
      static: fields,
    });

  assert.equal(report({ lat: 0, lon: 0 }, { name: 'AURORA' }), true);
  assert.equal(report({ lat: 91, lon: 181 }, { length: 120 }), true);
  assert.equal(rowFor(mmsi), undefined, 'known by name, but placed nowhere');

  report({ lat: 60, lon: 25, timeMs: time.now });
  const before = rowFor(mmsi);
  assert.deepEqual([before.name, before.length], ['AURORA', 120]);
  time.now += 60_000;
  assert.equal(
    report({ lat: 0, lon: 0, timeMs: time.now }, { destination: 'TURKU' }),
    true,
  );
  assert.deepEqual(rowFor(mmsi), { ...before, destination: 'TURKU' });
});

test('an older fix does not replace a newer one, whichever feed sent it', (t) => {
  const time = clock(t);
  const mmsi = '230700003';
  const report = (lat, ageMs, source = 'Digitraffic') =>
    ingestVesselReport({
      mmsi,
      source,
      position: { lat, lon: 20, speed: 9, timeMs: time.now - ageMs },
    });
  assert.equal(report(59.0, 60_000), true);
  assert.equal(report(59.1, 10_000, 'NMEA'), true);
  // Still true: the vessel is tracked, the store just holds a better fix.
  assert.equal(report(58.9, 30_000), true);
  let row = rowFor(mmsi);
  assert.equal(row.lat, 59.1);
  assert.equal(row.source, 'NMEA');
  assert.equal(row.last_position_epoch, Math.floor((time.now - 10_000) / 1000));

  // The same holds across the AISStream path, in both directions.
  ingestAisStreamEnvelope(
    envelope(
      'PositionReport',
      mmsi,
      { Sog: 3 },
      {
        latitude: 58.8,
        time_utc: new Date(time.now - 40_000).toISOString(),
      },
    ),
  );
  row = rowFor(mmsi);
  assert.equal(row.lat, 59.1);
  assert.equal(row.source, 'NMEA');

  time.now += 5_000;
  ingestAisStreamEnvelope(
    envelope('PositionReport', mmsi, { Sog: 3 }, { latitude: 59.2 }),
  );
  assert.equal(rowFor(mmsi).source, 'AISStream');
  assert.equal(report(59.15, 2_000), true);
  assert.equal(rowFor(mmsi).lat, 59.2);

  // A fix timed like the one held is the same moment, not an older one.
  assert.equal(report(59.3, 0), true);
  assert.equal(rowFor(mmsi).lat, 59.3);
});

test('a fix is live by its own time, not by when it was delivered', (t) => {
  const time = clock(t);
  const mmsi = '230700004';
  const at = (ageMs) => ({
    mmsi,
    source: 'Digitraffic',
    position: { lat: 61, lon: 21, timeMs: time.now - ageMs },
  });
  // A feed that lists every vessel it ever saw hands over hours-old fixes.
  assert.equal(ingestVesselReport(at(AISSTREAM_STALE_MS + 1)), false);
  assert.equal(rowFor(mmsi), undefined);

  assert.equal(ingestVesselReport(at(AISSTREAM_STALE_MS - 60_000)), true);
  assert.notEqual(rowFor(mmsi), undefined);
  // Delivering the same fix again a little later does not keep it alive.
  time.now += 90_000;
  ingestVesselReport({
    ...at(0),
    position: {
      lat: 61,
      lon: 21,
      timeMs: time.now - 90_000 - AISSTREAM_STALE_MS + 60_000,
    },
  });
  assert.equal(rowFor(mmsi), undefined);

  // A fix without a time, or from a clock running ahead, is taken as now.
  const untimed = '230700005';
  ingestVesselReport({
    mmsi: untimed,
    source: 'NMEA',
    position: { lat: 61, lon: 21 },
  });
  assert.equal(
    rowFor(untimed).last_position_epoch,
    Math.floor(time.now / 1000),
  );
  const ahead = '230700006';
  ingestVesselReport({
    mmsi: ahead,
    source: 'NMEA',
    position: { lat: 61, lon: 21, timeMs: time.now + 3_600_000 },
  });
  assert.equal(rowFor(ahead).last_position_epoch, Math.floor(time.now / 1000));
  time.now += 1_000;
  ingestVesselReport({
    mmsi: ahead,
    source: 'NMEA',
    position: { lat: 61.5, lon: 21, timeMs: time.now },
  });
  assert.equal(rowFor(ahead).lat, 61.5);
});

test('static fields from a report merge without erasing what is known', (t) => {
  clock(t);
  const mmsi = '230700007';
  // Static data alone is stored, and waits for the first position.
  assert.equal(
    ingestVesselReport({
      mmsi,
      source: 'Digitraffic',
      static: { name: 'AURORA', type: 'Passenger', length: 120 },
    }),
    true,
  );
  assert.equal(rowFor(mmsi), undefined);
  assert.equal(
    ingestVesselReport({ mmsi, source: 'Digitraffic', static: {} }),
    false,
  );
  assert.equal(
    ingestVesselReport({
      mmsi,
      source: 'Digitraffic',
      static: { name: '', type: 0, length: null, eta: 'soon' },
    }),
    false,
  );

  ingestVesselReport({
    mmsi,
    source: 'Digitraffic',
    position: { lat: 60, lon: 25, aisClass: 'A' },
  });
  const before = rowFor(mmsi);
  assert.deepEqual(
    [before.name, before.type, before.length, before.ais_class],
    ['AURORA', 'Passenger', 120, 'A'],
  );

  assert.equal(
    ingestVesselReport({
      mmsi,
      source: 'NMEA',
      static: { name: '', callsign: 'OJXY', destination: 'TURKU', beam: 21 },
    }),
    true,
  );
  // Static data from another feed leaves the position, its time and its
  // source alone.
  assert.deepEqual(rowFor(mmsi), {
    ...before,
    callsign: 'OJXY',
    destination: 'TURKU',
    beam: 21,
  });

  // AISStream's static messages merge into the same vessel, and a type that
  // arrived as text survives a report that leaves the type out.
  ingestAisStreamEnvelope(
    envelope('ShipStaticData', mmsi, {
      Type: 0,
      MaximumStaticDraught: 5.5,
      Eta: { Month: 10, Day: 2, Hour: 8, Minute: 0 },
    }),
  );
  assert.deepEqual(rowFor(mmsi), {
    ...before,
    callsign: 'OJXY',
    destination: 'TURKU',
    beam: 21,
    draught: 5.5,
    eta: '10-02 08:00',
  });
  ingestAisStreamEnvelope(envelope('PositionReport', mmsi, { Sog: 8 }));
  const next = rowFor(mmsi);
  assert.deepEqual(
    [next.name, next.type, next.callsign, next.length, next.beam, next.source],
    ['AURORA', 'Passenger', 'OJXY', 120, 21, 'AISStream'],
  );
});

test('a name AISStream only carries in its envelope survives another feed', (t) => {
  const time = clock(t);
  const mmsi = '230700008';
  ingestAisStreamEnvelope(
    envelope('PositionReport', mmsi, {}, { ShipName: 'ENVELOPE NAME      ' }),
  );
  time.now += 10_000;
  ingestVesselReport({
    mmsi,
    source: 'Digitraffic',
    position: { lat: 60, lon: 25 },
  });
  assert.equal(rowFor(mmsi).name, 'ENVELOPE NAME');
  assert.equal(rowFor(mmsi).source, 'Digitraffic');
});

test('every feed adds to the same recent track', (t) => {
  const time = clock(t);
  const mmsi = '230700009';
  ingestVesselReport({
    mmsi,
    source: 'Digitraffic',
    position: { lat: 60.0, lon: 25, timeMs: time.now },
  });
  time.now += 60_000;
  ingestAisStreamEnvelope(
    envelope('PositionReport', mmsi, {}, { latitude: 60.01, longitude: 25 }),
  );
  time.now += 60_000;
  ingestVesselReport({
    mmsi,
    source: 'NMEA',
    position: { lat: 60.02, lon: 25, timeMs: time.now },
  });
  // An older fix is not a new point on the path either.
  ingestVesselReport({
    mmsi,
    source: 'NMEA',
    position: { lat: 59.5, lon: 25, timeMs: time.now - 90_000 },
  });
  const track = readAisTrack(mmsi);
  assert.deepEqual(
    track.map((sample) => Number(sample.lat.toFixed(2))),
    [60.0, 60.01, 60.02],
  );
  assert.deepEqual(
    track.map((sample) => sample.t),
    [0, 60, 120].map((s) => Math.floor(START / 1000) + s),
  );
});

test('static data of vessels no longer tracked is not kept forever', (t) => {
  clock(t);
  const tracked = '230700010';
  const forgotten = '230700011';
  for (const mmsi of [tracked, forgotten])
    ingestVesselReport({ mmsi, source: 'NMEA', static: { name: 'KEEP ME' } });
  ingestVesselReport({
    mmsi: tracked,
    source: 'NMEA',
    position: { lat: 5, lon: 5 },
  });
  // More static-only vessels than the cache holds.
  for (let index = 0; index < 100_001; index++)
    ingestVesselReport({
      mmsi: 300_000_000 + index,
      source: 'NMEA',
      static: { name: 'PASSING' },
    });
  for (const mmsi of [tracked, forgotten])
    ingestVesselReport({
      mmsi,
      source: 'NMEA',
      position: { lat: 5.5, lon: 5 },
    });
  assert.equal(rowFor(tracked).name, 'KEEP ME');
  assert.equal(rowFor(forgotten).name, `MMSI ${forgotten}`);
});

test('with more vessels than asked for, the ones in the area asked about are kept', (t) => {
  // An hour on, so every row the tests above left behind is stale.
  const time = clock(t, START + 90 * 60 * 1000);
  const report = (mmsi, lat, lon, ageMs) =>
    ingestVesselReport({
      mmsi,
      source: 'NMEA',
      position: { lat, lon, timeMs: time.now - ageMs },
    });
  // Two ships in the strait, heard longest ago, and four elsewhere.
  report(300_000_001, 51.0, 1.4, 60_000);
  report(300_000_002, 50.9, 1.3, 50_000);
  report(300_000_003, -33.9, 18.4, 40_000);
  report(300_000_004, 1.2, 103.8, 30_000);
  report(300_000_005, 37.8, -122.4, 20_000);
  report(300_000_006, 35.4, 139.7, 10_000);
  const strait = { west: 1, south: 50.5, east: 2, north: 51.5 };
  const names = (rows) => rows.map((row) => Number(row.mmsi) - 300_000_000);

  assert.deepEqual(names(aisStreamRows(3)), [6, 5, 4], 'the newest anywhere');
  // Still newest first; only ships elsewhere gave way.
  assert.deepEqual(names(aisStreamRows(3, strait)), [6, 2, 1]);
  assert.deepEqual(names(aisStreamRows(2, strait)), [2, 1]);
  // More in the area than asked for: the newest of them.
  assert.deepEqual(names(aisStreamRows(1, strait)), [2]);
  // Everything fits: the area changes nothing.
  assert.deepEqual(names(aisStreamRows(6, strait)), [6, 5, 4, 3, 2, 1]);
  // The edge of the area belongs to it.
  assert.deepEqual(
    names(aisStreamRows(1, { west: 1.4, south: 51.0, east: 1.6, north: 51.2 })),
    [1],
  );
  // Nobody in the area: nothing to hold back for.
  assert.deepEqual(
    names(aisStreamRows(2, { west: -40, south: 0, east: -30, north: 10 })),
    [6, 5],
  );
});

test('a full cache drops its longest-unheard vessels, a batch at a time', (t) => {
  // Two hours on, so every row the tests above left behind is stale.
  const time = clock(t, START + 2 * 60 * 60 * 1000);
  const first = 400_000_000;
  const base = time.now - 20 * 60 * 1000;
  // Heard in order: the lower the index, the longer ago.
  const report = (index, position = {}) =>
    ingestVesselReport({
      mmsi: first + index,
      source: 'NMEA',
      position: { lat: 10, lon: 10, timeMs: base + index, ...position },
    });
  // The longest-unheard vessel has a track, which must go with its row.
  report(0, { timeMs: base - 180_000 });
  report(0, { timeMs: base - 120_000, lat: 10.01 });
  report(0, { timeMs: base - 60_000, lat: 10.02 });
  assert.equal(readAisTrack(String(first)).length, 3);

  for (let index = 1; index < AISSTREAM_CACHE_MAX; index++) report(index);
  assert.equal(aisStreamRows(Infinity).length, AISSTREAM_CACHE_MAX);
  assert.ok(rowFor(first), 'at the limit nothing has been dropped');

  // One vessel more than it holds.
  report(AISSTREAM_CACHE_MAX);
  const kept = aisStreamRows(Infinity);
  const dropped = AISSTREAM_CACHE_MAX + 1 - kept.length;
  assert.ok(dropped > 1, 'room for more than the one vessel');
  assert.ok(kept.length >= AISSTREAM_CACHE_MAX * 0.9, 'a batch, not the lot');
  assert.equal(kept[0].mmsi, String(first + AISSTREAM_CACHE_MAX));
  assert.equal(rowFor(first), undefined);
  assert.deepEqual(readAisTrack(String(first)), []);
  assert.equal(rowFor(first + dropped - 1), undefined);
  assert.ok(rowFor(first + dropped));

  // The room that made is used before anything else is dropped.
  for (let index = 1; index < dropped; index++)
    report(AISSTREAM_CACHE_MAX + index);
  assert.equal(aisStreamRows(Infinity).length, AISSTREAM_CACHE_MAX);
  assert.ok(rowFor(first + dropped));
  assert.equal(aisStreamRows(100).length, 100);
});
