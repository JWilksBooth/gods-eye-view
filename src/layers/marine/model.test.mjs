import assert from 'node:assert/strict';
import test from 'node:test';
import { seaLayerById } from './catalog.js';
import {
  compassBearing,
  featureDetailLines,
  featureKindStyle,
  featureLabel,
  featurePriority,
  formatFieldValue,
  mapMarineAnalystRecord,
  wrapCardLine,
} from './model.js';

const NOW = Date.parse('2026-11-02T12:00:00Z');

/** A small descriptor with every kind of field a card can show. */
const DESCRIPTOR = Object.freeze({
  id: 'sea-fixture',
  source: 'Fixture Hydrographic Office',
  kinds: {
    light: { label: 'Light', color: '#fde047', size: 6, priority: 5 },
    buoy: { label: 'Buoy', color: '#f87171', size: 4, priority: 2 },
    other: { label: 'Other aid', color: '#6b7785', size: 4 },
  },
  fields: [
    { key: '@time', label: 'Observed', format: 'ago' },
    {
      key: 'waveHeight',
      label: 'Waves',
      format: 'm',
      also: [
        { key: 'wavePeriod', format: 's' },
        { key: 'waveDir', format: 'bearing', label: 'from' },
      ],
    },
    { key: 'owner', label: 'Operated by' },
    { key: 'note' },
  ],
});

const feature = (overrides = {}) => ({
  id: 'fixture:1',
  kind: 'buoy',
  name: 'Solent Bank',
  lat: 50.77,
  lon: -1.3,
  time: NOW - 12 * 60_000,
  props: {},
  ...overrides,
});

test('nothing worth a line formats to null', () => {
  for (const format of [
    undefined,
    'm',
    'date',
    'ago',
    'yesno',
    'bearing',
    'id',
  ])
    for (const value of [null, undefined, ''])
      assert.equal(formatFieldValue(value, format), null, String(format));
});

test('plain values show as written and plain numbers to two decimals', () => {
  assert.equal(formatFieldValue('Tanker'), 'Tanker');
  assert.equal(formatFieldValue(' padded '), ' padded ');
  assert.equal(formatFieldValue(true), 'true');
  assert.equal(formatFieldValue(0), '0');
  assert.equal(formatFieldValue(12), '12');
  assert.equal(formatFieldValue(3.14159), '3.14');
  assert.equal(formatFieldValue(-0.006), '-0.01');
  assert.equal(formatFieldValue(-0.005), '0', 'never a negative zero');
  assert.equal(formatFieldValue(12345.678), '12345.68');
  // A format the table does not know is plain text or a plain number.
  assert.equal(formatFieldValue(3.14159, 'furlongs'), '3.14');
  assert.equal(formatFieldValue('seven', 'furlongs'), 'seven');
});

test('every unit puts its suffix after the number', () => {
  const suffixes = {
    m: ' m',
    km: ' km',
    km2: ' km²',
    kmh: ' km/h',
    nm: ' nm',
    ft: ' ft',
    kn: ' kn',
    mps: ' m/s',
    s: ' s',
    deg: '°',
    degC: ' °C',
    hPa: ' hPa',
    mw: ' MW',
    kv: ' kV',
    gbps: ' Gbps',
    psu: ' PSU',
    pct: '%',
    in: ' in',
    bbl: ' bbl',
    mm: ' mm',
  };
  for (const [format, suffix] of Object.entries(suffixes)) {
    assert.equal(formatFieldValue(7, format), `7${suffix}`, format);
    assert.equal(formatFieldValue(0, format), `0${suffix}`, `zero ${format}`);
  }
});

test('a measurement keeps fewer decimals as it grows', () => {
  assert.equal(formatFieldValue(2, 'm'), '2 m');
  assert.equal(formatFieldValue(2.349, 'm'), '2.35 m');
  assert.equal(formatFieldValue(9.999, 'm'), '10 m');
  assert.equal(formatFieldValue(12.34, 'm'), '12.3 m');
  assert.equal(formatFieldValue(99.96, 'm'), '100 m');
  assert.equal(formatFieldValue(123.4, 'm'), '123 m');
  assert.equal(formatFieldValue(1016.2, 'hPa'), '1016 hPa');
  assert.equal(formatFieldValue(-4321.6, 'm'), '-4322 m');
  assert.equal(formatFieldValue(-12.34, 'degC'), '-12.3 °C');
  assert.equal(formatFieldValue(45, 'deg'), '45°');
  assert.equal(formatFieldValue(12.5, 'pct'), '12.5%');
});

test('a wind stored in metres per second is shown in knots', () => {
  assert.equal(formatFieldValue(1, 'knFromMps'), '1.94 kn');
  assert.equal(formatFieldValue(12.4, 'knFromMps'), '24.1 kn');
  assert.equal(formatFieldValue(0, 'knFromMps'), '0 kn');
  assert.equal(formatFieldValue(0.5144, 'knFromMps'), '1 kn');
  assert.equal(formatFieldValue(60, 'knFromMps'), '117 kn');
  assert.equal(formatFieldValue(-3, 'knFromMps'), '-5.83 kn');
  // The digits follow the size of the converted value, not the stored one.
  assert.equal(formatFieldValue(5.2, 'knFromMps'), '10.1 kn');
  assert.equal(formatFieldValue(5.1, 'knFromMps'), '9.91 kn');
  // Only a number is converted.
  assert.equal(formatFieldValue('calm', 'knFromMps'), 'calm');
  assert.equal(formatFieldValue('12.4', 'knFromMps'), '12.4');
  assert.equal(formatFieldValue(Number.NaN, 'knFromMps'), 'NaN');
  for (const value of [null, undefined, ''])
    assert.equal(formatFieldValue(value, 'knFromMps'), null);
  // The supplied formatter is given the converted value.
  const calls = [];
  const formatNumber = (value, options) => {
    calls.push([value, options]);
    return 'N';
  };
  assert.equal(formatFieldValue(10, 'knFromMps', { formatNumber }), 'N kn');
  assert.equal(calls.length, 1);
  assert.ok(Math.abs(calls[0][0] - 19.4384) < 0.0001);
  assert.deepEqual(calls[0][1], { maximumFractionDigits: 1 });
});

test('a unit is only added to a real number', () => {
  assert.equal(formatFieldValue('12', 'm'), '12');
  assert.equal(formatFieldValue('about 40', 'm'), 'about 40');
  assert.equal(formatFieldValue(Number.NaN, 'm'), 'NaN');
  assert.equal(formatFieldValue(Number.POSITIVE_INFINITY, 'kn'), 'Infinity');
  assert.equal(formatFieldValue(true, 'm'), 'true');
});

test('numbers go through the supplied formatter with the digits chosen for their size', () => {
  const calls = [];
  const helpers = {
    formatNumber(value, options) {
      calls.push([value, options]);
      return `<${value}>`;
    },
  };
  assert.equal(formatFieldValue(1234.5, 'm', helpers), '<1234.5> m');
  assert.equal(formatFieldValue(12.345, 'kn', helpers), '<12.345> kn');
  assert.equal(formatFieldValue(1.2345, 'kn', helpers), '<1.2345> kn');
  assert.equal(formatFieldValue(1.2345, undefined, helpers), '<1.2345>');
  assert.deepEqual(calls, [
    [1234.5, { maximumFractionDigits: 0 }],
    [12.345, { maximumFractionDigits: 1 }],
    [1.2345, { maximumFractionDigits: 2 }],
    [1.2345, { maximumFractionDigits: 2 }],
  ]);
});

test('years and identifiers are never grouped or given decimals', () => {
  const helpers = { formatNumber: () => 'GROUPED' };
  assert.equal(formatFieldValue(1912, 'year', helpers), '1912');
  assert.equal(formatFieldValue('1912', 'year', helpers), '1912');
  assert.equal(formatFieldValue(1912.4, 'year', helpers), '1912');
  assert.equal(formatFieldValue('c. 1500', 'year', helpers), 'c. 1500');
  assert.equal(formatFieldValue(-480, 'year', helpers), '-480');
  assert.equal(formatFieldValue(367123450, 'id', helpers), '367123450');
  assert.equal(formatFieldValue('GBSOU', 'id', helpers), 'GBSOU');
  assert.equal(formatFieldValue('0042', 'id', helpers), '0042');
});

test('yes and no are read from booleans and the usual words', () => {
  for (const value of [true, 'Y', 'y', 'yes', 'YES', ' Yes ', 'true', '1', 1])
    assert.equal(formatFieldValue(value, 'yesno'), 'Yes', String(value));
  for (const value of [false, 'N', 'n', 'no', 'NO', ' no ', 'false', '0', 0])
    assert.equal(formatFieldValue(value, 'yesno'), 'No', String(value));
  assert.equal(formatFieldValue('Unknown', 'yesno'), 'Unknown');
  assert.equal(formatFieldValue(2, 'yesno'), '2');
  const t = (text) => `«${text}»`;
  assert.equal(formatFieldValue(true, 'yesno', { t }), '«Yes»');
  assert.equal(formatFieldValue('n', 'yesno', { t }), '«No»');
  assert.equal(
    formatFieldValue('Unknown', 'yesno', { t }),
    'Unknown',
    'a value that is neither is shown as given, untranslated',
  );
});

test('a date is UTC to the minute, from a time or from text', () => {
  assert.equal(formatFieldValue(NOW, 'date'), '2026-11-02 12:00Z');
  assert.equal(
    formatFieldValue('2026-03-09T04:05:59+02:00', 'date'),
    '2026-03-09 02:05Z',
  );
  assert.equal(formatFieldValue(0, 'date'), '1970-01-01 00:00Z');
  assert.equal(formatFieldValue('last Tuesday', 'date'), 'last Tuesday');
  assert.equal(formatFieldValue(Number.NaN, 'date'), 'NaN');
});

test('an age is relative when a formatter is supplied, a date otherwise', () => {
  const formatRelativeTime = (value, unit) => `${value} ${unit}`;
  const helpers = { formatRelativeTime, nowMs: NOW };
  const ago = (ms) => formatFieldValue(NOW - ms, 'ago', helpers);
  assert.equal(ago(12 * 60_000), '-12 minute');
  assert.equal(ago(59 * 60_000), '-59 minute');
  assert.equal(ago(60 * 60_000), '-1 hour');
  assert.equal(ago(47 * 3_600_000), '-47 hour');
  assert.equal(ago(48 * 3_600_000), '-2 day');
  assert.equal(ago(10 * 86_400_000), '-10 day');
  // A time ahead of the clock reads as the future, not as a negative age.
  assert.equal(ago(-30 * 60_000), '30 minute');
  assert.equal(ago(-5 * 3_600_000), '5 hour');
  assert.equal(
    formatFieldValue('2026-11-02T11:30:00Z', 'ago', helpers),
    '-30 minute',
  );
  assert.equal(formatFieldValue('soon', 'ago', helpers), 'soon');
  assert.equal(formatFieldValue(NOW, 'ago'), '2026-11-02 12:00Z');
  assert.equal(
    formatFieldValue(NOW, 'ago', { nowMs: NOW }),
    '2026-11-02 12:00Z',
    'no formatter, no relative time',
  );
});

test('a bearing is a 16-point compass word with its degrees', () => {
  assert.equal(compassBearing(0), 'N 0°');
  assert.equal(compassBearing(22.5), 'NNE 23°');
  assert.equal(compassBearing(45), 'NE 45°');
  assert.equal(compassBearing(90), 'E 90°');
  assert.equal(compassBearing(135), 'SE 135°');
  assert.equal(compassBearing(180), 'S 180°');
  assert.equal(compassBearing(225), 'SW 225°');
  assert.equal(compassBearing(270), 'W 270°');
  assert.equal(compassBearing(292.5), 'WNW 293°');
  assert.equal(compassBearing(337.5), 'NNW 338°');
  // Each point owns 22.5°, centred on it.
  assert.equal(compassBearing(11.2), 'N 11°');
  assert.equal(compassBearing(11.3), 'NNE 11°');
  assert.equal(compassBearing(348.7), 'NNW 349°');
  assert.equal(compassBearing(348.8), 'N 349°');
});

test('a bearing wraps into one turn and rejects what is not a number', () => {
  assert.equal(compassBearing(360), 'N 0°');
  assert.equal(compassBearing(405), 'NE 45°');
  assert.equal(compassBearing(-90), 'W 270°');
  assert.equal(compassBearing(-450), 'W 270°');
  for (const value of [Number.NaN, Number.POSITIVE_INFINITY, null, '225', {}])
    assert.equal(compassBearing(value), null, String(value));
  assert.equal(formatFieldValue(225, 'bearing'), 'SW 225°');
  assert.equal(formatFieldValue('variable', 'bearing'), 'variable');
  assert.equal(formatFieldValue(Number.NaN, 'bearing'), null);
});

test('a kind takes its own style, then the layer’s other, then a neutral one', () => {
  assert.equal(featureKindStyle(DESCRIPTOR, 'light'), DESCRIPTOR.kinds.light);
  assert.equal(featureKindStyle(DESCRIPTOR, 'wreck'), DESCRIPTOR.kinds.other);
  assert.equal(featureKindStyle(DESCRIPTOR, undefined), DESCRIPTOR.kinds.other);
  const strict = { kinds: { marina: { label: 'Marina', color: '#c59bff' } } };
  assert.deepEqual(featureKindStyle(strict, 'harbour'), {
    label: 'Other',
    color: '#9aa4ad',
    size: 7,
    priority: 0,
  });
  assert.ok(Object.isFrozen(featureKindStyle(strict, 'harbour')));
});

test('a feature is labelled with its name unless the layer says otherwise', () => {
  assert.equal(featureLabel(DESCRIPTOR, feature()), 'Solent Bank');
  assert.equal(featureLabel(DESCRIPTOR, feature({ name: null })), null);
  assert.equal(featureLabel(DESCRIPTOR, feature({ name: '' })), null);
  const waves = {
    ...DESCRIPTOR,
    labelOf: (record) =>
      Number.isFinite(record.props.waveHeight)
        ? `${record.props.waveHeight} m`
        : null,
  };
  assert.equal(
    featureLabel(waves, feature({ props: { waveHeight: 2.5 } })),
    '2.5 m',
  );
  assert.equal(
    featureLabel(waves, feature()),
    null,
    'a layer that declines to label a feature is not overruled by its name',
  );
  assert.equal(
    featureLabel({ ...DESCRIPTOR, labelOf: () => '' }, feature()),
    null,
  );
});

test('label priority is the layer’s own ranking when it gives a number', () => {
  const ranked = {
    ...DESCRIPTOR,
    priorityOf: (record) => record.props.berths,
  };
  assert.equal(
    featurePriority(ranked, feature({ props: { berths: 320 } })),
    320,
  );
  assert.equal(featurePriority(ranked, feature({ props: { berths: 0 } })), 0);
  assert.equal(
    featurePriority(ranked, feature({ props: { berths: '45' } })),
    45,
  );
  // No number: the kind and the feature's recency decide.
  const fallback = featurePriority(
    ranked,
    feature({ kind: 'light', time: null }),
  );
  assert.equal(fallback, 5);
  assert.equal(
    featurePriority(
      { ...DESCRIPTOR, priorityOf: () => Number.NaN },
      feature({ kind: 'light', time: null }),
    ),
    5,
  );
});

test('without a ranking the kind decides and recency breaks ties within it', () => {
  const undated = (kind) =>
    featurePriority(DESCRIPTOR, feature({ kind, time: null }));
  assert.equal(undated('light'), 5);
  assert.equal(undated('buoy'), 2);
  assert.equal(undated('other'), 0, 'a kind without a priority counts as 0');
  assert.equal(undated('wreck'), 0, 'an unknown kind ranks as other');
  const older = featurePriority(
    DESCRIPTOR,
    feature({ time: NOW - 86_400_000 }),
  );
  const newer = featurePriority(DESCRIPTOR, feature({ time: NOW }));
  assert.ok(newer > older);
  assert.ok(older > 2 && newer < 3, 'recency never outranks the next kind');
  assert.ok(
    featurePriority(DESCRIPTOR, feature({ time: 9e15 })) < 3,
    'even a time far in the future stays below the next kind',
  );
  assert.equal(featurePriority(DESCRIPTOR, feature({ time: Number.NaN })), 2);
});

test('a line that fits the card comes back as it is', () => {
  assert.deepEqual(wrapCardLine('Waves: 2 m'), ['Waves: 2 m']);
  assert.deepEqual(wrapCardLine(''), ['']);
  const full = 'x'.repeat(62);
  assert.deepEqual(wrapCardLine(full), [full], 'exactly the card width');
  assert.deepEqual(
    wrapCardLine('  spaced   out  '),
    ['  spaced   out  '],
    'a short line keeps its own spacing',
  );
  assert.deepEqual(wrapCardLine('sixteen letters!', 16), ['sixteen letters!']);
  // Anything else is shown as its text.
  assert.deepEqual(wrapCardLine(null), ['']);
  assert.deepEqual(wrapCardLine(undefined), ['']);
  assert.deepEqual(wrapCardLine(1912), ['1912']);
});

test('a long line is broken at spaces and its continuations are indented', () => {
  const text = 'the quick brown fox jumps over the lazy dog';
  // Sixteen wide: continuation lines have fourteen, plus their indent.
  assert.deepEqual(wrapCardLine(text, 16, 3), [
    'the quick brown',
    '  fox jumps over',
    '  the lazy dog',
  ]);
  assert.deepEqual(wrapCardLine(text, 20, 3), [
    'the quick brown fox',
    '  jumps over the',
    '  lazy dog',
  ]);
  // Runs of spaces, tabs and line breaks are all one break.
  assert.deepEqual(wrapCardLine('alpha    beta\n\tgamma', 10), [
    'alpha beta',
    '  gamma',
  ]);
  assert.deepEqual(wrapCardLine(`a${' '.repeat(70)}b`), ['a b']);
});

test('text that does not fit ends in an ellipsis on the last line kept', () => {
  const text = 'the quick brown fox jumps over the lazy dog';
  assert.deepEqual(wrapCardLine(text, 16, 2), [
    'the quick brown',
    '  fox jumps ov…',
  ]);
  assert.deepEqual(wrapCardLine(text, 16, 1), ['the quick brown…']);
  // Exactly as many lines as allowed: nothing was left out, so no ellipsis.
  assert.ok(wrapCardLine(text, 16, 3).every((line) => !line.endsWith('…')));
});

test('a single word too long for the card is cut with an ellipsis', () => {
  assert.deepEqual(wrapCardLine('supercalifragilistic', 10), ['supercali…']);
  assert.deepEqual(wrapCardLine('x'.repeat(63)), [`${'x'.repeat(61)}…`]);
  assert.deepEqual(wrapCardLine('see supercalifragilistic now', 10), [
    'see',
    '  superca…',
    '  now',
  ]);
});

test('a card line never grows wider than the card, however long the text', () => {
  const warning =
    'Gale warning in effect from Tuesday evening through late Wednesday night for the coastal waters from the Solent to the Dover Strait: southwest winds 35 to 45 knots with gusts to 55 knots, seas 4 to 6 metres, visibility poor in rain and spray. Mariners without proper experience should seek safe harbour before conditions deteriorate.';
  for (const [width, maxLines] of [
    [62, 3],
    [40, 3],
    [62, 5],
    [24, 2],
    [80, 1],
  ]) {
    const lines = wrapCardLine(warning, width, maxLines);
    assert.equal(lines.length, maxLines, `${width}×${maxLines}`);
    for (const [index, line] of lines.entries()) {
      assert.ok(line.length <= width, `${width}×${maxLines}: ${line}`);
      assert.equal(line.startsWith('  '), index > 0, line);
      assert.equal(line.endsWith('…'), index === maxLines - 1, line);
      assert.equal(line.trimEnd(), line, 'no trailing space');
    }
    // What is shown is the start of the text, word for word.
    const shown = lines
      .map((line) => line.trim())
      .join(' ')
      .replace(/…$/, '');
    assert.ok(warning.startsWith(shown), shown);
  }
  // By default: 62 characters, three lines.
  assert.deepEqual(wrapCardLine(warning), wrapCardLine(warning, 62, 3));
  // With room for all of it, nothing is lost and nothing is marked as cut.
  const whole = wrapCardLine(warning, 62, 12);
  assert.equal(whole.map((line) => line.trim()).join(' '), warning);
  assert.ok(whole.every((line) => !line.endsWith('…')));
});

test('a long field wraps on the card and each of its lines uses up the budget', () => {
  const notice = {
    source: 'Fixture Coast Guard',
    fields: [
      { key: 'note', label: 'Notice' },
      { key: 'waterway', label: 'Waterway' },
      { key: 'until', label: 'Until' },
    ],
  };
  const record = feature({
    props: {
      note: 'Dredging in progress between buoys 4 and 12 of the main ship channel; vessels pass at slow speed and keep clear of the floating pipeline.',
      waterway: 'San Francisco Bay',
      until: 'further notice',
    },
  });
  assert.deepEqual(featureDetailLines(notice, record), [
    'Notice: Dredging in progress between buoys 4 and 12 of the',
    '  main ship channel; vessels pass at slow speed and keep clear',
    '  of the floating pipeline.',
    'Waterway: San Francisco Bay',
    'Until: further notice',
    'Fixture Coast Guard · 50.7700, -1.3000',
  ]);
  // Four lines: the three of the notice and one more field.
  assert.deepEqual(featureDetailLines({ ...notice, maxCardLines: 4 }, record), [
    'Notice: Dredging in progress between buoys 4 and 12 of the',
    '  main ship channel; vessels pass at slow speed and keep clear',
    '  of the floating pipeline.',
    'Waterway: San Francisco Bay',
    'Fixture Coast Guard · 50.7700, -1.3000',
  ]);
  // The source line is added after the budget is spent, never instead of it.
  assert.equal(
    featureDetailLines({ ...notice, maxCardLines: 1 }, record).length,
    2,
  );
});

test('a field never takes more than three lines of the card', () => {
  const note = Array.from({ length: 80 }, (_, index) => `word${index}`).join(
    ' ',
  );
  const lines = featureDetailLines(
    {
      fields: [
        { key: 'note', label: 'Notice' },
        { key: 'until', label: 'Until' },
      ],
    },
    feature({ props: { note, until: 'further notice' } }),
  );
  assert.equal(lines.length, 5);
  assert.ok(lines[0].startsWith('Notice: word0 word1 '));
  assert.ok(lines[1].startsWith('  word'));
  assert.ok(lines[2].startsWith('  word') && lines[2].endsWith('…'));
  assert.equal(lines[3], 'Until: further notice');
  for (const line of lines) assert.ok(line.length <= 62, line);
});

test('a wrapped field the budget cuts short says that there was more', () => {
  const lines = featureDetailLines(
    {
      maxCardLines: 2,
      fields: [{ key: 'note', label: 'Notice' }],
    },
    feature({
      props: {
        note: 'Dredging in progress between buoys 4 and 12 of the main ship channel; vessels pass at slow speed and keep clear of the floating pipeline.',
      },
    }),
  );
  assert.equal(lines.length, 3, 'two lines of the notice and the position');
  assert.ok(lines[1].endsWith('…'), lines[1]);
});

test('a card lists the fields a feature has, then where it is', () => {
  const lines = featureDetailLines(
    DESCRIPTOR,
    feature({
      props: { waveHeight: 2, owner: 'Harbour board', note: 'Lit at night' },
    }),
  );
  assert.deepEqual(lines, [
    'Observed: 2026-11-02 11:48Z',
    'Waves: 2 m',
    'Operated by: Harbour board',
    'Lit at night',
    'Fixture Hydrographic Office · 50.7700, -1.3000',
  ]);
});

test('companion values share their field’s line', () => {
  const lines = featureDetailLines(
    DESCRIPTOR,
    feature({
      time: null,
      props: { waveHeight: 2, wavePeriod: 9, waveDir: 225 },
    }),
  );
  assert.equal(lines[0], 'Waves: 2 m · 9 s · from SW 225°');
  assert.equal(lines.length, 2);
  // A missing companion leaves no gap; a missing lead leaves no line.
  assert.equal(
    featureDetailLines(
      DESCRIPTOR,
      feature({ time: null, props: { waveHeight: 2, waveDir: 225 } }),
    )[0],
    'Waves: 2 m · from SW 225°',
  );
  assert.deepEqual(
    featureDetailLines(
      DESCRIPTOR,
      feature({ time: null, props: { wavePeriod: 9, waveDir: 225 } }),
    ),
    ['Fixture Hydrographic Office · 50.7700, -1.3000'],
  );
});

test('the catalog’s buoy card reads as the layer shows it', () => {
  const buoys = seaLayerById('sea-buoys');
  const lines = featureDetailLines(
    buoys,
    {
      id: 'buoy:sf-bar',
      kind: 'buoy',
      name: 'San Francisco Bar',
      lat: 37.7545,
      lon: -122.839,
      time: NOW - 12 * 60_000,
      props: {
        waveHeight: 2,
        wavePeriod: 9,
        waveDir: 225,
        windSpeed: 7.2,
        windDir: 310,
        windGust: 9.5,
        pressure: 1016.2,
        airTemp: 13.4,
        waterTemp: 12.84,
        owner: 'NDBC',
      },
    },
    {
      nowMs: NOW,
      formatRelativeTime: (value, unit) => `${-value} ${unit}s ago`,
    },
  );
  assert.deepEqual(lines, [
    'Observed: 12 minutes ago',
    'Waves: 2 m · 9 s · from SW 225°',
    'Wind: 14 kn · from NW 310° · gusts 18.5 kn',
    'Pressure: 1016 hPa',
    'Air: 13.4 °C',
    'Water: 12.8 °C',
    'Operated by: NDBC',
    'NOAA NDBC · 37.7545, -122.8390',
  ]);
});

test('labels are translated, values and the source are not', () => {
  const t = (text) => text.toUpperCase();
  const lines = featureDetailLines(
    DESCRIPTOR,
    feature({
      time: null,
      props: { waveHeight: 2, waveDir: 225, owner: 'Harbour board' },
    }),
    { t },
  );
  assert.deepEqual(lines, [
    'WAVES: 2 m · FROM SW 225°',
    'OPERATED BY: Harbour board',
    'Fixture Hydrographic Office · 50.7700, -1.3000',
  ]);
});

test('a card stops at the layer’s line budget, nine unless it says otherwise', () => {
  const fields = Array.from({ length: 14 }, (_, index) => ({
    key: `f${index}`,
    label: `Field ${index}`,
  }));
  const props = Object.fromEntries(
    fields.map(({ key }, index) => [key, index]),
  );
  const record = feature({ props });
  const count = (descriptor) =>
    featureDetailLines({ ...descriptor, fields }, record).length;
  assert.equal(count({}), 10, 'nine fields and the position');
  assert.equal(count({ maxCardLines: 9 }), 10);
  assert.equal(count({ maxCardLines: 4 }), 5);
  assert.equal(count({ maxCardLines: 20 }), 15);
  const lines = featureDetailLines({ fields, maxCardLines: 2 }, record);
  assert.deepEqual(lines, ['Field 0: 0', 'Field 1: 1', '50.7700, -1.3000']);
  // Fields the feature lacks do not use up the budget.
  const sparse = feature({ props: { f3: 'kept', f13: 'also kept' } });
  assert.deepEqual(featureDetailLines({ fields, maxCardLines: 2 }, sparse), [
    'Field 3: kept',
    'Field 13: also kept',
    '50.7700, -1.3000',
  ]);
});

test('a feature with nothing to say still shows where it is', () => {
  assert.deepEqual(
    featureDetailLines({ fields: [] }, feature({ lat: -33.85, lon: 151.2 })),
    ['-33.8500, 151.2000'],
  );
  assert.deepEqual(
    featureDetailLines({ source: 'GEBCO' }, feature({ props: undefined })),
    ['GEBCO · 50.7700, -1.3000'],
  );
  assert.deepEqual(
    featureDetailLines(DESCRIPTOR, feature({ time: null, props: undefined })),
    ['Fixture Hydrographic Office · 50.7700, -1.3000'],
  );
});

test('a layer that merges feeds names the one a feature came from', () => {
  const merged = {
    ...DESCRIPTOR,
    sourceNames: {
      'north-sea-register': 'North Sea register',
      'world-list': 'World list',
    },
  };
  const sourceLine = (record) => featureDetailLines(merged, record).at(-1);
  assert.equal(
    sourceLine(feature({ dataset: 'north-sea-register' })),
    'North Sea register · 50.7700, -1.3000',
  );
  assert.equal(
    sourceLine(feature({ dataset: 'world-list' })),
    'World list · 50.7700, -1.3000',
  );
  // A feed the layer has no name for, or a feature that does not say where it
  // came from, falls back to the layer's own source.
  assert.equal(
    sourceLine(feature({ dataset: 'unlisted' })),
    'Fixture Hydrographic Office · 50.7700, -1.3000',
  );
  assert.equal(
    sourceLine(feature()),
    'Fixture Hydrographic Office · 50.7700, -1.3000',
  );
  assert.equal(
    featureDetailLines(
      { sourceNames: { 'world-list': 'World list' } },
      feature({ dataset: 'unlisted' }),
    ).at(-1),
    '50.7700, -1.3000',
    'no name and no layer source leaves the position alone',
  );
  // A layer without the table ignores a feature's dataset.
  assert.equal(
    featureDetailLines(DESCRIPTOR, feature({ dataset: 'world-list' })).at(-1),
    'Fixture Hydrographic Office · 50.7700, -1.3000',
  );
});

test('an analyst record is flat JSON with null for what is missing', () => {
  const record = mapMarineAnalystRecord(
    DESCRIPTOR,
    feature({ props: { waveHeight: 2, waveDir: 225, extra: 'not a field' } }),
  );
  assert.deepEqual(record, {
    id: 'fixture:1',
    layer: 'sea-fixture',
    kind: 'buoy',
    name: 'Solent Bank',
    lat: 50.77,
    lon: -1.3,
    timeMs: NOW - 12 * 60_000,
    waveHeight: 2,
    wavePeriod: null,
    waveDir: 225,
    owner: null,
    note: null,
  });
  assert.deepEqual(JSON.parse(JSON.stringify(record)), record);
  assert.ok(!Object.hasOwn(record, '@time'), 'the time is timeMs, once');
});

test('an analyst record survives a feature with no name, time or properties', () => {
  const record = mapMarineAnalystRecord(DESCRIPTOR, {
    id: 'fixture:2',
    kind: 'other',
    lat: 1.25,
    lon: 103.8,
  });
  assert.deepEqual(record, {
    id: 'fixture:2',
    layer: 'sea-fixture',
    kind: 'other',
    name: null,
    lat: 1.25,
    lon: 103.8,
    timeMs: null,
    waveHeight: null,
    wavePeriod: null,
    waveDir: null,
    owner: null,
    note: null,
  });
  assert.ok(Object.values(record).every((value) => value !== undefined));
  assert.deepEqual(
    mapMarineAnalystRecord({ id: 'sea-bare' }, feature({ time: 'soon' })),
    {
      id: 'fixture:1',
      layer: 'sea-bare',
      kind: 'buoy',
      name: 'Solent Bank',
      lat: 50.77,
      lon: -1.3,
      timeMs: null,
    },
  );
});
