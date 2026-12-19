import assert from 'node:assert/strict';
import test from 'node:test';
import {
  navWarnings,
  parseDtg,
  parseNavWarnings,
  parseTsunamiFeed,
  spillIncidentFeatures,
  spillIncidents,
  tsunamiBulletins,
  warningCoordinates,
  warningKind,
} from './hazards.js';

const DAY = 24 * 60 * 60_000;
const NOW = Date.parse('2026-12-18T12:00:00Z');

/** Answer requests from a table of URL -> body; an Error fails that one. */
function upstream(answers) {
  const calls = [];
  return {
    calls,
    fetchUpstream: async (url, options) => {
      calls.push({ url, options });
      const answer = answers[url];
      if (answer === undefined) throw new Error(`HTTP 404 ${url}`);
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
}

// ── Tsunami bulletins ─────────────────────────────────────────────────────

const BULLETIN =
  'https://www.tsunami.gov/events/PAAQ/2026/12/18/tq8rv9/1/WEAK53/WEAK53.txt';

/** A bulletin's summary, laid out on one line as the centres write it. */
const summary = ({
  category = 'Information',
  magnitude = '7.2(Mwp)',
  region = 'near the Kuril Islands, Russia',
} = {}) =>
  `<summary type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml">
     ${category ? `<strong>Category:</strong> ${category}<br/>` : ''}<strong>Bulletin Issue Time: </strong> 2026.12.18 13:05:56 UTC <br/><strong>Preliminary Magnitude: </strong>${magnitude}<br/><strong>Lat/Lon: </strong>43.800 / 147.700<br/><strong>Affected Region: </strong>${region}<br/><b>Note:</b>  * There is no tsunami danger for the U.S. West Coast, British    Columbia, or Alaska.  * Based on earthquake information and historic tsunami records,    the earthquake is not expected to generate a tsunami. <br/><strong>Definition: </strong>An information statement indicates that an earthquake has occurred, but does not pose a tsunami threat. <a href="${BULLETIN}">View bulletin</a><img src="https://www.tsunami.gov/events/PAAQ/2026/12/18/tq8rv9/1/WEAK53/energytq8rv9.jpg" alt="Energy Map" />
</div></summary>`;

const LINKS = `<link rel="related" title="CapXML document" href="https://www.tsunami.gov/events/PAAQ/2026/12/18/tq8rv9/1/WEAK53/PAAQCAP.xml" type="application/cap+xml" />
<link rel="alternate" title="Bulletin" href="${BULLETIN}" type="application/xml" />`;

const bulletin = ({
  title = 'near the Kuril Islands, Russia',
  updated = '2026-12-18T13:05:56Z',
  position = ['43.800', '147.700'],
  body = summary(),
  id = 'urn:uuid:dd9dac9e-d560-4ece-9ed2-8adcf8aa4bf9',
  links = LINKS,
} = {}) => `   <entry>

    <title>${title}</title><updated>${updated}</updated>
${position ? `<geo:lat>${position[0]}</geo:lat>\n<geo:long>${position[1]}</geo:long>` : ''}
${body}
    ${id ? `<id>${id}</id>` : ''}${links}
</entry>`;

const atom = (...entries) => `<?xml version="1.0" encoding="UTF-8"?>
    <feed xmlns="http://www.w3.org/2005/Atom" xmlns:geo="http://www.w3.org/2003/01/geo/wgs84_pos#" xmlns:georss="http://www.georss.org/georss">
    <id>urn:uuid:769a75da-5580-4ea3-9260-555cb6a1cd57</id><title>Tsunami Information Statement Number 1</title>
    <updated>2026-12-18T13:05:56Z</updated>
<link type="application/atom+xml" rel="self" title="self" href="https://www.tsunami.gov/events/xml/PAAQAtom.xml"/>

${entries.join('\n')}
</feed>
`;

test("a tsunami bulletin is read from the centre's Atom entry", () => {
  const [feature, ...rest] = parseTsunamiFeed(
    atom(bulletin()),
    'National Tsunami Warning Center',
  );

  assert.deepEqual(rest, []);
  const { note, ...props } = feature.props;
  assert.deepEqual(
    { ...feature, props },
    {
      id: 'tsunami:urn:uuid:dd9dac9e-d560-4ece-9ed2-8adcf8aa4bf9',
      kind: 'information',
      name: 'near the Kuril Islands, Russia',
      lat: 43.8,
      lon: 147.7,
      time: Date.UTC(2026, 11, 18, 13, 5, 56),
      url: BULLETIN,
      props: {
        category: 'Information',
        magnitude: 7.2,
        region: 'near the Kuril Islands, Russia',
        center: 'National Tsunami Warning Center',
      },
    },
  );
  // The note's bullet points become one line; the definition is not part
  // of it.
  assert.match(
    note,
    /^\W*There is no tsunami danger for the U\.S\. West Coast, British Columbia, or Alaska\. · Based on earthquake information and historic tsunami records, the earthquake is not expected to generate a tsunami\.$/,
  );
});

test("a bulletin's category decides how it is drawn", () => {
  const cases = [
    ['Warning', 'warning'],
    ['Advisory', 'advisory'],
    ['Watch', 'watch'],
    ['Information', 'information'],
    ['Cancellation', 'information'],
  ];
  const features = parseTsunamiFeed(
    atom(
      ...cases.map(([category], index) =>
        bulletin({
          id: `urn:uuid:case-${index}`,
          body: summary({ category }),
        }),
      ),
    ),
    'Pacific Tsunami Warning Center',
  );

  assert.deepEqual(
    features.map((feature) => [feature.props.category, feature.kind]),
    cases,
  );

  // Without a category line, the first alert level the text names is used.
  const [unlabelled, silent] = parseTsunamiFeed(
    atom(
      bulletin({
        id: 'urn:uuid:unlabelled',
        body: '<summary>A tsunami watch is in effect for the coast. A warning may follow.</summary>',
      }),
      bulletin({ id: 'urn:uuid:silent', body: '' }),
    ),
    'Pacific Tsunami Warning Center',
  );
  assert.equal(unlabelled.kind, 'watch');
  assert.equal(unlabelled.props.category, 'watch');
  assert.equal(silent.kind, 'information');
  assert.deepEqual(silent.props, { center: 'Pacific Tsunami Warning Center' });
});

test('a bulletin links to its text, wherever the feed puts the link', () => {
  const features = parseTsunamiFeed(
    atom(
      // Only the "View bulletin" link inside the summary.
      bulletin({ id: 'urn:uuid:summary-link', links: '' }),
      // No link at all: the centre's front page.
      bulletin({
        id: 'urn:uuid:no-link',
        links: '',
        body: '<summary>Category: Information</summary>',
      }),
      // An escaped query string is decoded.
      bulletin({
        id: 'urn:uuid:escaped',
        links:
          '<link rel="alternate" href="https://www.tsunami.gov/?p=PAAQ&amp;e=tq8rv9" />',
      }),
      // A link that is not https is not offered.
      bulletin({
        id: 'urn:uuid:plain',
        links: '<link rel="alternate" href="http://www.tsunami.gov/plain" />',
        body: '',
      }),
    ),
    'National Tsunami Warning Center',
  );

  assert.deepEqual(
    features.map((feature) => feature.url),
    [
      BULLETIN,
      'https://www.tsunami.gov/',
      'https://www.tsunami.gov/?p=PAAQ&e=tq8rv9',
      undefined,
    ],
  );
});

test('bulletins that cannot be placed are skipped', () => {
  const features = parseTsunamiFeed(
    atom(
      bulletin({ id: 'urn:uuid:nowhere', position: null }),
      bulletin({ id: 'urn:uuid:off-globe', position: ['97.5', '147.7'] }),
      bulletin({ id: 'urn:uuid:unreadable', position: ['north', 'east'] }),
      // No id of its own: named for its centre and time. No readable time:
      // kept, undated.
      bulletin({ id: '', updated: '2026-12-18T13:36:03Z' }),
      bulletin({ id: 'urn:uuid:undated', updated: 'soon' }),
    ),
    'Pacific Tsunami Warning Center',
  );

  assert.deepEqual(
    features.map((feature) => [feature.id, feature.time]),
    [
      [
        `tsunami:Pacific Tsunami Warning Center:${Date.UTC(2026, 11, 18, 13, 36, 3)}`,
        Date.UTC(2026, 11, 18, 13, 36, 3),
      ],
      ['tsunami:urn:uuid:undated', undefined],
    ],
  );

  // A quiet centre publishes a feed with no entries.
  assert.deepEqual(parseTsunamiFeed(atom(), 'Center'), []);
  assert.deepEqual(parseTsunamiFeed('', 'Center'), []);
  assert.deepEqual(parseTsunamiFeed(null, 'Center'), []);
  assert.deepEqual(parseTsunamiFeed('<html>Bad gateway</html>', 'Center'), []);
});

const PAAQ = 'https://www.tsunami.gov/events/xml/PAAQAtom.xml';
const PHEB = 'https://www.tsunami.gov/events/xml/PHEBAtom.xml';

test('both tsunami centres are asked and their bulletins merged', async () => {
  const caller = new AbortController();
  const { calls, fetchUpstream } = upstream({
    [PAAQ]: atom(bulletin()),
    [PHEB]: atom(
      bulletin({
        id: 'urn:uuid:55b6a75c-33f3-4424-8698-5374f61b5765',
        title: 'south of the Fiji Islands',
        position: ['-23.100', '179.900'],
        body: summary({ category: 'Watch', magnitude: '7.9', region: 'Fiji' }),
      }),
    ),
  });

  const { features, partial } = await tsunamiBulletins.load({
    fetchUpstream,
    signal: caller.signal,
  });

  assert.deepEqual(
    features.map((feature) => [
      feature.id,
      feature.kind,
      feature.props.center,
      feature.props.magnitude,
    ]),
    [
      [
        'tsunami:urn:uuid:dd9dac9e-d560-4ece-9ed2-8adcf8aa4bf9',
        'information',
        'National Tsunami Warning Center',
        7.2,
      ],
      [
        'tsunami:urn:uuid:55b6a75c-33f3-4424-8698-5374f61b5765',
        'watch',
        'Pacific Tsunami Warning Center',
        7.9,
      ],
    ],
  );
  assert.equal(partial, false);
  assert.deepEqual(calls, [
    { url: PAAQ, options: { json: false, signal: caller.signal } },
    { url: PHEB, options: { json: false, signal: caller.signal } },
  ]);
});

test('one tsunami centre failing leaves the other; both failing is a failed load', async () => {
  const half = upstream({
    [PAAQ]: new Error('HTTP 503'),
    [PHEB]: atom(bulletin()),
  });
  const { features, partial, keep } = await tsunamiBulletins.load(half);
  assert.deepEqual(
    features.map((feature) => feature.props.center),
    ['Pacific Tsunami Warning Center'],
  );
  assert.equal(partial, true);
  // What the silent centre said last still stands; not what this one did.
  const said = (center) => keep({ props: { center } });
  assert.equal(said('National Tsunami Warning Center'), true);
  assert.equal(said('Pacific Tsunami Warning Center'), false);

  // A page about an outage comes with a 200 and is no feed.
  const down = await tsunamiBulletins.load(
    upstream({ [PAAQ]: '<html>Back soon</html>', [PHEB]: atom(bulletin()) }),
  );
  assert.equal(down.partial, true);
  assert.equal(down.features.length, 1);

  // Two quiet centres are an empty answer, not a failure.
  assert.deepEqual(
    await tsunamiBulletins.load(upstream({ [PAAQ]: atom(), [PHEB]: atom() })),
    { features: [], partial: false },
  );

  await assert.rejects(
    tsunamiBulletins.load(
      upstream({
        [PAAQ]: new Error('HTTP 503'),
        [PHEB]: new Error('HTTP 404'),
      }),
    ),
    { message: 'HTTP 503' },
  );
});

// ── Navigational warnings: the pieces ─────────────────────────────────────

test('warning positions are read as longitude and latitude in degrees', () => {
  assert.deepEqual(warningCoordinates('IN 12-05.40N 116-49.20E.'), [
    [116.82, 12.09],
  ]);
  assert.deepEqual(
    warningCoordinates(
      'ALONG TRACKLINE JOINING\n32-55.00N 065-47.00W, 33-05.00N 066-46.00W,\n06-17.77S 077-28.38W.',
    ),
    [
      [-65.78333, 32.91667],
      [-66.76667, 33.08333],
      [-77.473, -6.29617],
    ],
  );
  // Degrees, minutes and seconds; minutes to one decimal; two-digit
  // longitudes; a comma or a slash between the pair.
  assert.deepEqual(warningCoordinates('LIGHT 20-03-44N 072-58-02W UNLIT.'), [
    [-72.96722, 20.06222],
  ]);
  assert.deepEqual(warningCoordinates('LIGHT 11-59.4N 068-38.6W UNLIT.'), [
    [-68.64333, 11.99],
  ]);
  assert.deepEqual(warningCoordinates('22-06.90N 91-23.90W'), [
    [-91.39833, 22.115],
  ]);
  assert.deepEqual(
    warningCoordinates('01-10.00N, 103-40.00E AND 01-12.00N/103-50.00E'),
    [
      [103.66667, 1.16667],
      [103.83333, 1.2],
    ],
  );
  assert.deepEqual(warningCoordinates('00-00.00N 000-00.00E'), [[0, 0]]);
});

test('text without a full position, or with one off the globe, yields none', () => {
  assert.deepEqual(warningCoordinates('CANCEL THIS MSG 210540Z DEC 26.'), []);
  assert.deepEqual(warningCoordinates('WITHIN 12-05.40N OF THE LINE'), []);
  assert.deepEqual(warningCoordinates('12-05.40 116-49.20'), []);
  assert.deepEqual(warningCoordinates('95-00.00N 116-49.20E'), []);
  assert.deepEqual(warningCoordinates('12-05.40N 181-00.00E'), []);
  assert.deepEqual(warningCoordinates(''), []);
  assert.deepEqual(warningCoordinates(null), []);
  assert.deepEqual(warningCoordinates(undefined), []);
});

test('a date-time group is read as UTC', () => {
  assert.equal(parseDtg('181545Z DEC 26'), Date.UTC(2026, 11, 18, 15, 45));
  assert.equal(parseDtg('010000Z JAN 27'), Date.UTC(2027, 0, 1, 0, 0));
  assert.equal(parseDtg('290759Z FEB 28'), Date.UTC(2028, 1, 29, 7, 59));
  assert.equal(
    parseDtg('2. CANCEL THIS MSG 210540Z DEC 26.'),
    Date.UTC(2026, 11, 21, 5, 40),
  );
  const months = 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ');
  assert.deepEqual(
    months.map((month) =>
      new Date(parseDtg(`151200Z ${month} 26`)).getUTCMonth(),
    ),
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  );

  assert.equal(parseDtg('181545Z XXX 26'), null);
  assert.equal(parseDtg('181545Z dec 26'), null);
  assert.equal(parseDtg('181545 DEC 26'), null);
  assert.equal(parseDtg('18 DEC 2026'), null);
  assert.equal(parseDtg(''), null);
  assert.equal(parseDtg(null), null);
});

test('a warning is classified by what it warns of', () => {
  const cases = [
    ['HAZARDOUS OPERATIONS, ROCKET LAUNCHING', 'operations'],
    ['MISSILE FIRING', 'operations'],
    ['GUNNERY EXERCISES', 'operations'],
    ['SPACE DEBRIS', 'operations'],
    ['PIRACY REPORTED', 'security'],
    ['ARMED ROBBERY', 'security'],
    ['SUSPICIOUS APPROACH', 'security'],
    ['VESSEL HIJACKED', 'security'],
    ['VESSEL BOARDED', 'security'],
    ['VESSEL ATTACKED', 'security'],
    ['DERELICT VESSEL', 'drifting'],
    ['CONTAINERS ADRIFT', 'drifting'],
    ['PARTIALLY SUBMERGED OBJECT AFLOAT', 'drifting'],
    ['VESSEL CAPSIZED', 'drifting'],
    ['VESSEL SUNK', 'drifting'],
    ['DANGEROUS WRECK', 'drifting'],
    ['VESSEL OVERDUE', 'drifting'],
    ['PERSON MISSING', 'drifting'],
    ['ICEBERG SIGHTED', 'ice'],
    ['ICE EDGE', 'ice'],
    ['CABLE OPERATIONS', 'works'],
    ['PIPELINE LAYING', 'works'],
    ['SURVEY OPERATIONS', 'works'],
    ['SEISMIC OPERATIONS', 'works'],
    ['DRILLING RIG ESTABLISHED', 'works'],
    ['UNDERWATER OPERATIONS', 'works'],
    ['DREDGING', 'works'],
    ['SCIENTIFIC MOORINGS', 'works'],
    ['LIGHTHOUSE UNLIT', 'navaid'],
    ['BEACON OFF STATION', 'navaid'],
    ['RACON INOPERATIVE', 'navaid'],
    ['DSC AND HF SERVICES UNRELIABLE', 'navaid'],
    ['LIGHT EXTINGUISHED', 'navaid'],
    ['BUOY ESTABLISHED', 'navaid'],
    ['DGPS OUTAGE', 'navaid'],
    ['GPS INTERFERENCE', 'navaid'],
    ['SALVAGE OPERATIONS IN PROGRESS', 'other'],
    ['SERVICES RESTORED', 'other'],
    ['', 'other'],
  ];

  assert.deepEqual(
    cases.map(([text]) => [text, warningKind(text)]),
    cases,
  );
});

test('the more urgent reading wins when a warning names several things', () => {
  assert.equal(warningKind('ROCKET DEBRIS NEAR CABLE SHIP'), 'operations');
  assert.equal(warningKind('ARMED PERSONS IN SKIFF ADRIFT'), 'security');
  assert.equal(warningKind('BUOY ADRIFT'), 'drifting');
  assert.equal(warningKind('ICEBERG NEAR CABLE ROUTE'), 'ice');
  assert.equal(warningKind('CABLE BUOY UNLIT'), 'works');
});

test('a vessel that sank is a wreck hazard', () => {
  assert.equal(
    warningKind('M/V TEST TRADER SANK IN 17-18.80N 073-08.73E.'),
    'drifting',
  );
});

// ── Navigational warnings: the memorandum ─────────────────────────────────

const preamble = (series) =>
  `\n${series} IN FORCE AS OF 181905Z DEC.\n\nThe In-Force Navigational Warnings obtained via this\nservice are provided as a supplement to approved\nbroadcast services.\n\n`;
const memo = (series, ...messages) =>
  `${preamble(series)}${messages.map((lines) => lines.join('\n')).join('\n\n')}\n\n`;

const IN_FORCE_LIST = [
  '181544Z DEC 26',
  'HYDROPAC 3770/26.',
  '1. HYDROPAC WARNINGS IN FORCE AS OF 181544Z DEC. ',
  '   ALL THE INFORCE WARNINGS ARE LISTED HERE.',
  '   3768/2026, 3761/2026, 3755/2026.',
  '2. THE COMPLETE TEXT OF ALL IN-FORCE HYDROPAC',
  '   BROADCAST WARNINGS ARE AVAILABLE ON THE NGA',
  '   MARITIME SAFETY INFORMATION WEBSITE.',
  // A position in the list is not a hazard.
  '3. COORDINATOR POSITION 01-00.00N 103-00.00E.',
  '4. CANCEL HYDROPAC 3764/26.',
];
const DEBRIS_AREA = [
  '181854Z DEC 26',
  'HYDROPAC 3768/26.',
  'SOUTH CHINA SEA.',
  'SULU SEA.',
  'PHILIPPINES.',
  '1. HAZARDOUS OPERATIONS, SPACE DEBRIS 202240Z   ',
  '   TO 210440Z IN AREA BOUND BY',
  '   12-00.00N 116-00.00E, 12-00.00N 118-00.00E,',
  '   10-00.00N 118-00.00E, 10-00.00N 116-00.00E.',
  '2. CANCEL THIS MSG 210540Z DEC 26.',
];
const UNLIT_LIGHT = [
  '142354Z DEC 26',
  'HYDROPAC 3761/26(71).',
  'MALACCA STRAIT.',
  'CHART 71242.',
  'PULAU PISANG LIGHT 01-28.00N 103-15.40E UNLIT.',
];
const CABLE_WORK = [
  '111412Z DEC 26',
  // Some id lines carry no full stop.
  'HYDROPAC 3755/26',
  'SINGAPORE STRAIT.',
  'CABLE OPERATIONS IN PROGRESS UNTIL FURTHER NOTICE',
  'BY M/V NORTH SEA TRADER ALONG TRACKLINE JOINING',
  '01-10-30N 103-40-00E, 01-12-00N 103-50-30E.',
];

test('an in-force memorandum is split into its warnings', () => {
  const features = parseNavWarnings(
    memo('HYDROPAC', IN_FORCE_LIST, DEBRIS_AREA, UNLIT_LIGHT, CABLE_WORK),
    'HYDROPAC',
  );

  assert.deepEqual(features, [
    {
      id: 'navwarn:HYDROPAC 3768/26',
      kind: 'operations',
      name: 'HYDROPAC 3768/26',
      // The middle of the area it bounds.
      lat: 11,
      lon: 117,
      geometry: {
        type: 'areas',
        rings: [
          [
            [116, 12],
            [118, 12],
            [118, 10],
            [116, 10],
          ],
        ],
      },
      time: Date.UTC(2026, 11, 18, 18, 54),
      url: 'https://msi.nga.mil/NavWarnings',
      props: {
        series: 'HYDROPAC',
        number: 'HYDROPAC 3768/26',
        region: 'SOUTH CHINA SEA. SULU SEA. PHILIPPINES',
        issued: Date.UTC(2026, 11, 18, 18, 54),
        cancels: Date.UTC(2026, 11, 21, 5, 40),
        text: '1. HAZARDOUS OPERATIONS, SPACE DEBRIS 202240Z TO 210440Z IN AREA BOUND BY 12-00.00N 116-00.00E, 12-00.00N 118-00.00E, 10-00.00N 118-00.00E, 10-00.00N 116-00.00E. 2. CANCEL THIS MSG 210540Z DEC 26.',
      },
    },
    {
      id: 'navwarn:HYDROPAC 3761/26',
      kind: 'navaid',
      name: 'HYDROPAC 3761/26',
      lat: 1.46667,
      lon: 103.25667,
      time: Date.UTC(2026, 11, 14, 23, 54),
      url: 'https://msi.nga.mil/NavWarnings',
      props: {
        series: 'HYDROPAC',
        number: 'HYDROPAC 3761/26',
        region: 'MALACCA STRAIT',
        issued: Date.UTC(2026, 11, 14, 23, 54),
        charts: '71',
        text: 'CHART 71242. PULAU PISANG LIGHT 01-28.00N 103-15.40E UNLIT.',
      },
    },
    {
      id: 'navwarn:HYDROPAC 3755/26',
      kind: 'works',
      name: 'HYDROPAC 3755/26',
      // Two positions are a line, placed at its middle.
      lat: 1.1875,
      lon: 103.75417,
      geometry: {
        type: 'lines',
        paths: [
          [
            [103.66667, 1.175],
            [103.84167, 1.2],
          ],
        ],
      },
      time: Date.UTC(2026, 11, 11, 14, 12),
      url: 'https://msi.nga.mil/NavWarnings',
      props: {
        series: 'HYDROPAC',
        number: 'HYDROPAC 3755/26',
        region: 'SINGAPORE STRAIT',
        issued: Date.UTC(2026, 11, 11, 14, 12),
        text: 'CABLE OPERATIONS IN PROGRESS UNTIL FURTHER NOTICE BY M/V NORTH SEA TRADER ALONG TRACKLINE JOINING 01-10-30N 103-40-00E, 01-12-00N 103-50-30E.',
      },
    },
  ]);
});

test('every series and line ending is read the same way', () => {
  const warning = (id) => [
    '181545Z DEC 26',
    id,
    'NORTH SEA.',
    'DERELICT VESSEL ADRIFT IN 56-30.00N 003-15.00E.',
  ];
  const ids = [
    'NAVAREA IV 2029/26.',
    // Trailing blanks after the full stop, as NAVAREA XII writes it.
    'NAVAREA XII 901/26.  ',
    'HYDROLANT 2552/26(GEN).',
    'HYDROPAC 3770/26',
    'HYDROARC 380/26.',
  ];
  const text = memo('MIXED', ...ids.map(warning));

  for (const raw of [text, text.replaceAll('\n', '\r\n')]) {
    const features = parseNavWarnings(raw, 'MIXED');

    assert.deepEqual(
      features.map((feature) => [
        feature.id,
        feature.kind,
        feature.props.region,
        feature.props.charts,
      ]),
      [
        ['navwarn:NAVAREA IV 2029/26', 'drifting', 'NORTH SEA', undefined],
        ['navwarn:NAVAREA XII 901/26', 'drifting', 'NORTH SEA', undefined],
        ['navwarn:HYDROLANT 2552/26', 'drifting', 'NORTH SEA', 'GEN'],
        ['navwarn:HYDROPAC 3770/26', 'drifting', 'NORTH SEA', undefined],
        ['navwarn:HYDROARC 380/26', 'drifting', 'NORTH SEA', undefined],
      ],
    );
    assert.deepEqual([features[0].lat, features[0].lon], [56.5, 3.25]);
    assert.equal('geometry' in features[0], false);
  }
});

test('messages that are not a placed warning are skipped', () => {
  const features = parseNavWarnings(
    memo(
      'HYDROARC',
      // A general advisory has no position.
      [
        '081727Z DEC 26',
        'HYDROARC 371/26.',
        'NGA MARITIME DISSEMINATION ADVISORY',
        '1. WEBSITE OUTAGES AFFECT NAVIGATIONAL WARNINGS,',
        '   PUBLICATIONS AND NAUTICAL PRODUCTS.',
        '2. CANCEL THIS MSG 310001Z DEC 26.',
      ],
      [
        '151805Z DEC 26',
        'HYDROARC 379/26',
        'BARENTS SEA.',
        'NORWAY.',
        'MOORING BUOY ESTABLISHED',
        'IN 69-44.50N 034-00.00E.',
      ],
      // A position that is not on the globe places nothing.
      [
        '151806Z DEC 26',
        'HYDROARC 378/26.',
        'BARENTS SEA.',
        'MOORING BUOY ESTABLISHED IN 99-44.50N 034-00.00E.',
      ],
    ),
    'HYDROARC',
  );

  assert.deepEqual(
    features.map((feature) => [feature.id, feature.props.region]),
    [['navwarn:HYDROARC 379/26', 'BARENTS SEA. NORWAY']],
  );
  assert.equal(features[0].kind, 'works');

  assert.deepEqual(parseNavWarnings('', 'HYDROARC'), []);
  assert.deepEqual(parseNavWarnings(null, 'HYDROARC'), []);
  assert.deepEqual(parseNavWarnings(preamble('HYDROARC'), 'HYDROARC'), []);
  assert.deepEqual(
    parseNavWarnings('<html>Site maintenance</html>', 'HYDROARC'),
    [],
  );
});

test('a long boundary is drawn from its first sixty positions', () => {
  const positions = Array.from({ length: 70 }, (_, index) => {
    const minutes = String(index % 60).padStart(2, '0');
    const degrees = String(10 + Math.floor(index / 60)).padStart(2, '0');
    // A zigzag, so no vertex is redundant.
    return `${index % 2 ? '20' : '21'}-00.00N 0${degrees}-${minutes}.00E`;
  });
  const [feature] = parseNavWarnings(
    memo('HYDROLANT', [
      '181545Z DEC 26',
      'HYDROLANT 2552/26.',
      'NORTH ATLANTIC.',
      'SURVEY OPERATIONS IN AREA BOUND BY',
      ...positions.map((position) => `${position},`),
    ]),
    'HYDROLANT',
  );

  assert.equal(feature.geometry.type, 'areas');
  assert.equal(feature.geometry.rings.length, 1);
  assert.equal(feature.geometry.rings[0].length, 60);
  assert.deepEqual(feature.geometry.rings[0][0], [10, 21]);
  assert.deepEqual(feature.geometry.rings[0][59], [10.98333, 20]);
});

test('an area too wide to draw is still placed', () => {
  const [feature] = parseNavWarnings(
    memo('HYDROPAC', [
      '181545Z DEC 26',
      'HYDROPAC 3771/26.',
      'INDIAN OCEAN.',
      'SPACE DEBRIS IN AREA BOUND BY',
      '10-00.00S 010-00.00W, 10-00.00S 165-00.00E,',
      '20-00.00S 085-00.00E.',
    ]),
    'HYDROPAC',
  );

  assert.equal('geometry' in feature, false);
  assert.deepEqual([feature.lat, feature.lon], [-13.33333, 80]);
});

test('long warning text is cut to fit a card', () => {
  const [feature] = parseNavWarnings(
    memo('HYDROPAC', [
      '181545Z DEC 26',
      'HYDROPAC 3772/26.',
      'SOUTH CHINA SEA.',
      'DRILLING RIG ESTABLISHED IN 10-00.00N 110-00.00E',
      ...Array.from(
        { length: 20 },
        () => 'WITH ANCHORS AND BUOYS EXTENDING 1500 METERS',
      ),
    ]),
    'HYDROPAC',
  );

  assert.equal(feature.props.text.length, 380);
  assert.ok(feature.props.text.endsWith('…'));
  assert.ok(feature.props.text.startsWith('DRILLING RIG ESTABLISHED IN'));
});

test('an older warning published in message form is still its own warning', () => {
  const features = parseNavWarnings(
    memo(
      'NAVAREA IV',
      [
        '011047Z AUG 22',
        'NAVAREA IV 748/22(24).',
        'CARIBBEAN SEA.',
        'ISLAND LIGHT 11-59.4N 068-38.6W UNLIT.',
      ],
      [
        'MSGID/GENADMIN/NGA NAVSAFETY//',
        'RMKS/',
        'NAVAREA IV 227/22(25).',
        'WESTERN NORTH ATLANTIC.',
        'CHART 25720.',
        'NORTH COAST LIGHT 19-48.2N 070-41.7W UNLIT.',
      ],
    ),
    'NAVAREA IV',
  );

  assert.deepEqual(
    features.map((feature) => feature.id),
    ['navwarn:NAVAREA IV 748/22', 'navwarn:NAVAREA IV 227/22'],
  );
  // The first light is a point at its own position, not one end of a line
  // drawn to the second.
  assert.deepEqual([features[0].lat, features[0].lon], [11.99, -68.64333]);
  assert.equal('geometry' in features[0], false);
  assert.doesNotMatch(features[0].props.text, /MSGID|NORTH COAST LIGHT/);
});

test('an area across the date line is placed where it is', () => {
  const [feature] = parseNavWarnings(
    memo('NAVAREA XII', [
      '122351Z DEC 26',
      'NAVAREA XII 890/26.',
      'NORTH PACIFIC.',
      '1. HAZARDOUS OPERATIONS, SPACE DEBRIS IN AREA BOUND BY',
      '   30-00.00N 178-00.00E, 30-00.00N 178-00.00W,',
      '   28-00.00N 178-00.00W, 28-00.00N 178-00.00E.',
    ]),
    'NAVAREA XII',
  );

  assert.equal(feature.lat, 29);
  assert.ok(Math.abs(feature.lon) >= 178, `placed at longitude ${feature.lon}`);
});

test('the wording of a warning is kept whole', () => {
  const [feature] = parseNavWarnings(
    memo('NAVAREA IV', [
      '142354Z DEC 26',
      'NAVAREA IV 2020/26.',
      'GULF OF MEXICO.',
      'CABLE OPERATIONS IN PROGRESS BY M/V NORTH SEA TRADER',
      'ALONG TRACKLINE JOINING',
      '27-55.00N 090-47.00W, 28-05.00N 091-46.00W.',
      'WIDE BERTH REQUESTED.',
    ]),
    'NAVAREA IV',
  );

  assert.equal(feature.props.region, 'GULF OF MEXICO');
  assert.equal(
    feature.props.text,
    'CABLE OPERATIONS IN PROGRESS BY M/V NORTH SEA TRADER ALONG TRACKLINE JOINING 27-55.00N 090-47.00W, 28-05.00N 091-46.00W. WIDE BERTH REQUESTED.',
  );
});

test('a trackline is drawn as a line, however many positions it joins', () => {
  const [feature] = parseNavWarnings(
    memo('NAVAREA IV', [
      '142354Z DEC 26',
      'NAVAREA IV 2020/26.',
      'GULF OF MEXICO.',
      'CABLE OPERATIONS IN PROGRESS ALONG TRACKLINE JOINING',
      '27-00.00N 090-00.00W, 28-00.00N 091-00.00W,',
      '28-00.00N 092-00.00W.',
    ]),
    'NAVAREA IV',
  );

  assert.deepEqual(feature.geometry, {
    type: 'lines',
    paths: [
      [
        [-90, 27],
        [-91, 28],
        [-92, 28],
      ],
    ],
  });
});

test('a warning with an area and a trackline is drawn with both', () => {
  const [feature, ...rest] = parseNavWarnings(
    memo('NAVAREA XII', [
      '142354Z DEC 26',
      'NAVAREA XII 880/26.',
      'EASTERN NORTH PACIFIC.',
      '1. SURVEY OPERATIONS IN PROGRESS:',
      'A. IN AREA BOUND BY',
      '   30-00.00N 120-00.00W, 31-00.00N 120-00.00W,',
      '   31-00.00N 121-00.00W.',
      'B. ALONG TRACKLINE JOINING',
      '   32-00.00N 121-00.00W, 33-00.00N 122-00.00W.',
    ]),
    'NAVAREA XII',
  );

  // One feature has one kind of shape, so the area is a closed line.
  assert.deepEqual(feature.geometry, {
    type: 'lines',
    paths: [
      [
        [-120, 30],
        [-120, 31],
        [-121, 31],
        [-120, 30],
      ],
      [
        [-121, 32],
        [-122, 33],
      ],
    ],
  });
  assert.deepEqual(rest, []);
});

test('each mark a warning lists is a place of its own, with the words about it', () => {
  const features = parseNavWarnings(
    memo('HYDROLANT', [
      '142354Z DEC 26',
      'HYDROLANT 1279/26.',
      'SOUTH ATLANTIC.',
      '1. ICEBERGS REPORTED IN:',
      '   A. A81, 62-24.00S 054-12.00W.',
      '   B. A84, 72-21.00S 108-36.00W.',
      '2. CANCEL HYDROLANT 1270/26.',
    ]),
    'HYDROLANT',
  );

  assert.deepEqual(
    features.map(({ id, name, kind, lat, lon, geometry, props }) => [
      id,
      name,
      kind,
      lat,
      lon,
      geometry,
      props.text,
    ]),
    [
      [
        'navwarn:HYDROLANT 1279/26',
        'HYDROLANT 1279/26 A',
        'ice',
        -62.4,
        -54.2,
        undefined,
        '1. ICEBERGS REPORTED IN: A. A81, 62-24.00S 054-12.00W.',
      ],
      [
        'navwarn:HYDROLANT 1279/26:2',
        'HYDROLANT 1279/26 B',
        'ice',
        -72.35,
        -108.6,
        undefined,
        '1. ICEBERGS REPORTED IN: B. A84, 72-21.00S 108-36.00W.',
      ],
    ],
  );
  assert.ok(
    features.every((feature) => feature.props.region === 'SOUTH ATLANTIC'),
  );
  // What a list of warnings puts the two back together by, and the part of
  // the message that is about one of them alone.
  assert.deepEqual(
    features.map(({ props }) => [props.number, props.mark]),
    [
      ['HYDROLANT 1279/26', 'A. A81, 62-24.00S 054-12.00W.'],
      ['HYDROLANT 1279/26', 'B. A84, 72-21.00S 108-36.00W.'],
    ],
  );
});

test('a mark listed beside an area is placed, and the area keeps the whole message', () => {
  const features = parseNavWarnings(
    memo('HYDROLANT', [
      '142354Z DEC 26',
      'HYDROLANT 2310/26.',
      'NORTH ATLANTIC.',
      'A. DEPTHS LESS THAN CHARTED IN AREA BOUND BY',
      '   01-00.00N 049-00.00W, 01-30.00N 049-00.00W,',
      '   01-30.00N 049-30.00W.',
      'B. SIX METER DEPTH REPORTED IN 01-12.00N 049-42.00W.',
    ]),
    'HYDROLANT',
  );

  assert.deepEqual(
    features.map((feature) => [
      feature.id,
      feature.name,
      feature.geometry?.type,
    ]),
    [
      ['navwarn:HYDROLANT 2310/26', 'HYDROLANT 2310/26', 'areas'],
      ['navwarn:HYDROLANT 2310/26:2', 'HYDROLANT 2310/26 B', undefined],
    ],
  );
  assert.match(features[0].props.text, /^A\. DEPTHS .* B\. SIX METER DEPTH/);
  assert.equal(features[0].props.mark, undefined);
  assert.deepEqual([features[1].lat, features[1].lon], [1.2, -49.7]);
  assert.equal(
    features[1].props.text,
    'B. SIX METER DEPTH REPORTED IN 01-12.00N 049-42.00W.',
  );
});

test('a long list is read past the letter Z, and a place name is not a label', () => {
  const labels = ['Y', 'Z', 'AA', 'AZ', 'AAA', 'AAZ', 'AAAA', 'AAAO'];
  const units = parseNavWarnings(
    memo('NAVAREA IV', [
      '091530Z DEC 26',
      'NAVAREA IV 1198/26.',
      '1. MOBILE OFFSHORE DRILLING UNITS POSITIONS:',
      ...labels.map(
        (label, index) =>
          `   ${label}. UNIT ${index} 2${index}-00.0N 090-00.0W.`,
      ),
    ]),
    'NAVAREA IV',
  );
  assert.deepEqual(
    units.map((feature) => feature.name),
    labels.map((label) => `NAVAREA IV 1198/26 ${label}`),
  );
  assert.equal(new Set(units.map((feature) => feature.id)).size, labels.length);

  const [light, ...rest] = parseNavWarnings(
    memo('NAVAREA IV', [
      '091530Z DEC 26',
      'NAVAREA IV 1150/26.',
      'GULF OF ST LAWRENCE.',
      'ST. PIERRE LIGHT 46-46.0N 056-10.0W UNLIT.',
    ]),
    'NAVAREA IV',
  );
  assert.equal(light.name, 'NAVAREA IV 1150/26');
  assert.equal(light.props.text, 'ST. PIERRE LIGHT 46-46.0N 056-10.0W UNLIT.');
  assert.deepEqual(rest, []);
});

test('a mistyped date still opens its warning, undated', () => {
  const features = parseNavWarnings(
    memo('HYDROPAC', adrift('HYDROPAC 3768/26.', '01-00.00N 103-00.00E'), [
      '1815450Z DEC 26',
      'HYDROPAC 3769/26.',
      'SOUTH CHINA SEA.',
      'DERELICT VESSEL ADRIFT IN 12-00.00N 116-00.00E.',
    ]),
    'HYDROPAC',
  );

  assert.deepEqual(
    features.map((feature) => [feature.id, feature.lat, feature.time]),
    [
      ['navwarn:HYDROPAC 3768/26', 1, Date.UTC(2026, 11, 18, 15, 45)],
      ['navwarn:HYDROPAC 3769/26', 12, undefined],
    ],
  );
});

test('lettered areas of one warning are drawn as separate areas', () => {
  const [feature] = parseNavWarnings(
    memo('HYDROPAC', [
      '181854Z DEC 26',
      'HYDROPAC 3768/26.',
      'SOUTH CHINA SEA.',
      '1. HAZARDOUS OPERATIONS, SPACE DEBRIS 202240Z',
      '   TO 210440Z IN AREAS BOUND BY:',
      'A. 12-00.00N 116-00.00E, 13-00.00N 116-00.00E,',
      '   13-00.00N 117-00.00E, 12-00.00N 117-00.00E.',
      'B. 07-00.00N 120-00.00E, 08-00.00N 120-00.00E,',
      '   08-00.00N 121-00.00E, 07-00.00N 121-00.00E.',
      '2. CANCEL THIS MSG 210540Z DEC 26.',
    ]),
    'HYDROPAC',
  );

  assert.equal(feature.geometry.type, 'areas');
  assert.deepEqual(
    feature.geometry.rings.map((ring) => ring.length),
    [4, 4],
  );
});

// ── Navigational warnings: the dataset ────────────────────────────────────

const MEMOS = 'https://msi.nga.mil/apology_objects';
const adrift = (id, position) => [
  '181545Z DEC 26',
  id,
  'NORTH SEA.',
  `DERELICT VESSEL ADRIFT IN ${position}.`,
];

test('all five in-force memoranda are read, each warning once', async () => {
  const caller = new AbortController();
  const { calls, fetchUpstream } = upstream({
    [`${MEMOS}/DailyMemIV.txt`]: memo(
      'NAVAREA IV',
      adrift('NAVAREA IV 2029/26.', '30-00.00N 060-00.00W'),
    ),
    [`${MEMOS}/DailyMemXII.txt`]: memo(
      'NAVAREA XII',
      adrift('NAVAREA XII 901/26.', '30-00.00N 140-00.00W'),
    ),
    [`${MEMOS}/DailyMemLAN.txt`]: memo(
      'HYDROLANT',
      adrift('HYDROLANT 2552/26.', '56-30.00N 003-15.00E'),
      // A NAVAREA warning repeated in the HYDROLANT file.
      adrift('NAVAREA IV 2029/26.', '30-00.00N 060-00.00W'),
    ),
    [`${MEMOS}/DailyMemPAC.txt`]: memo('HYDROPAC', IN_FORCE_LIST),
    [`${MEMOS}/DailyMemARC.txt`]: memo(
      'HYDROARC',
      adrift('HYDROARC 380/26.', '75-00.00N 030-00.00E'),
    ),
  });

  const { features, partial } = await navWarnings.load({
    fetchUpstream,
    signal: caller.signal,
  });

  assert.deepEqual(
    features.map((feature) => [feature.id, feature.props.series]),
    [
      ['navwarn:NAVAREA IV 2029/26', 'NAVAREA IV'],
      ['navwarn:NAVAREA XII 901/26', 'NAVAREA XII'],
      ['navwarn:HYDROLANT 2552/26', 'HYDROLANT'],
      ['navwarn:HYDROARC 380/26', 'HYDROARC'],
    ],
  );
  assert.equal(partial, false);
  assert.deepEqual(
    calls,
    ['IV', 'XII', 'LAN', 'PAC', 'ARC'].map((file) => ({
      url: `${MEMOS}/DailyMem${file}.txt`,
      options: { json: false, signal: caller.signal },
    })),
  );
});

test('missing memoranda are tolerated until none can be read', async () => {
  const one = upstream({
    [`${MEMOS}/DailyMemPAC.txt`]: memo('HYDROPAC', DEBRIS_AREA),
  });
  const { features, partial, keep } = await navWarnings.load(one);
  assert.deepEqual(
    features.map((feature) => feature.id),
    ['navwarn:HYDROPAC 3768/26'],
  );
  assert.equal(partial, true);
  assert.equal(keep({ props: { series: 'HYDROLANT' } }), true);
  assert.equal(keep({ props: { series: 'HYDROPAC' } }), false);
  assert.equal(one.calls.length, 5);

  await assert.rejects(
    navWarnings.load(
      upstream({
        [`${MEMOS}/DailyMemIV.txt`]: new Error('HTTP 503'),
        [`${MEMOS}/DailyMemXII.txt`]: new Error('HTTP 500'),
      }),
    ),
    // The first memorandum's failure is the one reported.
    { message: 'HTTP 503' },
  );
  // A file without one warning number in it is not a quiet sea.
  await assert.rejects(
    navWarnings.load(
      upstream({ [`${MEMOS}/DailyMemIV.txt`]: '<html>Back soon</html>' }),
    ),
    { message: 'NAVAREA IV answered without its data' },
  );
});

// ── Spill responses ───────────────────────────────────────────────────────

const SPILL_HEADER =
  'id,open_date,name,location,lat,lon,threat,tags,commodity,measure_skim,measure_shore,measure_bio,measure_disperse,measure_burn,max_ptl_release_gallons,posts,description';
/** The log as NOAA serves it: CRLF rows, quoted text. */
const spillCsv = (...rows) => `${[SPILL_HEADER, ...rows].join('\r\n')}\r\n`;
const spill = ({
  id = '11246',
  date = '2026-11-18',
  name = 'Tank Barge Grounding',
  lat = '28.5',
  lon = '-90.25',
  threat = 'Oil',
  commodity = '',
  gallons = '',
  description = 'A tank barge grounded offshore.',
} = {}) =>
  `${id},${date},"${name}","Gulf of Mexico, 20 miles offshore",${lat},${lon},${threat},,${commodity},,,,,,${gallons},0,"${description}"`;

test('a spill response is read from the incident log', () => {
  const features = spillIncidentFeatures(
    spillCsv(
      spill({
        commodity: 'diesel fuel',
        gallons: '25000',
        description:
          'On November 18, 2026, a tank barge grounded 20 miles offshore. The barge was carrying ""marine"" diesel, and a sheen was observed.',
      }),
    ),
    { sinceMs: 0 },
  );

  assert.deepEqual(features, [
    {
      id: 'incidentnews:11246',
      kind: 'oil',
      name: 'Tank Barge Grounding',
      lat: 28.5,
      lon: -90.25,
      time: Date.UTC(2026, 10, 18),
      url: 'https://incidentnews.noaa.gov/incident/11246',
      props: {
        threat: 'Oil',
        commodity: 'diesel fuel',
        location: 'Gulf of Mexico, 20 miles offshore',
        opened: Date.UTC(2026, 10, 18),
        maxReleaseGallons: 25000,
        summary:
          'On November 18, 2026, a tank barge grounded 20 miles offshore. The barge was carrying "marine" diesel, and a sheen was observed.',
      },
    },
  ]);
});

test('a spill is drawn by what threatens the water', () => {
  const cases = [
    ['Oil', 'oil'],
    ['Chemical', 'chemical'],
    ['Oil and Chemical', 'oil'],
    ['Other', 'other'],
    ['', 'other'],
  ];
  const features = spillIncidentFeatures(
    spillCsv(
      ...cases.map(([threat], index) =>
        spill({ id: String(100 + index), threat }),
      ),
    ),
    { sinceMs: 0 },
  );

  assert.deepEqual(
    features.map((feature) => [feature.props.threat ?? '', feature.kind]),
    cases,
  );
});

test('only recent spills with a position are kept', () => {
  const sinceMs = Date.UTC(2023, 11, 19);
  const features = spillIncidentFeatures(
    spillCsv(
      spill({ id: '1', date: '2023-12-19', name: 'On the cut-off day' }),
      spill({ id: '2', date: '2023-12-18', name: 'A day too old' }),
      spill({ id: '3', date: '', name: 'Undated' }),
      spill({ id: '4', date: '18/11/2026', name: 'Unreadable date' }),
      spill({ id: '5', lat: '', lon: '', name: 'No position' }),
      spill({ id: '6', lat: '128.5', name: 'Off the globe' }),
      spill({ id: '7', lat: 'n/a', lon: 'n/a', name: 'Unreadable position' }),
      // No release estimate, or none worth the name: left off the card.
      spill({ id: '8', gallons: '0', description: '' }),
      spill({ id: '9', gallons: '-5' }),
      // A reference that is not a record number has no page to link to.
      spill({ id: 'DRAFT-7' }),
    ),
    { sinceMs },
  );

  assert.deepEqual(
    features.map((feature) => feature.id),
    [
      'incidentnews:1',
      'incidentnews:8',
      'incidentnews:9',
      'incidentnews:DRAFT-7',
    ],
  );
  assert.equal(features[0].time, sinceMs);
  assert.deepEqual(features[1].props, {
    threat: 'Oil',
    location: 'Gulf of Mexico, 20 miles offshore',
    opened: Date.UTC(2026, 10, 18),
  });
  assert.equal('maxReleaseGallons' in features[2].props, false);
  assert.equal('url' in features[3], false);
  assert.equal(features[0].url, 'https://incidentnews.noaa.gov/incident/1');

  assert.deepEqual(spillIncidentFeatures('', { sinceMs: 0 }), []);
  assert.deepEqual(spillIncidentFeatures(SPILL_HEADER, { sinceMs: 0 }), []);
});

test('a long spill summary is cut to fit a card', () => {
  const [feature] = spillIncidentFeatures(
    spillCsv(
      spill({ description: 'The response continued for days. '.repeat(40) }),
    ),
    { sinceMs: 0 },
  );

  assert.equal(feature.props.summary.length, 360);
  assert.ok(feature.props.summary.endsWith('…'));
});

test('a spill row without an id is skipped', () => {
  const features = spillIncidentFeatures(
    spillCsv(spill({ id: '' }), spill({ id: '', name: 'Another' })),
    { sinceMs: 0 },
  );

  assert.deepEqual(features, []);
});

test('the incident log is read for the last three years', async () => {
  const caller = new AbortController();
  const { calls, fetchUpstream } = upstream({
    'https://incidentnews.noaa.gov/raw/incidents.csv': spillCsv(
      spill({ id: '1', date: '2026-11-18' }),
      // Three years of 365 days before noon on 18 December 2026.
      spill({ id: '2', date: '2023-12-20' }),
      spill({ id: '3', date: '2023-12-19' }),
      spill({ id: '4', date: '2019-05-01' }),
    ),
  });

  const features = await spillIncidents.load({
    fetchUpstream,
    now: () => NOW,
    signal: caller.signal,
  });

  assert.deepEqual(
    features.map((feature) => feature.id),
    ['incidentnews:1', 'incidentnews:2'],
  );
  assert.equal(NOW - 3 * 365 * DAY, Date.parse('2023-12-19T12:00:00Z'));
  assert.deepEqual(calls, [
    {
      url: 'https://incidentnews.noaa.gov/raw/incidents.csv',
      options: { json: false, signal: caller.signal, timeoutMs: 60_000 },
    },
  ]);

  await assert.rejects(
    spillIncidents.load({
      ...upstream({
        'https://incidentnews.noaa.gov/raw/incidents.csv': new Error(
          'HTTP 502',
        ),
      }),
      now: () => NOW,
    }),
    { message: 'HTTP 502' },
  );
  await assert.rejects(
    spillIncidents.load({
      ...upstream({
        'https://incidentnews.noaa.gov/raw/incidents.csv':
          '<html>Back soon</html>',
      }),
      now: () => NOW,
    }),
    { message: 'IncidentNews answered without its data' },
  );
});

// ── Dataset descriptors ───────────────────────────────────────────────────

test('hazard datasets refresh on the cadence of their feed', () => {
  assert.equal(tsunamiBulletins.id, 'tsunami-bulletins');
  assert.equal(tsunamiBulletins.refreshMs, 5 * 60_000);
  assert.equal(tsunamiBulletins.staleMaxMs, 6 * 60 * 60_000);
  // A bulletin on disk would be shown as news after a restart.
  assert.equal(tsunamiBulletins.persist, undefined);

  assert.equal(navWarnings.id, 'nga-nav-warnings');
  assert.equal(navWarnings.refreshMs, 60 * 60_000);
  assert.equal(navWarnings.staleMaxMs, 3 * DAY);
  assert.equal(navWarnings.persist, true);

  assert.equal(spillIncidents.id, 'noaa-spill-incidents');
  assert.equal(spillIncidents.refreshMs, 6 * 60 * 60_000);
  assert.equal(spillIncidents.staleMaxMs, 30 * DAY);
  assert.equal(spillIncidents.persist, true);

  for (const dataset of [tsunamiBulletins, navWarnings, spillIncidents]) {
    assert.equal(dataset.query, undefined, dataset.id);
    assert.ok(dataset.attribution, dataset.id);
  }
});
