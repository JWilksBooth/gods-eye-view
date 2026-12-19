import assert from 'node:assert/strict';
import test from 'node:test';
import { createMarineStore } from '../store.js';
import { cycloneAlertKind, cycloneFeatures, gdacsCyclones } from './storms.js';

const NOW = Date.UTC(2026, 11, 18, 12);
const MAP_URL =
  'https://www.gdacs.org/gdacsapi/api/events/geteventlist/MAP?eventtype=TC';
const REPORT = 'https://www.gdacs.org/report.aspx';

/** Record every request and answer it with `answer`; an Error is thrown. */
function upstream(answer) {
  const calls = [];
  return {
    calls,
    fetchUpstream: async (url, options) => {
      calls.push({ url, options });
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
}

const collection = (features) => ({ type: 'FeatureCollection', features });
/** One feature of the GDACS map: a part (`Class`) of one event. */
const part = (eventid, Class, geometry, more = {}) => ({
  type: 'Feature',
  geometry,
  properties: { eventtype: 'TC', eventid, Class, ...more },
});
const pointAt = (lon, lat) => ({ type: 'Point', coordinates: [lon, lat] });
const line = (coordinates) => ({ type: 'LineString', coordinates });
const polygon = (ring) => ({ type: 'Polygon', coordinates: [ring] });
/** A closed rectangle, from its south-west corner. */
const box = ([west, south, east, north]) => [
  [west, south],
  [east, south],
  [east, north],
  [west, north],
  [west, south],
];
const ids = (features) => features.map((feature) => feature.id);

/**
 * A drawn shape without its label point, once that point has been checked to
 * sit inside `[west, south, east, north]`.
 */
function labelledInside(feature, [west, south, east, north]) {
  const { lat, lon, ...rest } = feature;
  assert.ok(
    lon >= west && lon <= east && lat >= south && lat <= north,
    `${feature.id}: label point ${lat}, ${lon} sits with its shape`,
  );
  return rest;
}

// Two invented storms: one in the South Pacific, one in the South Indian Ocean.
const ALPHA = 1001234;
const ALPHA_REPORT = `${REPORT}?eventid=1001234&episodeid=12&eventtype=TC`;
const ALPHA_TIME = Date.UTC(2026, 11, 18, 6);
const ALPHA_SEA = [165, -26, 180, -12];
const ALPHA_CENTRE = {
  episodeid: 12,
  eventname: 'ALPHA-26',
  name: 'Tropical Cyclone ALPHA-26',
  alertlevel: 'Orange',
  country: 'Fiji, Vanuatu',
  fromdate: '2026-12-14T00:00:00',
  todate: '2026-12-18T06:00:00',
  datemodified: '2026-12-18T07:12:44',
  source: 'JTWC',
  severitydata: {
    severity: 157.4,
    severitytext: 'Tropical Storm (maximum wind speed of 157 km/h)',
    severityunit: 'km/h',
  },
  // The payload's own links are not what the card shows.
  url: { report: 'https://reports.example.test/alpha', details: null },
};
const ALPHA_TRACK = [
  [
    [168.2, -14.1],
    [170.3, -15.8],
    [172.4, -17.6],
  ],
  [
    [172.4, -17.6],
    [174.9, -19.9],
    [177.5, -22.4],
  ],
];
const ALPHA_CONE = [
  [172.4, -17.6],
  [176.5, -19],
  [179, -23.5],
  [175.5, -24],
  [172.4, -17.6],
];
const ALPHA_WINDS = {
  60: [170.4, -19.6, 174.4, -15.6],
  90: [171.4, -18.6, 173.4, -16.6],
  120: [171.9, -18.1, 172.9, -17.1],
};

const BRAVO = 1001240;
const BRAVO_REPORT = `${REPORT}?eventid=1001240&episodeid=4&eventtype=TC`;
const BRAVO_TIME = Date.UTC(2026, 11, 18, 12);
const BRAVO_SEA = [68, -20, 78, -12];
const BRAVO_CENTRE = {
  episodeid: 4,
  eventname: 'BRAVO-26',
  alertlevel: 'Red',
  country: '',
  fromdate: '2026-12-16T12:00:00+00:00',
  todate: '2026-12-18T12:00:00Z',
  source: 'RSMC La Reunion',
  severitydata: {
    severity: 212,
    severitytext: 'Category 4 (maximum wind speed of 212 km/h)',
  },
};
const BRAVO_TRACK = [
  [70.1, -13.9],
  [72.5, -15.2],
];
const BRAVO_CONE = [72, -19, 76, -15];

/** The map as the service sends it: every part of every event, interleaved. */
const MAP = collection([
  part(ALPHA, 'Point_Centroid', pointAt(172.4, -17.6), ALPHA_CENTRE),
  part(BRAVO, 'Point_Centroid', pointAt(72.5, -15.2), BRAVO_CENTRE),
  part(ALPHA, 'Line_Line_0', line(ALPHA_TRACK[0])),
  part(BRAVO, 'Line_Line_0', line(BRAVO_TRACK)),
  part(ALPHA, 'Line_Line_1', line(ALPHA_TRACK[1])),
  part(ALPHA, 'Point_Polygon_Point_0', pointAt(174.9, -19.9), {
    polygonlabel: '18/12 18:00 UTC',
  }),
  part(ALPHA, 'Poly_Cones', polygon(ALPHA_CONE), {
    polygonlabel: 'Uncertainty Cones',
  }),
  part(ALPHA, 'Poly_Green', polygon(box(ALPHA_WINDS[60])), {
    polygonlabel: '60 km/h',
  }),
  part(ALPHA, 'Poly_Orange', polygon(box(ALPHA_WINDS[90])), {
    polygonlabel: '90 km/h',
  }),
  part(ALPHA, 'Poly_Red', polygon(box(ALPHA_WINDS[120])), {
    polygonlabel: '120 km/h',
  }),
  part(BRAVO, 'Poly_Cones', polygon(box(BRAVO_CONE))),
  // An earthquake on the same map is not a storm.
  {
    type: 'Feature',
    geometry: pointAt(167.2, -15.5),
    properties: {
      eventtype: 'EQ',
      eventid: 1500001,
      Class: 'Point_Centroid',
      eventname: 'Earthquake near Vanuatu',
      alertlevel: 'Green',
    },
  },
]);

const centre = (overrides, geometry = pointAt(172.4, -17.6)) =>
  cycloneFeatures(
    collection([
      part(ALPHA, 'Point_Centroid', geometry, {
        ...ALPHA_CENTRE,
        ...overrides,
      }),
    ]),
  )[0];

// ── Alert levels ──────────────────────────────────────────────────────────

test('a GDACS alert colour is the storm kind, green unless it says otherwise', () => {
  for (const [level, kind] of [
    ['Red', 'red'],
    ['red', 'red'],
    ['RED', 'red'],
    ['  Red ', 'red'],
    ['Orange', 'orange'],
    ['ORANGE', 'orange'],
    [' orange\n', 'orange'],
    ['Green', 'green'],
    ['green', 'green'],
    // Anything else is the lowest level, never a higher one.
    ['Yellow', 'green'],
    ['Reddish', 'green'],
    ['dark red', 'green'],
    ['Red/Orange', 'green'],
    ['', 'green'],
    [null, 'green'],
    [undefined, 'green'],
    [3, 'green'],
    [{}, 'green'],
  ])
    assert.equal(cycloneAlertKind(level), kind, String(level));
});

// ── The map ───────────────────────────────────────────────────────────────

test('the map becomes, per storm, a centre and then its track, cone and wind areas', () => {
  const features = cycloneFeatures(MAP);

  assert.deepEqual(ids(features), [
    'gdacs-tc:1001234',
    'gdacs-tc:1001234:track',
    'gdacs-tc:1001234:cone',
    'gdacs-tc:1001234:wind-60',
    'gdacs-tc:1001234:wind-90',
    'gdacs-tc:1001234:wind-120',
    'gdacs-tc:1001240',
    'gdacs-tc:1001240:track',
    'gdacs-tc:1001240:cone',
  ]);
  assert.deepEqual(features[0], {
    id: 'gdacs-tc:1001234',
    kind: 'orange',
    name: 'ALPHA-26',
    lat: -17.6,
    lon: 172.4,
    time: ALPHA_TIME,
    url: ALPHA_REPORT,
    props: {
      status: 'Tropical Storm',
      maxWindKmh: 157,
      maxWindKn: 85,
      alert: 'Orange',
      area: 'Fiji, Vanuatu',
      since: Date.UTC(2026, 11, 14),
      agency: 'JTWC',
    },
  });
  assert.deepEqual(features[6], {
    id: 'gdacs-tc:1001240',
    kind: 'red',
    name: 'BRAVO-26',
    lat: -15.2,
    lon: 72.5,
    time: BRAVO_TIME,
    url: BRAVO_REPORT,
    props: {
      status: 'Category 4',
      maxWindKmh: 212,
      maxWindKn: 114,
      alert: 'Red',
      since: Date.UTC(2026, 11, 16, 12),
      agency: 'RSMC La Reunion',
    },
  });
});

test("a storm's track segments are joined into one line feature", () => {
  const features = cycloneFeatures(MAP);

  assert.deepEqual(labelledInside(features[1], ALPHA_SEA), {
    id: 'gdacs-tc:1001234:track',
    kind: 'track',
    name: 'ALPHA-26',
    geometry: { type: 'lines', paths: ALPHA_TRACK },
    time: ALPHA_TIME,
    url: ALPHA_REPORT,
    props: {},
  });
  assert.deepEqual(labelledInside(features[7], BRAVO_SEA), {
    id: 'gdacs-tc:1001240:track',
    kind: 'track',
    name: 'BRAVO-26',
    geometry: { type: 'lines', paths: [BRAVO_TRACK] },
    time: BRAVO_TIME,
    url: BRAVO_REPORT,
    props: {},
  });
});

test('the forecast cone and each wind area are outlined areas of their own', () => {
  const features = cycloneFeatures(MAP);

  assert.deepEqual(labelledInside(features[2], ALPHA_SEA), {
    id: 'gdacs-tc:1001234:cone',
    kind: 'cone',
    name: 'ALPHA-26',
    geometry: { type: 'areas', rings: [ALPHA_CONE] },
    time: ALPHA_TIME,
    url: ALPHA_REPORT,
    props: {},
  });
  for (const [index, speed] of [
    [3, 60],
    [4, 90],
    [5, 120],
  ])
    assert.deepEqual(labelledInside(features[index], ALPHA_WINDS[speed]), {
      id: `gdacs-tc:1001234:wind-${speed}`,
      kind: `wind-${speed}`,
      name: 'ALPHA-26',
      geometry: { type: 'areas', rings: [box(ALPHA_WINDS[speed])] },
      time: ALPHA_TIME,
      url: ALPHA_REPORT,
      props: { windKmh: speed },
    });
  assert.deepEqual(labelledInside(features[8], BRAVO_CONE), {
    id: 'gdacs-tc:1001240:cone',
    kind: 'cone',
    name: 'BRAVO-26',
    geometry: { type: 'areas', rings: [box(BRAVO_CONE)] },
    time: BRAVO_TIME,
    url: BRAVO_REPORT,
    props: {},
  });
});

test('a wind area is told by its label, not by the colour of its class', () => {
  const wind = (Class, polygonlabel, sea = ALPHA_WINDS[60]) =>
    part(ALPHA, Class, polygon(box(sea)), { polygonlabel });
  const drawn = (...parts) =>
    cycloneFeatures(
      collection([
        part(ALPHA, 'Point_Centroid', pointAt(172.4, -17.6), ALPHA_CENTRE),
        ...parts,
      ]),
    ).slice(1);

  assert.deepEqual(
    drawn(
      wind('Poly_Green', '120 km/h'),
      wind('Poly_Red', '60 km/h'),
      wind('Poly_Polygon_2', '90 km/h'),
    ).map(({ id, kind, props }) => [id, kind, props]),
    [
      ['gdacs-tc:1001234:wind-120', 'wind-120', { windKmh: 120 }],
      ['gdacs-tc:1001234:wind-60', 'wind-60', { windKmh: 60 }],
      ['gdacs-tc:1001234:wind-90', 'wind-90', { windKmh: 90 }],
    ],
  );
  assert.deepEqual(ids(drawn(wind('Poly_Green', '60km/h'))), [
    'gdacs-tc:1001234:wind-60',
  ]);
  assert.deepEqual(ids(drawn(wind('Poly_Green', 90))), [
    'gdacs-tc:1001234:wind-90',
  ]);

  // Speeds the layer has no band for, and areas with no speed, are left out.
  for (const label of [
    '150 km/h',
    '30 km/h',
    'Uncertainty',
    '',
    null,
    undefined,
  ])
    assert.deepEqual(drawn(wind('Poly_Green', label)), [], String(label));

  // The same speed twice: the later outline stands.
  const [twice] = drawn(
    wind('Poly_Green', '60 km/h', ALPHA_WINDS[60]),
    wind('Poly_Green', '60 km/h', ALPHA_WINDS[90]),
  );
  assert.deepEqual(twice.geometry.rings, [box(ALPHA_WINDS[90])]);
});

test('forecast points and unknown parts add nothing', () => {
  const features = cycloneFeatures(
    collection([
      part(ALPHA, 'Point_Centroid', pointAt(172.4, -17.6), ALPHA_CENTRE),
      part(ALPHA, 'Point_Polygon_Point_0', pointAt(174.9, -19.9)),
      part(ALPHA, 'Point_Polygon_Point_1', pointAt(177.5, -22.4)),
      part(ALPHA, 'Point_0', pointAt(170.3, -15.8)),
      part(ALPHA, 'Legend', polygon(box(ALPHA_WINDS[60]))),
      part(ALPHA, undefined, line(ALPHA_TRACK[0])),
      part(ALPHA, null, polygon(ALPHA_CONE)),
      // A track part that is not a line, and a centroid that is not a point.
      part(ALPHA, 'Line_Line_0', pointAt(170.3, -15.8)),
      part(ALPHA, 'Point_Centroid', line(ALPHA_TRACK[0])),
    ]),
  );

  assert.deepEqual(ids(features), ['gdacs-tc:1001234']);
  assert.deepEqual([features[0].lat, features[0].lon], [-17.6, 172.4]);
});

test('a storm with no centre yields nothing', () => {
  const shapes = [
    part(ALPHA, 'Line_Line_0', line(ALPHA_TRACK[0])),
    part(ALPHA, 'Poly_Cones', polygon(ALPHA_CONE)),
    part(ALPHA, 'Poly_Green', polygon(box(ALPHA_WINDS[60])), {
      polygonlabel: '60 km/h',
    }),
  ];

  assert.deepEqual(cycloneFeatures(collection(shapes)), []);
  // A centre with nowhere to put it is no centre.
  for (const geometry of [
    { type: 'Point', coordinates: [] },
    { type: 'Point', coordinates: [172.4] },
    { type: 'Point', coordinates: [null, null] },
    { type: 'Point', coordinates: ['east', 'south'] },
    { type: 'Point' },
  ])
    assert.deepEqual(
      cycloneFeatures(
        collection([
          part(ALPHA, 'Point_Centroid', geometry, ALPHA_CENTRE),
          ...shapes,
        ]),
      ),
      [],
      JSON.stringify(geometry),
    );

  // The other storm on the map is unaffected.
  assert.deepEqual(
    ids(
      cycloneFeatures(
        collection([
          ...shapes,
          part(BRAVO, 'Point_Centroid', pointAt(72.5, -15.2), BRAVO_CENTRE),
        ]),
      ),
    ),
    ['gdacs-tc:1001240'],
  );
});

test('only tropical cyclones with an event id are read', () => {
  const other = (eventtype, eventid) => ({
    type: 'Feature',
    geometry: pointAt(172.4, -17.6),
    properties: {
      ...ALPHA_CENTRE,
      eventtype,
      eventid,
      Class: 'Point_Centroid',
    },
  });

  assert.deepEqual(
    cycloneFeatures(
      collection([
        other('EQ', 1500001),
        other('FL', 1500002),
        other('tc', 1500003),
        other(undefined, 1500004),
        other('TC', null),
        other('TC', undefined),
        other('TC', ''),
        other('TC', 'not a number'),
        { type: 'Feature', geometry: pointAt(172.4, -17.6), properties: null },
        { type: 'Feature', geometry: pointAt(172.4, -17.6) },
        null,
        'row',
        7,
        {},
      ]),
    ),
    [],
  );
});

test('parts are gathered by event id, whether it is written as a number or as text', () => {
  const features = cycloneFeatures(
    collection([
      part('1001234', 'Line_Line_0', line(ALPHA_TRACK[0])),
      part(1001234, 'Point_Centroid', pointAt(172.4, -17.6), ALPHA_CENTRE),
      part(' 1001234 ', 'Poly_Cones', polygon(ALPHA_CONE)),
      part(1001240, 'Line_Line_0', line(BRAVO_TRACK)),
    ]),
  );

  assert.deepEqual(ids(features), [
    'gdacs-tc:1001234',
    'gdacs-tc:1001234:track',
    'gdacs-tc:1001234:cone',
  ]);
});

test('when a storm is given two centres, the later one stands', () => {
  const [feature, ...rest] = cycloneFeatures(
    collection([
      part(ALPHA, 'Point_Centroid', pointAt(170.3, -15.8), {
        ...ALPHA_CENTRE,
        episodeid: 11,
        alertlevel: 'Green',
      }),
      part(ALPHA, 'Point_Centroid', pointAt(172.4, -17.6), ALPHA_CENTRE),
    ]),
  );

  assert.deepEqual(rest, []);
  assert.deepEqual(
    [feature.lat, feature.lon, feature.kind, feature.url],
    [-17.6, 172.4, 'orange', ALPHA_REPORT],
  );
});

test('shapes that cannot be drawn are left out, and the storm stays', () => {
  const features = cycloneFeatures(
    collection([
      part(ALPHA, 'Point_Centroid', pointAt(172.4, -17.6), ALPHA_CENTRE),
      part(ALPHA, 'Line_Line_0', line([[168.2, -14.1]])),
      part(ALPHA, 'Line_Line_1', line([])),
      part(ALPHA, 'Poly_Cones', polygon([])),
      part(ALPHA, 'Poly_Green', null, { polygonlabel: '60 km/h' }),
      part(ALPHA, 'Poly_Orange', pointAt(172.4, -17.6), {
        polygonlabel: '90 km/h',
      }),
    ]),
  );

  assert.deepEqual(ids(features), ['gdacs-tc:1001234']);

  // One good segment is enough for a track.
  const [, track] = cycloneFeatures(
    collection([
      part(ALPHA, 'Point_Centroid', pointAt(172.4, -17.6), ALPHA_CENTRE),
      part(ALPHA, 'Line_Line_0', line([[168.2, -14.1]])),
      part(ALPHA, 'Line_Line_1', line(ALPHA_TRACK[1])),
    ]),
  );
  assert.deepEqual(track.geometry, { type: 'lines', paths: [ALPHA_TRACK[1]] });
});

test('a detailed cone or wind area is thinned to at most four hundred vertices', () => {
  const ring = Array.from({ length: 2001 }, (_, index) => {
    const angle = (2 * Math.PI * (index % 2000)) / 2000;
    return [172.4 + 2 * Math.cos(angle), -17.6 + 2 * Math.sin(angle)];
  });
  const [, cone, wind] = cycloneFeatures(
    collection([
      part(ALPHA, 'Point_Centroid', pointAt(172.4, -17.6), ALPHA_CENTRE),
      part(ALPHA, 'Poly_Cones', polygon(ring)),
      part(ALPHA, 'Poly_Green', polygon(ring), { polygonlabel: '60 km/h' }),
    ]),
  );

  for (const shape of [cone, wind]) {
    const [outline] = shape.geometry.rings;
    assert.ok(outline.length <= 400, `${shape.id}: ${outline.length} vertices`);
    assert.ok(outline.length >= 200, `${shape.id}: ${outline.length} vertices`);
    assert.deepEqual(outline[0], [174.4, -17.6]);
    assert.deepEqual(outline.at(-1), outline[0]);
  }
});

// ── The centre ────────────────────────────────────────────────────────────

test('a storm is timed by its latest advisory, read as UTC', () => {
  const timeOf = (overrides) => centre(overrides).time;

  // GDACS stamps carry no zone: they are UTC, wherever this runs.
  assert.equal(timeOf({ todate: '2026-12-18T06:00:00' }), ALPHA_TIME);
  assert.equal(timeOf({ todate: '2026-12-18T06:00:00.000' }), ALPHA_TIME);
  assert.equal(timeOf({ todate: '2026-12-18' }), Date.UTC(2026, 11, 18));
  // A stamp that does carry a zone is read as written.
  assert.equal(timeOf({ todate: '2026-12-18T06:00:00Z' }), ALPHA_TIME);
  assert.equal(timeOf({ todate: '2026-12-18T08:00:00+02:00' }), ALPHA_TIME);
  assert.equal(timeOf({ todate: '2026-12-18T01:00:00-0500' }), ALPHA_TIME);

  // Without one, the time the event was last modified stands in.
  const modified = Date.UTC(2026, 11, 18, 7, 12, 44);
  for (const todate of [undefined, null, '', 'soon', 1797573600000])
    assert.equal(timeOf({ todate }), modified, String(todate));
  for (const none of [undefined, null, '', 'never'])
    assert.equal(
      'time' in centre({ todate: none, datemodified: none }),
      false,
      String(none),
    );
});

test('a storm says since when it has been tracked', () => {
  const since = (fromdate) => centre({ fromdate }).props.since;

  assert.equal(since('2026-12-14T00:00:00'), Date.UTC(2026, 11, 14));
  assert.equal(
    since('2026-12-14T12:30:00+00:00'),
    Date.UTC(2026, 11, 14, 12, 30),
  );
  assert.equal(since('2026-12-14T02:00:00+02:00'), Date.UTC(2026, 11, 14));
  for (const none of [undefined, null, '', 'unknown'])
    assert.equal(since(none), undefined, String(none));
});

test('a storm is named by its event name, else by its title', () => {
  const nameOf = (eventname, name) => centre({ eventname, name }).name;

  assert.equal(nameOf('ALPHA-26', 'Tropical Cyclone ALPHA-26'), 'ALPHA-26');
  assert.equal(nameOf(' ALPHA-26 ', null), 'ALPHA-26');
  for (const blank of [undefined, null, '', '   '])
    assert.equal(
      nameOf(blank, 'Tropical Cyclone ALPHA-26'),
      'Tropical Cyclone ALPHA-26',
      String(blank),
    );
  assert.equal(nameOf(null, null), null);
  assert.equal(nameOf('A'.repeat(100), null).length, 60);

  // The storm's shapes carry the same name.
  const [, track] = cycloneFeatures(
    collection([
      part(ALPHA, 'Point_Centroid', pointAt(172.4, -17.6), {
        ...ALPHA_CENTRE,
        eventname: '',
      }),
      part(ALPHA, 'Line_Line_0', line(ALPHA_TRACK[0])),
    ]),
  );
  assert.equal(track.name, 'Tropical Cyclone ALPHA-26');
});

test('strength is given as the status in words and the peak wind in km/h and knots', () => {
  const strength = (severitydata) => {
    const { status, maxWindKmh, maxWindKn } = centre({ severitydata }).props;
    return [status, maxWindKmh, maxWindKn];
  };

  assert.deepEqual(
    strength({
      severity: 157.4,
      severitytext: 'Tropical Storm (maximum wind speed of 157 km/h)',
    }),
    ['Tropical Storm', 157, 85],
  );
  assert.deepEqual(strength({ severity: '212', severitytext: 'Category 4' }), [
    'Category 4',
    212,
    114,
  ]);
  assert.deepEqual(
    strength({
      severity: 64.82,
      severitytext: ' Tropical Depression  (35 kt)',
    }),
    ['Tropical Depression', 65, 35],
  );
  // One knot is 1.852 km/h.
  assert.deepEqual(strength({ severity: 185.2 }), [undefined, 185, 100]);
  assert.deepEqual(strength({ severity: 0, severitytext: '' }), [
    undefined,
    0,
    0,
  ]);
  for (const none of [
    undefined,
    null,
    {},
    { severity: null },
    { severity: 'strong' },
  ])
    assert.deepEqual(
      strength(none),
      [undefined, undefined, undefined],
      JSON.stringify(none),
    );
  assert.equal(
    strength({ severitytext: `${'Very '.repeat(40)}Severe (x)` })[0].length,
    80,
  );
});

test('the alert level, the countries affected and the warning agency are carried as written', () => {
  const { kind, props } = centre({
    alertlevel: ' Red ',
    country: ' New Caledonia,  Vanuatu ',
    source: 'RSMC Nadi',
  });
  assert.equal(kind, 'red');
  assert.equal(props.alert, 'Red');
  assert.equal(props.area, 'New Caledonia, Vanuatu');
  assert.equal(props.agency, 'RSMC Nadi');

  const open = centre({ alertlevel: null, country: '', source: undefined });
  assert.equal(open.kind, 'green');
  for (const key of ['alert', 'area', 'agency'])
    assert.equal(key in open.props, false, key);
});

test('the report link is rebuilt on gdacs.org from the event and episode ids', () => {
  assert.equal(centre({}).url, ALPHA_REPORT);
  assert.equal(
    centre({ episodeid: '13' }).url,
    `${REPORT}?eventid=1001234&episodeid=13&eventtype=TC`,
  );
  for (const none of [undefined, null, '', 'latest'])
    assert.equal(
      centre({ episodeid: none }).url,
      `${REPORT}?eventid=1001234&eventtype=TC`,
      String(none),
    );

  // Whatever the payload links to, the card links to GDACS.
  for (const url of [
    'https://reports.example.test/alpha',
    { report: 'http://www.gdacs.org/report.aspx?eventid=1' },
    { report: 'javascript:alert(1)' },
  ])
    assert.equal(centre({ url }).url, ALPHA_REPORT);
});

test('an answer without a storm list is a fault, not a quiet ocean', () => {
  for (const payload of [
    null,
    undefined,
    '',
    'No Content',
    0,
    [],
    {},
    { features: null },
    { features: {} },
    { type: 'FeatureCollection' },
  ])
    assert.throws(
      () => cycloneFeatures(payload),
      { message: 'GDACS: no storm list in the answer' },
      JSON.stringify(payload),
    );
  assert.deepEqual(cycloneFeatures({ features: [] }), []);
});

// ── The dataset ───────────────────────────────────────────────────────────

test('the cyclone dataset is one live whole-world answer', () => {
  assert.equal(gdacsCyclones.id, 'gdacs-cyclones');
  assert.equal(gdacsCyclones.label, 'Tropical cyclones worldwide');
  assert.equal(typeof gdacsCyclones.attribution, 'string');
  assert.match(gdacsCyclones.attribution, /^GDACS\b/);
  assert.match(
    gdacsCyclones.attribution,
    /Global Disaster Alert and Coordination System/,
  );
  assert.equal(gdacsCyclones.refreshMs, 30 * 60_000);
  assert.ok(gdacsCyclones.staleMaxMs > gdacsCyclones.refreshMs);
  // Live storms are never read back from disk after a restart.
  assert.equal(gdacsCyclones.persist, undefined);
  assert.equal(gdacsCyclones.query, undefined);
  assert.equal(gdacsCyclones.enabled, undefined);
  assert.equal(typeof gdacsCyclones.load, 'function');
});

test('a load asks for the map of tropical cyclones as text and parses it', async () => {
  const caller = new AbortController();
  const { calls, fetchUpstream } = upstream(JSON.stringify(MAP));

  const answer = await gdacsCyclones.load({
    fetchUpstream,
    signal: caller.signal,
  });

  assert.deepEqual(Object.keys(answer), ['features']);
  assert.deepEqual(answer.features, cycloneFeatures(MAP));
  assert.equal(answer.features.length, 9);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, MAP_URL);
  const parsed = new URL(calls[0].url);
  assert.equal(parsed.hostname, 'www.gdacs.org');
  assert.deepEqual([...parsed.searchParams], [['eventtype', 'TC']]);
  assert.deepEqual(calls[0].options, {
    signal: caller.signal,
    // Text, so an empty body can be told from a broken one.
    json: false,
    maxBytes: 8_000_000,
    timeoutMs: 12_000,
  });

  // Padding around the body does not matter.
  const padded = await gdacsCyclones.load(
    upstream(`\uFEFF\r\n ${JSON.stringify(MAP)}\n`),
  );
  assert.deepEqual(ids(padded.features), ids(answer.features));
});

test('a request that hangs is asked once more; any other failure is not', async () => {
  const hung = new DOMException('aborted due to timeout', 'TimeoutError');
  const answering = (...answers) => {
    const timeouts = [];
    return {
      timeouts,
      fetchUpstream: async (url, { timeoutMs }) => {
        timeouts.push(timeoutMs);
        const answer = answers.shift();
        if (answer instanceof Error) throw answer;
        return answer;
      },
    };
  };
  const second = answering(hung, JSON.stringify(MAP));
  const { features } = await gdacsCyclones.load(second);
  assert.equal(features.length, 9);
  assert.deepEqual(second.timeouts, [12_000, 18_000]);

  const never = answering(hung, hung, JSON.stringify(MAP));
  await assert.rejects(gdacsCyclones.load(never), { name: 'TimeoutError' });
  assert.equal(never.timeouts.length, 2);

  const down = answering(new Error('HTTP 503'), JSON.stringify(MAP));
  await assert.rejects(gdacsCyclones.load(down), /HTTP 503/);
  assert.equal(down.timeouts.length, 1);

  // Nor is one whose caller has gone.
  const gone = answering(hung, JSON.stringify(MAP));
  await assert.rejects(
    gdacsCyclones.load({ ...gone, signal: AbortSignal.abort() }),
    { name: 'TimeoutError' },
  );
  assert.equal(gone.timeouts.length, 1);
});

test('an empty body means no storm anywhere, which is an answer', async () => {
  // HTTP 204 arrives as an empty body.
  for (const body of ['', '   ', '\r\n', null, undefined])
    assert.deepEqual(
      await gdacsCyclones.load(upstream(body)),
      { features: [] },
      JSON.stringify(body),
    );

  // So is a map with nothing on it, or with no storm among its events.
  for (const map of [collection([]), collection([MAP.features.at(-1)])])
    assert.deepEqual(await gdacsCyclones.load(upstream(JSON.stringify(map))), {
      features: [],
    });
});

test('a body that is not JSON fails the load', async () => {
  for (const body of [
    '<html><body>Service Unavailable</body></html>',
    'No Content',
    '{"type":"FeatureCollection","features":[',
  ])
    await assert.rejects(
      gdacsCyclones.load(upstream(body)),
      SyntaxError,
      body.slice(0, 40),
    );

  const down = Object.assign(new Error('HTTP 503'), { status: 503 });
  await assert.rejects(
    gdacsCyclones.load(upstream(down)),
    (error) => error === down,
  );
});

test('a JSON body that is not the map fails the load', async () => {
  for (const body of [
    '{"Message":"An error has occurred."}',
    '{"features":null}',
    '[]',
    '"Service unavailable"',
  ])
    await assert.rejects(gdacsCyclones.load(upstream(body)), undefined, body);
});

test('through the store, a quiet ocean is an answer and a broken body keeps the last storms', async () => {
  let clock = NOW;
  let respond = () => new Response(null, { status: 204 });
  const requests = [];
  const store = createMarineStore({
    datasets: [gdacsCyclones],
    persist: false,
    now: () => clock,
    warn: () => {},
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return respond();
    },
  });

  const quiet = await store.get('gdacs-cyclones');
  assert.equal(quiet.ok, true);
  assert.equal(quiet.error, null);
  assert.equal(quiet.fetchedAt, NOW);
  assert.deepEqual(quiet.features, []);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, MAP_URL);
  // Asked for as text: an empty body is not broken JSON.
  assert.doesNotMatch(requests[0].options.headers.Accept, /json/);
  assert.equal(requests[0].options.redirect, 'error');

  // Half an hour later two storms have formed.
  clock += gdacsCyclones.refreshMs;
  respond = () => Response.json(MAP);
  const stormy = await store.get('gdacs-cyclones');
  assert.equal(stormy.ok, true);
  assert.equal(stormy.attribution, gdacsCyclones.attribution);
  assert.equal(stormy.features.length, 9);
  assert.deepEqual(
    stormy.features
      .filter((feature) => /^gdacs-tc:\d+$/.test(feature.id))
      .map((feature) => [feature.name, feature.kind]),
    [
      ['ALPHA-26', 'orange'],
      ['BRAVO-26', 'red'],
    ],
  );

  // A view of the Indian Ocean holds one of them.
  const indian = await store.get(
    'gdacs-cyclones',
    new URLSearchParams({ bbox: '60,-25,90,-5' }),
  );
  assert.deepEqual(ids(indian.features), [
    'gdacs-tc:1001240',
    'gdacs-tc:1001240:track',
    'gdacs-tc:1001240:cone',
  ]);
  assert.equal(requests.length, 2);

  // An error page in place of the map fails the refresh; the storms stay.
  clock += gdacsCyclones.refreshMs;
  respond = () =>
    new Response('<html><body>Service Unavailable</body></html>', {
      headers: { 'content-type': 'text/html' },
    });
  const kept = await store.get('gdacs-cyclones');
  assert.equal(requests.length, 3);
  assert.equal(kept.ok, false);
  assert.equal(kept.stale, true);
  assert.equal(kept.features.length, 9);
});
