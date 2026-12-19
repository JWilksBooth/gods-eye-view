import assert from 'node:assert/strict';
import test from 'node:test';
import { MARINE_USER_AGENT } from '../common.js';
import { createMarineStore } from '../store.js';
import {
  famousWreckFeatures,
  lighthouseFeatures,
  shippingLaneFeatures,
  shippingLanes,
  wikidataLighthouses,
  wikidataWrecks,
  wktPoint,
  wreckEra,
} from './reference.js';

const NOW = Date.UTC(2026, 11, 18, 12);
const SPARQL_ENDPOINT = 'https://query.wikidata.org/sparql';

/** Record every request and answer it with `answer`; an Error is thrown. */
function upstream(answer) {
  const calls = [];
  return {
    calls,
    fetchUpstream: async (url, options) => {
      calls.push({ url, options });
      const value = typeof answer === 'function' ? await answer(url) : answer;
      if (value instanceof Error) throw value;
      return value;
    },
  };
}

/** One SPARQL result row: every value arrives as `{type, value}` text. */
const row = (fields) =>
  Object.fromEntries(
    Object.entries(fields)
      .filter(([, value]) => value !== null && value !== undefined)
      .map(([name, value]) => [
        name,
        name === 'item' || name === 'article'
          ? { type: 'uri', value }
          : { type: 'literal', value: String(value) },
      ]),
  );
const results = (bindings) => ({
  head: { vars: ['item', 'itemLabel', 'coord'] },
  results: { bindings },
});
const entity = (id) => `http://www.wikidata.org/entity/${id}`;
const wkt = (lon, lat) => `Point(${lon} ${lat})`;
const ids = (features) => features.map((feature) => feature.id);

// The item numbers below are invented: they name no real Wikidata entry.

// ── Coordinates ───────────────────────────────────────────────────────────

test('a WKT point is read as longitude then latitude', () => {
  for (const [text, lon, lat] of [
    ['Point(-1.5917 50.6623)', -1.5917, 50.6623],
    ['Point(103.85 1.29)', 103.85, 1.29],
    ['POINT(43.25 -12.5)', 43.25, -12.5],
    ['point(2 54)', 2, 54],
    ['  Point(  -122.4222   37.8262  )  ', -122.4222, 37.8262],
    ['Point(0 0)', 0, 0],
    // Wikidata writes very small ordinates in scientific notation.
    ['Point(1e-7 2.5)', 1e-7, 2.5],
    ['Point(-1.5e-3 -2E-2)', -0.0015, -0.02],
  ])
    assert.deepEqual(wktPoint(text), { lon, lat }, text);
});

test('anything that is not one WKT point reads as no position', () => {
  for (const text of [
    null,
    undefined,
    '',
    '   ',
    'Point()',
    'Point(1)',
    'Point(1,2)',
    'Point(1 2 3)',
    'Point(east north)',
    'Point(1..5 2)',
    'Point(. .)',
    'Point(- -)',
    'LineString(1 2, 3 4)',
    'MultiPoint((1 2))',
    '1 2',
    // A position on another globe carries that globe's URI in front.
    '<http://www.wikidata.org/entity/Q405> Point(1 2)',
    'Point(1 2) trailing',
    42,
    {},
  ])
    assert.equal(wktPoint(text), null, String(text));
});

// ── Lighthouses ───────────────────────────────────────────────────────────

/** Lengths as Wikidata normalizes them: always metres. */
const feet = (count) => count * 0.3048;
const miles = (count) => count * 1852;

const NEEDLES = {
  item: entity('Q9000001'),
  itemLabel: 'Needles Lighthouse',
  coord: wkt(-1.5917, 50.6623),
  height: 31,
  focalHeight: 24,
  range: miles(17),
  inception: '1859-01-01T00:00:00Z',
  arlhs: 'ENG 083',
  nga: '114-0584',
  article: 'https://en.wikipedia.org/wiki/Needles_Lighthouse',
};
const lighthouse = (overrides) =>
  lighthouseFeatures([row({ ...NEEDLES, ...overrides })])[0];

test('a lighthouse row becomes a feature with its light and its tower', () => {
  assert.deepEqual(lighthouseFeatures([row(NEEDLES)]), [
    {
      id: 'wd:Q9000001',
      kind: 'major',
      name: 'Needles Lighthouse',
      lat: 50.6623,
      lon: -1.5917,
      url: 'https://en.wikipedia.org/wiki/Needles_Lighthouse',
      props: {
        rangeNm: 17,
        focalHeightM: 24,
        towerHeightM: 31,
        built: 1859,
        arlhs: 'ENG 083',
        ngaNumber: '114-0584',
      },
    },
  ]);

  // Most lighthouses have only a name and a place.
  assert.deepEqual(
    lighthouseFeatures([
      row({
        item: entity('Q9000002'),
        itemLabel: 'Hurst Point Lighthouse',
        coord: wkt(-1.550612345, 50.706987654),
      }),
    ]),
    [
      {
        id: 'wd:Q9000002',
        kind: 'lighthouse',
        name: 'Hurst Point Lighthouse',
        lat: 50.70699,
        lon: -1.55061,
        url: 'https://www.wikidata.org/wiki/Q9000002',
        props: {},
      },
    ],
  );
});

test("heights and ranges come out in the map's units, whatever they were entered in", () => {
  const of = (fields) => {
    const { towerHeightM, focalHeightM, rangeNm } = lighthouse(fields).props;
    return [towerHeightM, focalHeightM, rangeNm];
  };
  // Entered in feet and nautical miles; Wikidata rounds its conversions.
  assert.deepEqual(
    of({ height: '64.008', focalHeight: feet(187), range: miles(24) }),
    [64, 57, 24],
  );
  assert.deepEqual(
    of({ height: feet(150), focalHeight: feet(191) }),
    [45.7, 58.2, 17],
  );
  // A range entered in kilometres, and one light lists give to the tenth.
  assert.deepEqual(of({ range: 55_000 }), [31, 24, 29.7]);
  assert.deepEqual(of({ range: '10741.6' }), [31, 24, 5.8]);

  // Nothing is no height, and neither is a range of a few metres, which is a
  // number of miles entered as metres.
  const { props } = lighthouse({ height: 0, focalHeight: -3, range: 10 });
  for (const name of ['towerHeightM', 'focalHeightM', 'rangeNm'])
    assert.equal(name in props, false, name);
});

test('a light that reaches fifteen nautical miles is a major light', () => {
  const kindFor = (range) => lighthouse({ range }).kind;

  assert.equal(kindFor(miles(15)), 'major');
  assert.equal(kindFor('27780.0'), 'major');
  assert.equal(kindFor(miles(15.5)), 'major');
  assert.equal(kindFor(miles(26)), 'major');
  assert.equal(kindFor(miles(14.9)), 'lighthouse');
  assert.equal(kindFor(miles(1)), 'lighthouse');
  assert.equal(kindFor(0), 'lighthouse');
  // What is drawn agrees with the range the card shows.
  const nearly = lighthouse({ range: miles(14.96) });
  assert.deepEqual([nearly.kind, nearly.props.rangeNm], ['major', 15]);
  // A range nobody has recorded is not assumed to be a long one.
  assert.equal(kindFor(null), 'lighthouse');
  assert.equal(kindFor(''), 'lighthouse');
  assert.equal(kindFor('far'), 'lighthouse');
  assert.equal('rangeNm' in lighthouse({ range: 'far' }).props, false);
});

test('a lighthouse listed more than once is kept once, from its first row', () => {
  const features = lighthouseFeatures([
    row({ ...NEEDLES, height: 31, nga: '114-0584' }),
    // Two heights or two list numbers return one row each.
    row({ ...NEEDLES, height: 20, nga: '114-0999' }),
    row({
      item: entity('Q9000002'),
      itemLabel: 'Hurst Point Lighthouse',
      coord: wkt(-1.5506, 50.707),
    }),
    row({ ...NEEDLES, itemLabel: 'The Needles' }),
  ]);

  assert.deepEqual(ids(features), ['wd:Q9000001', 'wd:Q9000002']);
  assert.equal(features[0].name, 'Needles Lighthouse');
  assert.equal(features[0].props.towerHeightM, 31);
  assert.equal(features[0].props.ngaNumber, '114-0584');
});

test('a light with several ranges is known by the farthest, in any row order', () => {
  // White, red and green sectors, each on a row of its own.
  const sectors = [11, 15, 12.4].map((range) =>
    row({ ...NEEDLES, range: miles(range) }),
  );
  const dark = row({ ...NEEDLES, range: null });
  for (const rows of [
    sectors,
    [...sectors].reverse(),
    [dark, ...sectors],
    [...sectors, dark],
  ]) {
    const [light, ...others] = lighthouseFeatures(rows);
    assert.equal(others.length, 0);
    assert.deepEqual([light.kind, light.props.rangeNm], ['major', 15]);
  }
});

test('a row whose position cannot be read does not use up its lighthouse', () => {
  const features = lighthouseFeatures([
    row({ ...NEEDLES, coord: 'unknown' }),
    row({ ...NEEDLES, coord: wkt(-1.5917, 50.6623) }),
  ]);

  assert.deepEqual(ids(features), ['wd:Q9000001']);
  assert.deepEqual([features[0].lat, features[0].lon], [50.6623, -1.5917]);
});

test('lighthouses without an item, a name or a usable position are dropped', () => {
  for (const overrides of [
    { item: null },
    { item: '' },
    { item: 'http://www.wikidata.org/entity/P625' },
    { item: 'http://www.wikidata.org/entity/statement/Q9000001-abc' },
    { item: 'Q9000001 ' },
    // An unlabelled item comes back named by its own id.
    { itemLabel: 'Q9000001' },
    { itemLabel: null },
    { itemLabel: '' },
    { itemLabel: '   ' },
    { coord: null },
    { coord: 'Point(-1.5917)' },
    { coord: wkt(-1.5917, 95) },
    { coord: wkt(-1.5917, -90.5) },
  ])
    assert.deepEqual(
      lighthouseFeatures([row({ ...NEEDLES, ...overrides })]),
      [],
      JSON.stringify(overrides),
    );

  // A name that only looks like an id is still a name.
  assert.equal(lighthouse({ itemLabel: 'Q-ship Rock' }).name, 'Q-ship Rock');
  assert.equal(
    lighthouse({ itemLabel: ' Calshot  Spit light float ' }).name,
    'Calshot Spit light float',
  );
});

test('a lighthouse links to its English article, else to its Wikidata page', () => {
  const article = 'https://en.wikipedia.org/wiki/Needles_Lighthouse';
  const page = 'https://www.wikidata.org/wiki/Q9000001';

  assert.equal(lighthouse({ article }).url, article);
  for (const other of [
    null,
    '',
    'http://en.wikipedia.org/wiki/Needles_Lighthouse',
    '//en.wikipedia.org/wiki/Needles_Lighthouse',
    'javascript:alert(1)',
  ])
    assert.equal(lighthouse({ article: other }).url, page, String(other));
});

test('the year a lighthouse was built is read from its inception date', () => {
  const built = (inception) => lighthouse({ inception }).props.built;

  assert.equal(built('1859-01-01T00:00:00Z'), 1859);
  assert.equal(built('1906-07-04T00:00:00Z'), 1906);
  assert.equal(built('0050-01-01T00:00:00Z'), 50);
  // Before the common era.
  assert.equal(built('-0280-01-01T00:00:00Z'), -280);
  // "Unknown value" comes back as a blank node, not a date.
  for (const none of [null, '', 't1234567', 'nineteenth century'])
    assert.equal(built(none), undefined, String(none));
});

test('lighthouse readings are numbers, and blank ones are left out', () => {
  const { props } = lighthouse({
    height: '31.5',
    focalHeight: '',
    range: null,
    arlhs: '  ',
    nga: `114-${'0'.repeat(40)}`,
  });

  assert.deepEqual(Object.keys(props).sort(), [
    'built',
    'ngaNumber',
    'towerHeightM',
  ]);
  assert.equal(props.towerHeightM, 31.5);
  assert.equal(props.ngaNumber.length, 20);
});

test('anything that is not a list of result rows yields no lighthouses', () => {
  for (const bindings of [
    null,
    undefined,
    '',
    'timeout',
    42,
    {},
    results([row(NEEDLES)]),
    [null, undefined, 7, 'row', [], {}],
  ])
    assert.deepEqual(lighthouseFeatures(bindings), [], String(bindings));
});

/** `count` distinct, named, placed lighthouses along the Solent. */
const manyLighthouses = (count) =>
  Array.from({ length: count }, (_, index) =>
    row({
      item: entity(`Q${9_100_000 + index}`),
      itemLabel: `Solent light ${index + 1}`,
      coord: wkt(
        -1.6 + (index % 50) / 100,
        50.6 + Math.floor(index / 50) / 100,
      ),
    }),
  );

test('the lighthouse query is one line of SPARQL sent to the Wikidata endpoint', async () => {
  const caller = new AbortController();
  const { calls, fetchUpstream } = upstream(results(manyLighthouses(500)));

  const features = await wikidataLighthouses.load({
    fetchUpstream,
    signal: caller.signal,
  });

  assert.equal(features.length, 500);
  assert.equal(calls.length, 1);
  const [{ url, options }] = calls;
  const parsed = new URL(url);
  assert.equal(`${parsed.origin}${parsed.pathname}`, SPARQL_ENDPOINT);
  assert.deepEqual([...parsed.searchParams.keys()], ['format', 'query']);
  assert.equal(parsed.searchParams.get('format'), 'json');
  const query = parsed.searchParams.get('query');
  assert.match(query, /^SELECT \?item \?itemLabel \?coord /);
  assert.match(query, /\}$/);
  // Folded to single spaces: the endpoint is given no line breaks.
  assert.doesNotMatch(query, /\s{2,}|[\r\n\t]/);
  // Every kind of lighthouse (and its subclasses), with a position.
  assert.ok(query.includes('?item wdt:P31/wdt:P279* wd:Q39715 ;'));
  assert.ok(query.includes('wdt:P625 ?coord'));
  // Heights and ranges by their normalized value, in metres; the plain one
  // is a number whose unit the answer does not say.
  for (const [property, name] of [
    ['P2048', 'height'],
    ['P2923', 'focalHeight'],
    ['P2929', 'range'],
  ]) {
    assert.ok(
      query.includes(
        `OPTIONAL { ?item p:${property} [ a wikibase:BestRank ; psn:${property}/wikibase:quantityAmount ?${name} ] }`,
      ),
      name,
    );
    assert.equal(query.includes(`wdt:${property}`), false, name);
  }
  assert.ok(query.includes('schema:isPartOf <https://en.wikipedia.org/>'));
  assert.ok(query.includes('wikibase:language "en,mul"'));
  // The query travels percent-encoded: nothing raw that a URL cannot hold,
  // and no second question mark from its variables.
  assert.doesNotMatch(url, /[\s{}"<>]/);
  assert.equal(url.split('?').length, 2);
  assert.ok(url.includes('wd%3AQ39715'));

  assert.deepEqual(Object.keys(options).sort(), [
    'headers',
    'signal',
    'timeoutMs',
  ]);
  assert.deepEqual(options.headers, {
    Accept: 'application/sparql-results+json',
  });
  assert.equal(options.signal, caller.signal);
  // The query walks the whole class tree: it is given a minute and a half.
  assert.equal(options.timeoutMs, 90_000);
});

test('fewer than five hundred lighthouses is a failed load, not the answer', async () => {
  const load = (bindings) =>
    wikidataLighthouses.load(upstream(results(bindings)));

  await assert.rejects(load(manyLighthouses(499)), {
    message: 'Wikidata lighthouses: too few',
  });
  await assert.rejects(load([]), { message: 'Wikidata lighthouses: too few' });
  assert.equal((await load(manyLighthouses(500))).length, 500);
  assert.equal((await load(manyLighthouses(501))).length, 501);

  // Rows are not lighthouses: repeats and unnamed items do not count.
  const [first, ...rest] = manyLighthouses(499);
  await assert.rejects(load([first, first, ...rest]), {
    message: 'Wikidata lighthouses: too few',
  });
  await assert.rejects(
    load([
      ...manyLighthouses(499),
      row({ item: entity('Q9999999'), coord: wkt(-1.3, 50.8) }),
    ]),
    { message: 'Wikidata lighthouses: too few' },
  );
});

test('a Wikidata answer with no result table is a failed load', async () => {
  for (const dataset of [wikidataLighthouses, wikidataWrecks]) {
    for (const payload of [
      null,
      undefined,
      '',
      {},
      { results: null },
      { results: {} },
      { results: { bindings: null } },
      { results: { bindings: { 0: row(NEEDLES) } } },
      { error: 'Query timeout limit reached' },
    ])
      await assert.rejects(
        dataset.load(upstream(payload)),
        { message: 'Wikidata: no result table' },
        `${dataset.id} ${JSON.stringify(payload)}`,
      );

    const limited = Object.assign(new Error('HTTP 429'), { status: 429 });
    await assert.rejects(
      dataset.load(upstream(limited)),
      (error) => error === limited,
    );
  }
});

// ── Shipwrecks ────────────────────────────────────────────────────────────

const COLLIER = {
  item: entity('Q9200001'),
  itemLabel: 'North Sea Collier',
  coord: wkt(2.5, 54.25),
  date: '1916-05-31T00:00:00Z',
  retired: '1920-01-01T00:00:00Z',
  ended: '1921-01-01T00:00:00Z',
  article: 'https://en.wikipedia.org/wiki/North_Sea_Collier',
  sitelinks: 12,
};
const wreck = (overrides) =>
  famousWreckFeatures([row({ ...COLLIER, ...overrides })])[0];

test('the year a ship was lost puts its wreck in an era', () => {
  for (const [year, era] of [
    [-300, 'ancient'],
    [0, 'ancient'],
    [1499, 'ancient'],
    [1500, 'sail'],
    [1628, 'sail'],
    [1849, 'sail'],
    [1850, 'steam'],
    [1913, 'steam'],
    [1914, 'ww1'],
    [1916, 'ww1'],
    [1918, 'ww1'],
    [1919, 'interwar'],
    [1938, 'interwar'],
    [1939, 'ww2'],
    [1945, 'ww2'],
    [1946, 'modern'],
    [2026, 'modern'],
    // No year, no era.
    [null, 'undated'],
    [undefined, 'undated'],
    [Number.NaN, 'undated'],
    [Number.POSITIVE_INFINITY, 'undated'],
  ])
    assert.equal(wreckEra(year), era, String(year));
});

test('a wreck row becomes a feature with the year it was lost and how well known it is', () => {
  assert.deepEqual(famousWreckFeatures([row(COLLIER)]), [
    {
      id: 'wd:Q9200001',
      kind: 'ww1',
      name: 'North Sea Collier',
      lat: 54.25,
      lon: 2.5,
      url: 'https://en.wikipedia.org/wiki/North_Sea_Collier',
      props: { lost: 1916, wikis: 12, source: 'Wikidata' },
    },
  ]);

  // The least a row can say.
  assert.deepEqual(
    famousWreckFeatures([
      row({
        item: entity('Q9200002'),
        itemLabel: 'Solent Trader',
        coord: wkt(-1.3, 50.75),
      }),
    ]),
    [
      {
        id: 'wd:Q9200002',
        kind: 'undated',
        name: 'Solent Trader',
        lat: 50.75,
        lon: -1.3,
        url: 'https://www.wikidata.org/wiki/Q9200002',
        props: { source: 'Wikidata' },
      },
    ],
  );
});

test('a wreck is dated by its wrecking, else by when the ship left service or ceased to exist', () => {
  const dated = (overrides) => {
    const { kind, props } = wreck(overrides);
    return [props.lost, kind];
  };

  assert.deepEqual(dated({}), [1916, 'ww1']);
  assert.deepEqual(dated({ date: null }), [1920, 'interwar']);
  assert.deepEqual(dated({ date: null, retired: null }), [1921, 'interwar']);
  assert.deepEqual(dated({ date: '', retired: '1941-12-10T00:00:00Z' }), [
    1941,
    'ww2',
  ]);
  assert.deepEqual(dated({ date: null, retired: null, ended: null }), [
    undefined,
    'undated',
  ]);
  assert.deepEqual(dated({ date: '-0050-01-01T00:00:00Z' }), [-50, 'ancient']);
  // "Unknown value" is a blank node: no year to read.
  assert.deepEqual(dated({ date: 't7654321' }), [undefined, 'undated']);
});

test('only a wreck of the satellite era carries a time', () => {
  const timeOf = (date) => wreck({ date }).time;

  assert.equal(timeOf('1987-03-06T00:00:00Z'), Date.UTC(1987, 2, 6));
  assert.equal(timeOf('2012-01-13T00:00:00Z'), Date.UTC(2012, 0, 13));
  assert.equal(timeOf('1970-06-01T00:00:00Z'), Date.UTC(1970, 5, 1));
  // Older wrecks are told by their year alone.
  assert.equal(timeOf('1969-12-31T00:00:00Z'), undefined);
  assert.equal(timeOf('1916-05-31T00:00:00Z'), undefined);
  assert.equal(timeOf('-0050-01-01T00:00:00Z'), undefined);
  assert.equal(
    wreck({ date: null, retired: null, ended: null }).time,
    undefined,
  );
  assert.equal(wreck({ date: '1987-03-06T00:00:00Z' }).props.lost, 1987);
});

test('a wreck listed more than once is kept once, from the row that has a date', () => {
  const features = famousWreckFeatures([
    // Undated first, dated later: the dated row stands.
    row({ ...COLLIER, date: null, retired: null, ended: null, sitelinks: 3 }),
    row({ ...COLLIER, date: '1916-05-31T00:00:00Z', sitelinks: 12 }),
    row({ ...COLLIER, date: '1917-01-01T00:00:00Z', sitelinks: 40 }),
    // Dated first: later rows change nothing.
    row({
      item: entity('Q9200002'),
      itemLabel: 'Solent Trader',
      coord: wkt(-1.3, 50.75),
      date: '1941-04-11T00:00:00Z',
      sitelinks: 5,
    }),
    row({
      item: entity('Q9200002'),
      itemLabel: 'Solent Trader',
      coord: wkt(-1.3, 50.75),
      date: '1942-01-01T00:00:00Z',
      sitelinks: 5,
    }),
    row({
      item: entity('Q9200002'),
      itemLabel: 'Solent Trader',
      coord: wkt(-1.3, 50.75),
      sitelinks: 5,
    }),
  ]);

  assert.deepEqual(
    features.map(({ id, props }) => [id, props.lost, props.wikis]),
    [
      ['wd:Q9200001', 1916, 12],
      ['wd:Q9200002', 1941, 5],
    ],
  );
});

test('wrecks come best known first', () => {
  const known = (number, sitelinks) =>
    row({
      item: entity(`Q93000${number}`),
      itemLabel: `Wreck ${number}`,
      coord: wkt(2 + number / 10, 54),
      sitelinks,
    });
  const features = famousWreckFeatures([
    known(1, 5),
    known(2, 160),
    known(3, null),
    known(4, 59),
    known(5, 59),
    known(6, 'many'),
    known(7, 1),
  ]);

  assert.deepEqual(ids(features), [
    'wd:Q930002',
    // Equally known wrecks keep the order they came in.
    'wd:Q930004',
    'wd:Q930005',
    'wd:Q930001',
    'wd:Q930007',
    // Uncounted wrecks come last.
    'wd:Q930003',
    'wd:Q930006',
  ]);
  assert.equal('wikis' in features.at(-1).props, false);
});

test('wrecks without an item, a name or a usable position are dropped', () => {
  for (const overrides of [
    { item: null },
    { item: 'http://www.wikidata.org/entity/L42' },
    { itemLabel: 'Q9200001' },
    { itemLabel: null },
    { itemLabel: '  ' },
    { coord: null },
    { coord: 'Point(2.5)' },
    { coord: wkt(2.5, 91) },
  ])
    assert.deepEqual(
      famousWreckFeatures([row({ ...COLLIER, ...overrides })]),
      [],
      JSON.stringify(overrides),
    );

  for (const bindings of [null, undefined, '', {}, results([row(COLLIER)])])
    assert.deepEqual(famousWreckFeatures(bindings), [], String(bindings));
  assert.deepEqual(famousWreckFeatures([null, 7, 'row', {}, []]), []);

  // An article that is not https falls back to the Wikidata page.
  assert.equal(
    wreck({ article: 'http://en.wikipedia.org/wiki/North_Sea_Collier' }).url,
    'https://www.wikidata.org/wiki/Q9200001',
  );
});

/** `count` distinct, named, placed wrecks across the North Sea. */
const manyWrecks = (count) =>
  Array.from({ length: count }, (_, index) =>
    row({
      item: entity(`Q${9_400_000 + index}`),
      itemLabel: `North Sea wreck ${index + 1}`,
      coord: wkt(2 + (index % 20) / 10, 54 + Math.floor(index / 20) / 10),
      sitelinks: 1 + (index % 7),
    }),
  );

test('the wreck query asks for shipwrecks and wrecked ships that have an article somewhere', async () => {
  const caller = new AbortController();
  const { calls, fetchUpstream } = upstream(results(manyWrecks(100)));

  const features = await wikidataWrecks.load({
    fetchUpstream,
    signal: caller.signal,
  });

  assert.equal(features.length, 100);
  assert.equal(calls.length, 1);
  const [{ url, options }] = calls;
  const parsed = new URL(url);
  assert.equal(`${parsed.origin}${parsed.pathname}`, SPARQL_ENDPOINT);
  assert.equal(parsed.searchParams.get('format'), 'json');
  const query = parsed.searchParams.get('query');
  assert.match(query, /^SELECT DISTINCT \?item \?itemLabel \?coord /);
  assert.doesNotMatch(query, /\s{2,}|[\r\n\t]/);
  // Items that are a shipwreck, or that have a shipwrecking among their events.
  assert.ok(query.includes('{ ?item wdt:P31 wd:Q852190 }'));
  assert.ok(query.includes('{ ?item wdt:P793 wd:Q906512 }'));
  assert.ok(query.includes('wikibase:sitelinks ?sitelinks'));
  assert.ok(query.includes('FILTER(?sitelinks > 0)'));
  // The operator travels encoded.
  assert.ok(url.includes('FILTER(%3Fsitelinks%20%3E%200)'));
  assert.deepEqual(options, {
    headers: { Accept: 'application/sparql-results+json' },
    signal: caller.signal,
    timeoutMs: 90_000,
  });
});

test('fewer than a hundred wrecks is a failed load, not the answer', async () => {
  const load = (bindings) => wikidataWrecks.load(upstream(results(bindings)));

  await assert.rejects(load(manyWrecks(99)), {
    message: 'Wikidata wrecks: too few',
  });
  await assert.rejects(load([]), { message: 'Wikidata wrecks: too few' });
  assert.equal((await load(manyWrecks(100))).length, 100);

  // A wreck's second row is not a second wreck.
  const [first, ...rest] = manyWrecks(99);
  await assert.rejects(load([first, first, ...rest]), {
    message: 'Wikidata wrecks: too few',
  });

  // The answer is ordered: the best known wreck leads.
  const [leading] = await load([
    ...manyWrecks(100),
    row({ ...COLLIER, sitelinks: 160 }),
  ]);
  assert.equal(leading.id, 'wd:Q9200001');
});

// ── Shipping lanes ────────────────────────────────────────────────────────

const collection = (features) => ({ type: 'FeatureCollection', features });
const lane = (Type, type, coordinates) => ({
  type: 'Feature',
  properties: Type === undefined ? {} : { Type },
  geometry: { type, coordinates },
});
/** A drawn lane without its label point, which must be one of its vertices. */
function labelledOnLine(feature) {
  const { lat, lon, ...rest } = feature;
  assert.ok(
    feature.geometry.paths
      .flat()
      .some((vertex) => vertex[0] === lon && vertex[1] === lat),
    `label point ${lat}, ${lon} is a vertex of the lane`,
  );
  return rest;
}

const SINGAPORE_STRAIT = [
  [103.6, 1.2],
  [103.8, 1.22],
  [104, 1.25],
];
const GULF_OF_ADEN = [
  [43.3, 12.6],
  [45, 12],
  [48.123456789, 12.987654321],
];
const SOLENT = [
  [-1.3, 50.75],
  [-1.1, 50.72],
];
const NORTH_SEA = [
  [2, 54],
  [3, 55],
  [4, 56],
];

test('each drawn segment of a lane becomes a feature of its rank', () => {
  const features = shippingLaneFeatures(
    collection([
      lane('Major', 'MultiLineString', [SINGAPORE_STRAIT, GULF_OF_ADEN]),
      lane('Middle', 'MultiLineString', [SOLENT]),
      lane('Minor', 'LineString', NORTH_SEA),
    ]),
  );

  assert.deepEqual(features.map(labelledOnLine), [
    {
      id: 'lane:major:0',
      kind: 'major',
      name: 'Major shipping lane',
      geometry: { type: 'lines', paths: [SINGAPORE_STRAIT] },
      props: { rank: 'Major' },
    },
    {
      id: 'lane:major:1',
      kind: 'major',
      name: 'Major shipping lane',
      geometry: {
        type: 'lines',
        paths: [
          [
            [43.3, 12.6],
            [45, 12],
            [48.12346, 12.98765],
          ],
        ],
      },
      props: { rank: 'Major' },
    },
    {
      id: 'lane:middle:0',
      kind: 'middle',
      name: 'Secondary shipping lane',
      geometry: { type: 'lines', paths: [SOLENT] },
      props: { rank: 'Middle' },
    },
    {
      id: 'lane:minor:0',
      kind: 'minor',
      name: 'Minor shipping lane',
      geometry: { type: 'lines', paths: [NORTH_SEA] },
      props: { rank: 'Minor' },
    },
  ]);
});

test('a lane is major or middle by the start of its type, and minor otherwise', () => {
  const ranked = (Type) => {
    const [feature] = shippingLaneFeatures(
      collection([lane(Type, 'LineString', NORTH_SEA)]),
    );
    return [feature.kind, feature.name, feature.props];
  };

  assert.deepEqual(ranked('Major'), [
    'major',
    'Major shipping lane',
    { rank: 'Major' },
  ]);
  assert.deepEqual(ranked('MAJOR ROUTE'), [
    'major',
    'Major shipping lane',
    { rank: 'MAJOR ROUTE' },
  ]);
  assert.deepEqual(ranked('middle'), [
    'middle',
    'Secondary shipping lane',
    { rank: 'middle' },
  ]);
  assert.deepEqual(ranked('Minor'), [
    'minor',
    'Minor shipping lane',
    { rank: 'Minor' },
  ]);
  assert.deepEqual(ranked('Coastal'), [
    'minor',
    'Minor shipping lane',
    { rank: 'Coastal' },
  ]);
  for (const none of [undefined, null, ''])
    assert.deepEqual(ranked(none), ['minor', 'Minor shipping lane', {}]);
});

test('a segment is numbered by its place in the file, so an undrawable one leaves a gap', () => {
  const features = shippingLaneFeatures(
    collection([
      lane('Major', 'MultiLineString', [
        SINGAPORE_STRAIT,
        // One vertex is not a line.
        [[104.5, 1.3]],
        [],
        // Nor are vertices that are off the globe.
        [
          [43.3, 95],
          [45, 96],
        ],
        GULF_OF_ADEN,
      ]),
    ]),
  );

  assert.deepEqual(ids(features), ['lane:major:0', 'lane:major:4']);
});

test('features that are not lines are ignored', () => {
  assert.deepEqual(
    ids(
      shippingLaneFeatures(
        collection([
          lane('Major', 'Point', [103.8, 1.22]),
          lane('Major', 'Polygon', [
            [...SINGAPORE_STRAIT, SINGAPORE_STRAIT[0]],
          ]),
          { type: 'Feature', properties: { Type: 'Major' }, geometry: null },
          { type: 'Feature', properties: { Type: 'Major' } },
          null,
          'row',
          lane('Middle', 'LineString', SOLENT),
        ]),
      ),
    ),
    ['lane:middle:0'],
  );

  for (const payload of [
    null,
    undefined,
    '',
    '404: Not Found',
    {},
    [],
    { features: null },
    { features: {} },
    { features: 'none' },
    collection([]),
  ])
    assert.deepEqual(shippingLaneFeatures(payload), [], String(payload));
});

test('a long segment is thinned to at most six hundred vertices, keeping both ends', () => {
  const long = Array.from({ length: 3001 }, (_, index) => [
    100 + index / 1000,
    1 + index / 10_000,
  ]);
  const [feature] = shippingLaneFeatures(
    collection([lane('Major', 'LineString', long)]),
  );
  const [path] = feature.geometry.paths;

  assert.equal(feature.geometry.paths.length, 1);
  assert.ok(path.length <= 600, `${path.length} vertices`);
  assert.ok(path.length >= 300, `${path.length} vertices`);
  assert.deepEqual(path[0], [100, 1]);
  assert.deepEqual(path.at(-1), [103, 1.3]);

  // A segment inside the budget is kept vertex for vertex.
  const short = long.slice(0, 600);
  const [whole] = shippingLaneFeatures(
    collection([lane('Major', 'LineString', short)]),
  );
  assert.equal(whole.geometry.paths[0].length, 600);
});

test('the lane file is read from its public repository', async () => {
  const caller = new AbortController();
  const { calls, fetchUpstream } = upstream(
    collection([
      lane('Major', 'MultiLineString', [SINGAPORE_STRAIT, GULF_OF_ADEN]),
      lane('Minor', 'MultiLineString', [NORTH_SEA]),
    ]),
  );

  const features = await shippingLanes.load({
    fetchUpstream,
    signal: caller.signal,
  });

  assert.deepEqual(ids(features), [
    'lane:major:0',
    'lane:major:1',
    'lane:minor:0',
  ]);
  assert.equal(calls.length, 1);
  const parsed = new URL(calls[0].url);
  assert.equal(parsed.protocol, 'https:');
  assert.equal(parsed.hostname, 'raw.githubusercontent.com');
  assert.match(
    parsed.pathname,
    /\/Shipping-Lanes\/main\/data\/Shipping_Lanes_v1\.geojson$/,
  );
  assert.equal(parsed.search, '');
  assert.deepEqual(Object.keys(calls[0].options).sort(), [
    'signal',
    'timeoutMs',
  ]);
  assert.equal(calls[0].options.signal, caller.signal);
  assert.equal(calls[0].options.timeoutMs, 60_000);
});

test('a lane file with nothing drawable in it is a failed load', async () => {
  for (const payload of [
    collection([]),
    collection([lane('Major', 'Point', [103.8, 1.22])]),
    {},
    null,
    '404: Not Found',
  ])
    await assert.rejects(
      shippingLanes.load(upstream(payload)),
      { message: 'Shipping lanes: no features' },
      JSON.stringify(payload),
    );

  const missing = Object.assign(new Error('HTTP 404'), { status: 404 });
  await assert.rejects(
    shippingLanes.load(upstream(missing)),
    (error) => error === missing,
  );
});

// ── Dataset descriptors ───────────────────────────────────────────────────

test('each reference dataset is a slow-changing whole-world answer kept on disk', () => {
  const datasets = [wikidataLighthouses, wikidataWrecks, shippingLanes];
  const DAY_MS = 24 * 60 * 60_000;

  assert.deepEqual(
    datasets.map((dataset) => [dataset.id, dataset.label]),
    [
      ['wikidata-lighthouses', 'Wikidata lighthouses'],
      ['wikidata-wrecks', 'Wikidata shipwrecks'],
      ['shipping-lanes', 'Global shipping lanes'],
    ],
  );
  for (const dataset of datasets) {
    assert.equal(typeof dataset.attribution, 'string', dataset.id);
    assert.ok(dataset.attribution.trim(), dataset.id);
    assert.ok(
      Number.isFinite(dataset.refreshMs) && dataset.refreshMs >= 7 * DAY_MS,
      dataset.id,
    );
    assert.ok(dataset.staleMaxMs > dataset.refreshMs, dataset.id);
    assert.equal(dataset.persist, true, dataset.id);
    assert.equal(dataset.query, undefined, dataset.id);
    assert.equal(dataset.enabled, undefined, dataset.id);
    assert.equal(typeof dataset.load, 'function', dataset.id);
  }
  // A disk copy of version 1 holds feet and kilometres among its metres and
  // miles, and would be served for another month.
  assert.equal(wikidataLighthouses.version, 2);
  assert.equal(wikidataLighthouses.attribution, 'Wikidata (CC0)');
  assert.equal(wikidataWrecks.attribution, 'Wikidata (CC0)');
  // The lanes are credited to their author, with the licence they carry.
  assert.match(
    shippingLanes.attribution,
    /\(2022\) Global Shipping Lanes \(CC BY 4\.0\)$/,
  );
});

test('through the store, Wikidata is asked as a named application for SPARQL results', async () => {
  const requests = [];
  let bindings = manyLighthouses(500);
  let clock = NOW;
  const store = createMarineStore({
    datasets: [wikidataLighthouses],
    persist: false,
    now: () => clock,
    warn: () => {},
    fetchImpl: async (url, options) => {
      requests.push({ url: new URL(url), options });
      return Response.json(results(bindings));
    },
  });

  const answer = await store.get('wikidata-lighthouses');
  assert.equal(answer.ok, true);
  assert.equal(answer.features.length, 500);
  assert.equal(answer.attribution, 'Wikidata (CC0)');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url.hostname, 'query.wikidata.org');
  // Wikidata asks automated clients to say who they are.
  assert.equal(requests[0].options.headers['User-Agent'], MARINE_USER_AGENT);
  assert.equal(
    requests[0].options.headers.Accept,
    'application/sparql-results+json',
  );
  assert.equal(requests[0].options.method, 'GET');

  // A view narrows the cached answer without asking again.
  const solent = await store.get(
    'wikidata-lighthouses',
    new URLSearchParams({ bbox: '-1.605,50.595,-1.555,50.605' }),
  );
  assert.equal(requests.length, 1);
  assert.deepEqual(ids(solent.features), [
    'wd:Q9100000',
    'wd:Q9100001',
    'wd:Q9100002',
    'wd:Q9100003',
    'wd:Q9100004',
  ]);

  // A thin answer a month later is a failure: the full one stays, marked stale.
  bindings = manyLighthouses(20);
  clock += wikidataLighthouses.refreshMs;
  const kept = await store.get('wikidata-lighthouses');
  assert.equal(requests.length, 2);
  assert.equal(kept.ok, false);
  assert.equal(kept.stale, true);
  assert.equal(kept.error, 'Wikidata lighthouses: too few');
  assert.equal(kept.features.length, 500);
});
