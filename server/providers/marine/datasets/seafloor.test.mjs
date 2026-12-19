import assert from 'node:assert/strict';
import test from 'node:test';
import {
  gazetteerFeature,
  seafloorKind,
  seafloorNames,
  wktCenter,
} from './seafloor.js';

const DAY = 24 * 60 * 60_000;

// ── Kinds ─────────────────────────────────────────────────────────────────

test('a generic term decides how an undersea feature is drawn', () => {
  const cases = [
    ['Seamount', 'seamount'],
    ['Seamounts', 'seamount'],
    ['Seamount Chain', 'seamount'],
    ['Guyot', 'seamount'],
    ['Knoll', 'seamount'],
    ['Hill', 'seamount'],
    ['Abyssal Hills', 'seamount'],
    ['Peak', 'seamount'],
    ['Pinnacle', 'seamount'],
    ['Tablemount', 'seamount'],
    ['Mound', 'seamount'],
    ['Caldera', 'seamount'],
    ['Mud Volcano', 'seamount'],
    ['Trench', 'trench'],
    ['Trough', 'trench'],
    ['Deep', 'trench'],
    ['Hole', 'trench'],
    ['Moat', 'trench'],
    ['Ridge', 'ridge'],
    ['Rise', 'ridge'],
    ['Spur', 'ridge'],
    ['Escarpment', 'ridge'],
    ['Sill', 'ridge'],
    ['Levee', 'ridge'],
    ['Fracture Zone', 'ridge'],
    ['Canyon', 'canyon'],
    ['Sea Channel', 'canyon'],
    ['Median Valley', 'canyon'],
    ['Gap', 'canyon'],
    ['Passage', 'canyon'],
    ['Saddle', 'canyon'],
    ['Basin', 'basin'],
    ['Abyssal Plain', 'basin'],
    ['Fan', 'basin'],
    ['Apron', 'basin'],
    ['Slope', 'basin'],
    ['Plateau', 'plateau'],
    ['Bank', 'plateau'],
    ['Shoal', 'plateau'],
    ['Reef', 'plateau'],
    ['Terrace', 'plateau'],
    ['Shelf', 'plateau'],
    ['Borderland', 'plateau'],
    ['Province', 'plateau'],
    ['Promontory', 'plateau'],
    // Terms the table does not know.
    ['Finger', 'other'],
    ['Salt Dome', 'other'],
    ['', 'other'],
  ];

  assert.deepEqual(
    cases.map(([term]) => [term, seafloorKind(term)]),
    cases,
  );
});

test('terms are read whatever their case, and a missing term is other', () => {
  assert.equal(seafloorKind('SEAMOUNT'), 'seamount');
  assert.equal(seafloorKind('fracture zone'), 'ridge');
  assert.equal(seafloorKind(null), 'other');
  assert.equal(seafloorKind(undefined), 'other');
  assert.equal(seafloorKind(42), 'other');
  // A term that could be read two ways takes the first reading in the table.
  assert.equal(seafloorKind('Seamount Province'), 'seamount');
});

// ── Where a name sits ─────────────────────────────────────────────────────

test('the centre of a geometry is the middle of its coordinates', () => {
  assert.deepEqual(wktCenter('POINT (58.98 15.16)'), {
    lon: 58.98,
    lat: 15.16,
  });
  assert.deepEqual(wktCenter('LINESTRING (10 20, 30 40)'), {
    lon: 20,
    lat: 30,
  });
  assert.deepEqual(
    wktCenter(
      'MULTILINESTRING ((-10.5 -20.25, -11.5 -21.75), (-12 -22, -14 -24))',
    ),
    { lon: -12, lat: -22 },
  );
  assert.deepEqual(
    wktCenter('GEOMETRYCOLLECTION (POINT (4 6), LINESTRING (4 7, 7 11))'),
    { lon: 5, lat: 8 },
  );
  // Heights are not positions.
  assert.deepEqual(wktCenter('LINESTRING Z (1 2 300, 3 4 500)'), {
    lon: 2,
    lat: 3,
  });

  // A ridge across the antimeridian is named on it, not in the Atlantic.
  assert.deepEqual(wktCenter('LINESTRING (178 -20, -178 -22)'), {
    lon: -180,
    lat: -21,
  });

  const center = wktCenter('POLYGON ((58 15, 60 15, 60 17, 58 17, 58 15))');
  assert.ok(center.lon > 58 && center.lon < 60, `lon ${center.lon}`);
  assert.ok(center.lat > 15 && center.lat < 17, `lat ${center.lat}`);
});

test('a geometry without coordinates has no centre', () => {
  for (const wkt of ['', null, undefined, 'POLYGON EMPTY', 'POINT (12)', 'n/a'])
    assert.equal(wktCenter(wkt), null, String(wkt));
});

// ── Gazetteer entries ─────────────────────────────────────────────────────

const entry = (overrides = {}) => ({
  featureId: '890429',
  featureStateId: '1',
  // The gazetteer pads some names with a leading space.
  name: ' Dogger',
  genericTerm: 'Bank',
  version: 1,
  approvalState: 'APPROVED',
  geometries: ['POLYGON ((1.5 54.2, 4.2 54.2, 4.2 55.6, 1.5 55.6, 1.5 54.2))'],
  singlePointLongitude: 2.77,
  singlePointLatitude: 54.72,
  discoveryYear: 1931,
  proposalYear: 1987,
  minDepth: 13,
  maxDepth: 37,
  totalRelief: 24,
  dimension: '260 km x 97 km',
  history:
    'A large sandbank in the central North Sea, long charted for its fisheries.',
  comments: null,
  timeLastUpdated: '2026-01-29T00:00:00Z',
  ...overrides,
});

test('a gazetteer entry becomes a named undersea feature', () => {
  assert.deepEqual(gazetteerFeature(entry()), {
    id: 'gebco:890429',
    kind: 'plateau',
    name: 'Dogger Bank',
    lat: 54.72,
    lon: 2.77,
    url: 'https://www.ngdc.noaa.gov/gazetteer/feature/890429',
    props: {
      feature: 'Bank',
      minDepth: 13,
      maxDepth: 37,
      relief: 24,
      size: '260 km x 97 km',
      discovered: 1931,
      named: 1987,
      history:
        'A large sandbank in the central North Sea, long charted for its fisheries.',
    },
  });
});

test('a year of zero is a year nobody entered', () => {
  const { props } = gazetteerFeature(
    entry({ discoveryYear: 0, proposalYear: 0, minDepth: 0 }),
  );
  assert.equal('discovered' in props, false);
  assert.equal('named' in props, false);
  // A bank can reach the surface.
  assert.equal(props.minDepth, 0);
});

test('an entry with little on record still shows its name and kind', () => {
  const bare = gazetteerFeature({
    featureId: 890430,
    name: 'Norwegian',
    genericTerm: 'Trench',
    geometries: [],
    singlePointLongitude: '4.5',
    singlePointLatitude: '58.25',
    minDepth: '250',
    maxDepth: null,
    dimension: '',
  });

  assert.deepEqual(bare, {
    id: 'gebco:890430',
    kind: 'trench',
    name: 'Norwegian Trench',
    lat: 58.25,
    lon: 4.5,
    url: 'https://www.ngdc.noaa.gov/gazetteer/feature/890430',
    props: { feature: 'Trench', minDepth: 250 },
  });

  // Without a generic term, the name stands alone.
  const untyped = gazetteerFeature(entry({ genericTerm: null }));
  assert.equal(untyped.name, 'Dogger');
  assert.equal(untyped.kind, 'other');
  assert.equal('feature' in untyped.props, false);

  // A reference that is not a record number has no page to link to.
  const draft = gazetteerFeature(entry({ featureId: 'draft-12' }));
  assert.equal(draft.id, 'gebco:draft-12');
  assert.equal('url' in draft, false);
});

test('an entry without a point of its own sits at the centre of its geometry', () => {
  const traced = gazetteerFeature(
    entry({
      singlePointLatitude: null,
      singlePointLongitude: null,
      geometries: ['LINESTRING (2 54, 4 56)', 'LINESTRING (100 10, 102 12)'],
    }),
  );
  assert.deepEqual([traced.lat, traced.lon], [55, 3]);

  // Half a point is no point.
  const half = gazetteerFeature(
    entry({
      singlePointLongitude: undefined,
      geometries: ['POINT (3.25 56.5)'],
    }),
  );
  assert.deepEqual([half.lat, half.lon], [56.5, 3.25]);

  // So is a point that cannot be read.
  const unreadable = gazetteerFeature(
    entry({
      singlePointLongitude: 'east',
      geometries: ['LINESTRING (2 54, 4 56)'],
    }),
  );
  assert.deepEqual([unreadable.lat, unreadable.lon], [55, 3]);
});

test('entries that cannot be placed are skipped', () => {
  const nowhere = { singlePointLatitude: null, singlePointLongitude: null };

  assert.equal(gazetteerFeature(entry({ ...nowhere, geometries: [] })), null);
  assert.equal(
    gazetteerFeature(entry({ ...nowhere, geometries: undefined })),
    null,
  );
  assert.equal(
    gazetteerFeature(entry({ ...nowhere, geometries: ['POLYGON EMPTY'] })),
    null,
  );
  assert.equal(gazetteerFeature(entry({ singlePointLatitude: 95 })), null);
  assert.equal(
    gazetteerFeature(entry({ singlePointLongitude: 'east', geometries: [] })),
    null,
  );
});

test('long gazetteer text is cut to fit a card', () => {
  const feature = gazetteerFeature(
    entry({
      history: 'Surveyed again during a later cruise. '.repeat(30),
      dimension: '260 km long, measured along its crest, '.repeat(4),
    }),
  );

  assert.equal(feature.props.history.length, 360);
  assert.ok(feature.props.history.endsWith('…'));
  assert.equal(feature.props.size.length, 60);
  assert.ok(feature.props.size.endsWith('…'));
});

test('an entry without a feature id is skipped', () => {
  assert.equal(gazetteerFeature(entry({ featureId: undefined })), null);
  assert.equal(gazetteerFeature(entry({ featureId: null })), null);
  assert.equal(gazetteerFeature(entry({ featureId: '' })), null);
});

// ── The whole gazetteer ───────────────────────────────────────────────────

const EXPORT = 'https://www.ngdc.noaa.gov/gazetteer/api/v1/feature-export';

/** One page of the export: `count` entries with ids of their own. */
const page = (number, totalPages, count = 200) => ({
  items: Array.from({ length: count }, (_, index) =>
    entry({
      featureId: String(number * 1000 + index),
      name: `Feature ${number}-${index}`,
      genericTerm: 'Seamount',
      geometries: [],
      singlePointLatitude: -60 + (index % 120),
      singlePointLongitude: -179 + ((number * 7 + index) % 358),
    }),
  ),
  page: number,
  totalPages,
  totalItems: totalPages * count,
  itemsPerPage: count,
});

/**
 * A gazetteer answering page `n` with `pages(n)` after `turns(n)` turns of
 * the event loop; an Error fails that page. Each call notes how many requests
 * were already under way when it began.
 */
function gazetteer(pages, { turns = () => 1 } = {}) {
  const calls = [];
  let underWay = 0;
  return {
    calls,
    fetchUpstream: async (url, options) => {
      const number = Number(new URL(url).searchParams.get('page'));
      calls.push({ url, number, options, underWay });
      underWay += 1;
      for (let turn = turns(number); turn > 0; turn -= 1)
        await new Promise((resolve) => setImmediate(resolve));
      underWay -= 1;
      const answer = pages(number);
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
}
const numbers = (calls) => calls.map((call) => call.number);

test('the gazetteer is read page by page, four at a time', async () => {
  const caller = new AbortController();
  // The later pages of a batch answer before the earlier ones.
  const { calls, fetchUpstream } = gazetteer((number) => page(number, 6), {
    turns: (number) => 7 - number,
  });

  const features = await seafloorNames.load({
    fetchUpstream,
    signal: caller.signal,
  });

  assert.equal(features.length, 1200);
  assert.equal(new Set(features.map((feature) => feature.id)).size, 1200);
  // In page order, whichever page answered first.
  assert.deepEqual(
    [0, 199, 200, 1199].map((index) => features[index].id),
    ['gebco:1000', 'gebco:1199', 'gebco:2000', 'gebco:6199'],
  );
  assert.deepEqual(features[0], {
    id: 'gebco:1000',
    kind: 'seamount',
    name: 'Feature 1-0 Seamount',
    lat: -60,
    lon: -172,
    url: 'https://www.ngdc.noaa.gov/gazetteer/feature/1000',
    props: {
      feature: 'Seamount',
      minDepth: 13,
      maxDepth: 37,
      relief: 24,
      size: '260 km x 97 km',
      discovered: 1931,
      named: 1987,
      history:
        'A large sandbank in the central North Sea, long charted for its fisheries.',
    },
  });

  // The first page says how many there are; the rest follow in fours.
  assert.deepEqual(numbers(calls), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(
    calls.map((call) => call.underWay),
    [0, 0, 1, 2, 3, 0],
  );
  assert.deepEqual(
    calls.map((call) => call.url),
    [1, 2, 3, 4, 5, 6].map(
      (number) =>
        `${EXPORT}?format=json&approvalState=APPROVED&itemsPerPage=200&page=${number}`,
    ),
  );
  for (const call of calls)
    assert.deepEqual(call.options, {
      signal: caller.signal,
      timeoutMs: 60_000,
    });
});

test('no more than sixty pages are ever asked for', async () => {
  const { calls, fetchUpstream } = gazetteer((number) => page(number, 108, 20));

  const features = await seafloorNames.load({ fetchUpstream, signal: null });

  assert.equal(features.length, 1200);
  assert.deepEqual(
    numbers(calls),
    Array.from({ length: 60 }, (_, index) => index + 1),
  );
  // The last batch stops at the limit.
  assert.deepEqual(
    calls.slice(-4).map((call) => [call.number, call.underWay]),
    [
      [57, 3],
      [58, 0],
      [59, 1],
      [60, 2],
    ],
  );
});

test('a gazetteer that does not say how many pages it has is read as one', async () => {
  for (const totalPages of [undefined, null, 0, 'many']) {
    const { calls, fetchUpstream } = gazetteer((number) => ({
      ...page(number, 1, 1000),
      totalPages,
    }));

    const features = await seafloorNames.load({ fetchUpstream, signal: null });

    assert.equal(features.length, 1000, String(totalPages));
    assert.deepEqual(numbers(calls), [1], String(totalPages));
  }
});

test('an answer far smaller than the gazetteer is a failed load, not an emptied map', async () => {
  const tooSmall = { message: 'Undersea feature answer too small' };
  const load = (pages) =>
    seafloorNames.load({ ...gazetteer(pages), signal: null });

  // One short of a thousand, a thousand, and a thousand with one entry that
  // cannot be placed.
  await assert.rejects(
    load((number) => page(number, 5, number === 5 ? 199 : 200)),
    tooSmall,
  );
  assert.equal((await load((number) => page(number, 5))).length, 1000);
  await assert.rejects(
    load((number) => {
      const answer = page(number, 5);
      if (number === 3) answer.items[7].singlePointLatitude = 95;
      return answer;
    }),
    tooSmall,
  );

  // Pages with nothing in them.
  await assert.rejects(
    load(() => ({ items: [], page: 1, totalPages: 0, totalItems: 0 })),
    tooSmall,
  );
  await assert.rejects(
    load(() => null),
    tooSmall,
  );
  await assert.rejects(
    load(() => ({})),
    tooSmall,
  );
  assert.equal(
    (await load((number) => (number === 3 ? {} : page(number, 6)))).length,
    1000,
  );
});

test('a page that fails fails the whole load', async () => {
  const first = gazetteer(() => new Error('HTTP 503'));
  await assert.rejects(
    seafloorNames.load({ fetchUpstream: first.fetchUpstream, signal: null }),
    { message: 'HTTP 503' },
  );
  assert.deepEqual(numbers(first.calls), [1]);

  const later = gazetteer((number) =>
    number === 4 ? new Error('HTTP 500') : page(number, 12),
  );
  await assert.rejects(
    seafloorNames.load({ fetchUpstream: later.fetchUpstream, signal: null }),
    { message: 'HTTP 500' },
  );
  // The batch it was in had been sent; nothing after it was.
  assert.deepEqual(numbers(later.calls), [1, 2, 3, 4, 5]);
});

// ── Dataset descriptor ────────────────────────────────────────────────────

test('undersea feature names are a slow, whole-world dataset kept on disk', () => {
  assert.equal(seafloorNames.id, 'gebco-undersea-features');
  assert.equal(seafloorNames.refreshMs, 30 * DAY);
  assert.equal(seafloorNames.staleMaxMs, 365 * DAY);
  assert.equal(seafloorNames.persist, true);
  assert.equal(seafloorNames.query, undefined);
  assert.match(seafloorNames.attribution, /GEBCO/);
});
