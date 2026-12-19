import assert from 'node:assert/strict';
import test from 'node:test';
import {
  FETCHED_AT,
  fakeMarine,
  feature,
  httpError,
  neverLoaded,
} from './seaTestDoubles.mjs';

// Sea layers exist only in the sea edition, which the layer registry reads
// as it loads: name the edition before loading anything that reaches it.
process.env.GEV_EDITION = 'poseidon';
const { SEA_FEATURE_LAYERS, seaLayerById } =
  await import('../../layers/marine/catalog.js');
const {
  areaBoxes,
  capFound,
  detailParams,
  featureDistanceKm,
  featureInArea,
  filterPhrase,
  foundCount,
  foundPhrase,
  kindGlossary,
  layerAnswers,
  layerDatasets,
  layerFields,
  layerKinds,
  layerRow,
  layerSpanLimit,
  nearestFirst,
  plainName,
  readSeaDataset,
  readSeaDatasets,
  readSeaLayers,
  recordDetail,
  seaDataError,
  seaFields,
  seaRow,
  seaSources,
  seaView,
  sentenceCase,
  sourceCaveats,
  unknownSentence,
  withoutRepeats,
} = await import('./seaData.js');

const FETCHED = new Date(FETCHED_AT).toISOString();
const northSea = {
  label: 'the requested box',
  west: 0,
  south: 52,
  east: 6,
  north: 58,
};
const platform = feature({ id: 'a', kind: 'platform', lat: 55, lon: 3 });

test('layers name their datasets and kinds, each once', () => {
  const wrecks = seaLayerById('sea-wrecks');
  assert.deepEqual(layerDatasets(['sea-wrecks']), wrecks.datasets);
  assert.deepEqual(
    layerDatasets(['sea-wrecks', 'no-such-layer', 'sea-wrecks']),
    wrecks.datasets,
  );
  assert.deepEqual(layerKinds(['sea-wrecks']), Object.keys(wrecks.kinds));
  const [kind, style] = Object.entries(wrecks.kinds)[0];
  assert.ok(
    kindGlossary(['sea-wrecks']).startsWith(`${kind} (${style.label}), `),
  );
});

test('names match without case, accents or punctuation', () => {
  assert.equal(plainName(' São Tomé '), 'sao tome');
  assert.equal(
    plainName('Port-of-Spain (anchorage)'),
    'port of spain anchorage',
  );
  assert.equal(plainName(null), '');
});

test('an area becomes the boxes the server accepts', () => {
  // Edges move outward to hundredths, without inventing a hundredth from
  // floating-point noise (36.2 * 100 is not quite 3620).
  assert.deepEqual(
    areaBoxes({ west: -5.6123, south: 35.8001, east: -5.2, north: 36.2 }),
    [[-5.62, 35.8, -5.2, 36.2]],
  );
  // Across the antimeridian: a box either side.
  assert.deepEqual(
    areaBoxes({ west: 170, south: -20, east: -170, north: -10 }),
    [
      [170, -20, 180, -10],
      [-180, -20, -170, -10],
    ],
  );
  // A point is still a box with width and height.
  assert.deepEqual(areaBoxes({ west: 5.6, south: 36, east: 5.6, north: 36 }), [
    [5.59, 35.99, 5.61, 36.01],
  ]);
  assert.deepEqual(
    areaBoxes({ west: -180, south: -90, east: 180, north: 90 }),
    [[-180, -90, 180, 90]],
  );
});

test('a layer that loads what is in view says how wide an area is sure to be answered', () => {
  assert.equal(layerSpanLimit({ datasets: [] }), null);
  assert.equal(layerSpanLimit({ view: { maxSpanDeg: 4 } }), 4);
  // What the layer loads when its entry names no span.
  assert.equal(layerSpanLimit({ view: { cellDeg: 1 } }), 12);
  // The sea state grid samples whatever box it is given.
  assert.equal(layerSpanLimit({ view: { adaptive: true } }), null);
  assert.equal(layerSpanLimit(undefined), null);
});

test('datasets are asked for the area box, and one that fails is only its own source', async () => {
  const marine = fakeMarine({
    'emodnet-platforms': {
      label: 'EMODnet platforms',
      attribution: 'EMODnet Human Activities',
      features: [platform],
    },
    'boem-platforms': httpError(502),
  });
  const { features, answers } = await readSeaDatasets(
    { marine },
    ['emodnet-platforms', 'boem-platforms', 'nga-modu'],
    { area: northSea },
  );
  assert.deepEqual(marine.calls, [
    { dataset: 'emodnet-platforms', params: { bbox: '0,52,6,58' } },
    { dataset: 'boem-platforms', params: { bbox: '0,52,6,58' } },
    { dataset: 'nga-modu', params: { bbox: '0,52,6,58' } },
  ]);
  assert.deepEqual(features, [
    { ...platform, dataset: 'emodnet-platforms', source: 'EMODnet platforms' },
  ]);
  const sources = seaSources(answers);
  assert.deepEqual(sources, [
    {
      dataset: 'emodnet-platforms',
      name: 'EMODnet platforms',
      attribution: 'EMODnet Human Activities',
      count: 1,
      fetched_at: FETCHED,
    },
    {
      dataset: 'boem-platforms',
      name: 'boem-platforms',
      error: 'Sea data unavailable (HTTP 502)',
    },
    // A dataset newer than the running app: the app answers 404.
    {
      dataset: 'nga-modu',
      name: 'nga-modu',
      error: 'this app does not serve it',
    },
  ]);
  assert.equal(
    sourceCaveats(sources),
    ' No answer from boem-platforms, nga-modu.',
  );
  // Counts are of the features a tool kept, when it says which.
  assert.equal(seaSources(answers, [])[0].count, 0);
});

test('with no area a whole-world dataset is asked with no query', async () => {
  const marine = fakeMarine({ 'nga-nav-warnings': [] });
  const { features, answers } = await readSeaDatasets({ marine }, [
    'nga-nav-warnings',
  ]);
  assert.deepEqual(marine.calls, [
    { dataset: 'nga-nav-warnings', params: null },
  ]);
  assert.deepEqual(features, []);
  assert.equal(sourceCaveats(seaSources(answers)), '');
});

test('nothing answering is an error: unavailable, or retry_later when rate limited', async () => {
  await assert.rejects(
    readSeaDatasets({ marine: fakeMarine({ 'nga-wpi': httpError(502) }) }, [
      'nga-wpi',
      'portwatch-ports',
    ]),
    (error) =>
      error.code === 'unavailable' &&
      error.message ===
        'Sea data is unavailable (nga-wpi: Sea data unavailable (HTTP 502); ' +
          'portwatch-ports: this app does not serve it)',
  );
  await assert.rejects(
    readSeaDatasets({ marine: fakeMarine({ 'nga-wpi': httpError(429) }) }, [
      'nga-wpi',
    ]),
    (error) => error.code === 'retry_later' && error.retryAfterSeconds === 15,
  );
  // A dataset the app has never managed to load answers, but with nothing.
  await assert.rejects(
    readSeaDatasets(
      { marine: fakeMarine({ 'nga-wpi': neverLoaded('Upstream timed out') }) },
      ['nga-wpi'],
    ),
    /nga-wpi: Upstream timed out/,
  );
});

test('a dataset that turns the question down is left out, and the answer says what it takes', async () => {
  // Which datasets answer only for a box, or a small one, is the server's to
  // say: it refuses with HTTP 400.
  const marine = fakeMarine({
    'ukho-wrecks': (params) =>
      params?.bbox === '0,52,6,58' ? [] : httpError(400),
    'emodnet-munitions': [],
  });
  const datasets = ['ukho-wrecks', 'emodnet-munitions'];
  const skips = (answers) =>
    seaSources(answers).map((source) => source.skipped ?? 'answered');

  const world = await readSeaDatasets({ marine }, datasets);
  assert.deepEqual(skips(world.answers), ['needs_area', 'answered']);
  assert.equal(
    sourceCaveats(seaSources(world.answers)),
    ' An area is needed for ukho-wrecks.',
  );

  const wide = { west: -100, south: 20, east: -60, north: 40 };
  const tooWide = await readSeaDatasets({ marine }, datasets, { area: wide });
  assert.deepEqual(seaSources(tooWide.answers)[0], {
    dataset: 'ukho-wrecks',
    name: 'ukho-wrecks',
    skipped: 'area_too_wide',
  });
  assert.equal(
    sourceCaveats(seaSources(tooWide.answers)),
    ' The area is too wide for ukho-wrecks.',
  );

  const north = await readSeaDatasets({ marine }, datasets, { area: northSea });
  assert.deepEqual(skips(north.answers), ['answered', 'answered']);
  assert.equal(sourceCaveats(seaSources(north.answers)), '');

  // Nothing but refusals is the caller's to put right, unless the read only
  // adds to an answer the tool already has.
  await assert.rejects(
    readSeaDatasets({ marine }, ['ukho-wrecks']),
    (error) =>
      error.code === 'invalid_arguments' &&
      error.message === 'An area is needed for ukho-wrecks.',
  );
  const optional = await readSeaDatasets({ marine }, ['ukho-wrecks'], {
    optional: true,
  });
  assert.deepEqual(optional.features, []);
  assert.equal(optional.answers[0].skipped, 'needs_area');
});

test('a layer read says how wide an area a refusing dataset is sure to answer for', async () => {
  const layer = SEA_FEATURE_LAYERS.find(
    (entry) => layerSpanLimit(entry) && entry.datasets.length > 1,
  );
  const [refusing, ...others] = layer.datasets;
  const marine = fakeMarine({
    ...Object.fromEntries(others.map((dataset) => [dataset, []])),
    [refusing]: httpError(400),
  });
  const wide = { west: -170, south: -60, east: 170, north: 60 };
  const read = await readSeaLayers({ marine }, [layer.id], { area: wide });
  const sources = seaSources(read.answers);
  assert.deepEqual(sources[0], {
    dataset: refusing,
    name: refusing,
    skipped: 'area_too_wide',
    max_span_deg: layerSpanLimit(layer),
  });
  assert.equal(
    sourceCaveats(sources),
    ` The area is too wide for ${refusing} (up to ${layerSpanLimit(layer)} degrees on a side is sure to work).`,
  );
  // Every dataset refusing leaves nothing to answer with.
  await assert.rejects(
    readSeaLayers(
      {
        marine: fakeMarine(
          Object.fromEntries(
            layer.datasets.map((dataset) => [dataset, httpError(400)]),
          ),
        ),
      },
      [layer.id],
      { area: wide },
    ),
    (error) =>
      error.code === 'invalid_arguments' &&
      error.message.startsWith('The area is too wide for '),
  );
});

test('an area across the antimeridian asks either side and keeps each feature once', async () => {
  const area = { west: 170, south: -20, east: -170, north: -10 };
  const onTheLine = feature({ id: 'x', lat: -15, lon: 180 });
  const marine = fakeMarine({ 'gebco-undersea-features': [onTheLine] });
  const both = await readSeaDatasets({ marine }, ['gebco-undersea-features'], {
    area,
  });
  assert.deepEqual(
    marine.calls.map((call) => call.params.bbox),
    ['170,-20,180,-10', '-180,-20,-170,-10'],
  );
  assert.equal(both.features.length, 1);

  // One side failing leaves an answer that says it may be short.
  const half = await readSeaDatasets(
    {
      marine: fakeMarine({
        'gebco-undersea-features': ({ bbox }) =>
          bbox.startsWith('170') ? [onTheLine] : httpError(502),
      }),
    },
    ['gebco-undersea-features'],
    { area },
  );
  const [source] = seaSources(half.answers);
  assert.equal(source.count, 1);
  assert.equal(source.part_of_area, true);
  assert.equal(
    sourceCaveats([source]),
    ' gebco-undersea-features answered for only part of the area.',
  );
});

test('a saved copy is said to be one', async () => {
  const marine = fakeMarine({
    // The source failed, and the app answered from what it had kept.
    'emodnet-munitions': {
      ok: false,
      stale: true,
      error: 'Upstream timed out',
      features: [feature({ id: 'm', kind: 'munitions', lat: 54, lon: 2 })],
    },
  });
  const { answers } = await readSeaDatasets({ marine }, ['emodnet-munitions'], {
    area: northSea,
  });
  const [saved] = seaSources(answers);
  assert.equal(saved.count, 1);
  assert.equal(saved.stale, true);
  assert.equal(saved.error, undefined);
  assert.equal(
    sourceCaveats([saved]),
    ' emodnet-munitions is a saved copy: the source did not answer.',
  );
});

test('an answer short of some sources, cut at a cap, or old while a newer one comes says so', async () => {
  const HOUR = 60 * 60_000;
  const read = async (answer, now = FETCHED_AT + HOUR) => {
    const { answers } = await readSeaDatasets(
      {
        marine: fakeMarine({ 'ukho-wrecks': { features: [], ...answer } }),
        clock: { now: () => now },
      },
      ['ukho-wrecks'],
      { area: northSea },
    );
    return seaSources(answers);
  };
  const partial = await read({ partial: true });
  assert.equal(partial[0].partial, true);
  assert.equal(
    sourceCaveats(partial),
    ' ukho-wrecks is incomplete: not all of its own sources answered.',
  );

  const cut = await read({ meta: { truncated: true } });
  assert.equal(cut[0].truncated, true);
  assert.equal(
    sourceCaveats(cut),
    ' ukho-wrecks has more than one answer holds: ask for a smaller area.',
  );

  // A copy from an hour ago is as good as new; yesterday's is worth a word.
  const recent = await read({ refreshing: true });
  assert.equal(Object.hasOwn(recent[0], 'refreshing'), false);
  assert.equal(sourceCaveats(recent), '');
  const old = await read({ refreshing: true }, FETCHED_AT + 24 * HOUR);
  assert.equal(old[0].refreshing, true);
  assert.equal(
    sourceCaveats(old),
    ' ukho-wrecks is a copy from 2026-06-01 12:00Z; a newer one is being fetched.',
  );
  // With nothing newer on its way there is nothing to wait for.
  assert.equal(sourceCaveats(await read({}, FETCHED_AT + 24 * HOUR)), '');

  // Several sources in one state share its sentence.
  const [one] = partial;
  assert.equal(
    sourceCaveats([one, { ...one, name: 'boem-pipelines' }]),
    ' ukho-wrecks, boem-pipelines are incomplete: not all of their own sources answered.',
  );
});

/** A source that never answers, and does not heed the signal either. */
const silence = () => new Promise(() => {});

test('an optional read is left after eight seconds, and the rest still answer', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const marine = {
    getDataset: (dataset) =>
      dataset === 'gdacs-cyclones'
        ? silence()
        : fakeMarine({ [dataset]: [] }).getDataset(dataset),
  };
  const datasets = ['tsunami-bulletins', 'gdacs-cyclones'];
  const reading = readSeaDatasets({ marine }, datasets, { optional: true });
  t.mock.timers.tick(8_000);
  const { answers } = await reading;
  const sources = seaSources(answers);
  assert.equal(sources[0].error, undefined);
  assert.equal(sources[1].error, 'no answer within 8 seconds');
  assert.equal(
    sourceCaveats(sources),
    ' gdacs-cyclones did not answer in time: ask again shortly.',
  );

  const one = readSeaDataset({ marine }, 'gdacs-cyclones', { optional: true });
  t.mock.timers.tick(8_000);
  assert.equal((await one).error, 'no answer within 8 seconds');
});

test('a read the answer rests on is waited for longer, but not for ever', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const signals = new Map();
  const marine = {
    getDataset: (dataset, { signal }) => {
      signals.set(dataset, signal);
      return dataset === 'boem-pipelines'
        ? silence()
        : fakeMarine({ [dataset]: [] }).getDataset(dataset);
    },
  };
  const controller = new AbortController();
  const { signal } = controller;
  let settled = false;
  const reading = readSeaDatasets(
    { marine },
    ['boem-platforms', 'boem-pipelines'],
    { signal },
  ).finally(() => {
    settled = true;
  });
  t.mock.timers.tick(29_000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, false);
  t.mock.timers.tick(1_000);
  const sources = seaSources((await reading).answers);
  assert.equal(sources[0].error, undefined);
  assert.equal(sources[1].error, 'no answer within 30 seconds');
  assert.equal(
    sourceCaveats(sources),
    ' boem-pipelines did not answer in time: ask again shortly.',
  );
  // Its request stays open, so the app goes on with the download and has it
  // when the question comes again. Cancelling the call still ends it.
  assert.equal(signals.get('boem-pipelines').aborted, false);
  controller.abort();
  assert.equal(signals.get('boem-pipelines').aborted, true);

  const alone = readSeaDatasets({ marine }, ['boem-pipelines']);
  t.mock.timers.tick(30_000);
  await assert.rejects(alone, {
    code: 'retry_later',
    message:
      'Sea data gave no answer within 30 seconds; the app is still fetching it, so try again shortly',
  });

  // One that only adds to an answer is given up when its time is over.
  const extra = readSeaDataset({ marine }, 'boem-pipelines', {
    signal: new AbortController().signal,
    optional: true,
  });
  t.mock.timers.tick(8_000);
  assert.equal((await extra).error, 'no answer within 8 seconds');
  assert.equal(signals.get('boem-pipelines').aborted, true);
});

test('a cancelled call leaves an optional read at once', async () => {
  const controller = new AbortController();
  const marine = {
    getDataset: (_dataset, { signal }) =>
      new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason));
      }),
  };
  const reading = readSeaDatasets({ marine }, ['gdacs-cyclones'], {
    signal: controller.signal,
    optional: true,
  });
  controller.abort();
  await assert.rejects(reading, { name: 'AbortError' });
});

test('nothing answering in time is worth asking again for', () => {
  const late = (dataset) => ({
    dataset,
    label: dataset,
    features: [],
    error: 'no answer within 8 seconds',
    status: null,
  });
  const error = seaDataError([late('gdacs-cyclones'), late('ndbc-buoys')]);
  assert.equal(error.code, 'retry_later');
  assert.equal(error.retryAfterSeconds, 8);
  assert.match(error.message, /no answer within 8 seconds.*try again shortly/);
  // Another kind of failure beside it is worth naming.
  const mixed = seaDataError([
    late('gdacs-cyclones'),
    { ...late('ndbc-buoys'), error: 'Upstream timed out' },
  ]);
  assert.equal(mixed.code, 'unavailable');
});

test('a count is exact, a minimum or unknown by what its sources gave', async () => {
  const noun = ['pipeline', 'pipelines'];
  const boem = (answer) => ({
    dataset: 'boem-pipelines',
    features: [],
    error: null,
    ...answer,
  });
  const whole = boem();
  const cut = boem({ truncated: true });
  const gone = boem({ error: 'HTTP 502' });
  const say = (count, answers, options = {}) =>
    foundPhrase(count, noun, { answers, ...options });
  const where = ' in the North Sea';
  assert.equal(say(1, [whole], { where }), '1 pipeline in the North Sea');
  assert.equal(say(0, [whole], { where }), '0 pipelines in the North Sea');
  assert.equal(say(0, [whole], { read: 9 }), '0 pipelines');
  // Held back, or one of several sources missing: there may be more.
  assert.equal(say(9, [whole, cut]), 'at least 9 pipelines');
  assert.equal(say(1, [whole, gone]), 'at least 1 pipeline');
  assert.equal(
    say(9, [boem({ halved: true })], { where }),
    'at least 9 pipelines in the North Sea',
  );
  // None found is only as sure as what was looked through.
  const filters = ' matching "NORD"';
  assert.equal(
    say(0, [cut], { filters, where, read: 2500 }),
    '0 pipelines matching "NORD" among the 2500 read in the North Sea',
  );
  assert.equal(
    say(0, [whole, gone], { filters, where }),
    '0 pipelines matching "NORD" in the North Sea from the sources that answered',
  );
  assert.equal(say(0, [gone], { where }), 'pipelines in the North Sea unknown');

  const rows = [{ id: 'a' }, { id: 'b' }];
  assert.deepEqual(capFound(rows, 1, [whole]), {
    total: 2,
    returned: 1,
    truncated: true,
    rows: [rows[0]],
  });
  assert.deepEqual(capFound([], undefined, [whole]), {
    total: 0,
    returned: 0,
    truncated: false,
    rows: [],
  });
  // More where these came from, though every row found is here.
  assert.deepEqual(capFound(rows, undefined, [cut]), {
    total: 2,
    total_is_minimum: true,
    returned: 2,
    truncated: true,
    rows,
  });
  assert.deepEqual(capFound(rows, undefined, [whole, gone]), {
    total: 2,
    total_is_minimum: true,
    returned: 2,
    truncated: false,
    rows,
  });
  // Nothing found is null, never zero, when some source had no say.
  assert.deepEqual(capFound([], undefined, [gone]), {
    total: null,
    returned: 0,
    truncated: null,
    rows: [],
  });
  assert.equal(capFound([], undefined, [cut]).truncated, true);

  assert.deepEqual(
    layerAnswers([whole, boem({ dataset: 'ukho-wrecks' })], 'sea-pipelines'),
    [whole],
  );
  assert.equal(foundCount(0, [whole]), 0);
  assert.equal(foundCount(0, [whole, gone]), null);
  assert.equal(foundCount(3, [gone]), 3);
  assert.equal(filterPhrase({}), '');
  assert.equal(
    filterPhrase({ name: 'Alpha', kinds: ['ice', 'wreck'] }),
    ' matching "Alpha" of kind ice or wreck',
  );
  assert.equal(sentenceCase('at least 9'), 'At least 9');
  assert.equal(unknownSentence([]), '');
  assert.equal(unknownSentence(['a', 'b', 'c']), ' Unknown: a, b and c.');
});

test("a layer's merge rule leaves out a repeat of an earlier dataset's point", () => {
  const layer = {
    datasets: ['register', 'relay', 'survey'],
    merge: { radiusKm: 1.5, drop: ['relay'] },
  };
  const from = (dataset, id, lat, geometry = null) => ({
    ...feature({ id, lat, lon: -122.47, geometry }),
    dataset,
  });
  // A degree of latitude is about 111 km.
  const km = 1 / 111;
  const features = [
    from('register', 'register:a', 37.8),
    // Two of one dataset side by side are both kept.
    from('register', 'register:b', 37.8 + 0.5 * km),
    from('relay', 'relay:near', 37.8 - km),
    from('relay', 'relay:far', 37.8 - 4 * km),
    // Its own points never thin each other.
    from('relay', 'relay:beside-far', 37.8 - 4.2 * km),
    // A line is never taken for a repeat of a point.
    from('relay', 'relay:line', 37.8, {
      type: 'lines',
      paths: [
        [
          [-122.47, 37.8],
          [-122.4, 37.8],
        ],
      ],
    }),
    // Listed after the relay and not named in `drop`: kept beside it.
    from('survey', 'survey:a', 37.8 - 4 * km),
  ];
  const ids = (list) => list.map((item) => item.id);
  assert.deepEqual(ids(withoutRepeats(features, layer)), [
    'register:a',
    'register:b',
    'relay:far',
    'relay:beside-far',
    'relay:line',
    'survey:a',
  ]);
  // Order in the catalog decides: a dataset listed first has nothing before it.
  assert.deepEqual(
    ids(
      withoutRepeats(features, {
        ...layer,
        datasets: ['relay', 'register', 'survey'],
      }),
    ),
    ids(features),
  );
  // No rule, or half of one, keeps everything.
  for (const merge of [undefined, { radiusKm: 1.5 }, { drop: ['relay'] }])
    assert.equal(withoutRepeats(features, { ...layer, merge }), features);
});

test('layers are read from every dataset the catalog gives them, each feature naming its layer', async () => {
  const layers = ['sea-buoys', 'sea-seafloor'];
  const [buoys] = layerDatasets(['sea-buoys']);
  const [seafloor] = layerDatasets(['sea-seafloor']);
  const marine = fakeMarine({
    ...Object.fromEntries(
      layerDatasets(layers).map((dataset) => [dataset, []]),
    ),
    [buoys]: [feature({ id: 'buoy', lat: 55, lon: 3 })],
    [seafloor]: [feature({ id: 'seamount', lat: 56, lon: 4 })],
  });
  const read = await readSeaLayers({ marine }, layers, { area: northSea });
  assert.deepEqual(
    read.features.map((item) => [item.id, item.dataset, item.layer]),
    [
      ['buoy', buoys, 'sea-buoys'],
      ['seamount', seafloor, 'sea-seafloor'],
    ],
  );
  assert.deepEqual(
    read.answers.map((answer) => answer.dataset),
    layerDatasets(layers),
  );
  assert.ok(marine.calls.every((call) => call.params.bbox === '0,52,6,58'));
});

test('one dataset is read with its own query and never rejects for a failure', async () => {
  const marine = fakeMarine({
    'sea-point': ({ lat, lon }) => [feature({ id: 'p', lat, lon })],
    'sea-state': httpError(400),
  });
  const point = await readSeaDataset({ marine }, 'sea-point', {
    params: { lat: 1.5, lon: 103.8 },
  });
  assert.deepEqual(marine.calls, [
    { dataset: 'sea-point', params: { lat: 1.5, lon: 103.8 } },
  ]);
  assert.equal(point.error, null);
  assert.equal(point.features[0].lat, 1.5);
  assert.equal(point.fetchedAt, FETCHED_AT);
  const refused = await readSeaDataset({ marine }, 'sea-state', {
    params: { bbox: '0,0,1,1' },
  });
  // A query of its own that is turned down is a failure like any other.
  assert.equal(refused.error, 'it did not take the question');
  assert.equal(refused.skipped, undefined);
  const missing = await readSeaDataset({ marine }, 'coops-station', {
    params: { id: '9414290' },
  });
  assert.deepEqual(
    [missing.error, missing.status, missing.features],
    ['this app does not serve it', 404, []],
  );
});

test('a cancelled call rejects rather than naming a failed source', async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    readSeaDatasets({ marine: fakeMarine({ 'nga-wpi': [] }) }, ['nga-wpi'], {
      signal: controller.signal,
    }),
    { name: 'AbortError' },
  );
});

test('lines and outlines are matched and measured by their shape, not their label point', () => {
  const area = { west: 2, south: 54, east: 4, north: 56 };
  const center = { lat: 55, lon: 3 };
  // Crosses the area between two vertices that are both outside it.
  const pipeline = feature({
    id: 'p',
    lat: 60,
    lon: 10,
    geometry: {
      type: 'lines',
      paths: [
        [
          [0, 55],
          [6, 55],
        ],
      ],
    },
  });
  const farm = feature({
    id: 'f',
    lat: 50,
    lon: 0,
    geometry: {
      type: 'areas',
      rings: [
        [
          [2.5, 54.5],
          [3.5, 54.5],
          [3.5, 55.5],
          [2.5, 55.5],
        ],
      ],
    },
  });
  const buoy = feature({ id: 'b', lat: 55, lon: 5 });
  assert.equal(featureInArea(pipeline, area), true);
  assert.equal(featureInArea(farm, area), true);
  assert.equal(featureInArea(buoy, area), false);
  assert.equal(featureInArea({ ...buoy, lon: 3.9 }, area), true);

  // The pipeline passes under the center; the farm's outline holds it.
  assert.equal(featureDistanceKm(center, pipeline), 0);
  assert.equal(featureDistanceKm(center, farm), 0);
  // A degree of latitude is about 111 km: north of the line, and north of
  // the farm's northern edge.
  const near = (actual, expected) => Math.abs(actual - expected) < 0.5;
  assert.ok(near(featureDistanceKm({ lat: 56, lon: 3 }, pipeline), 111.2));
  assert.ok(near(featureDistanceKm({ lat: 56.5, lon: 3 }, farm), 111.2));
  // Past the end of a line, the distance is to its last vertex.
  assert.ok(near(featureDistanceKm({ lat: 55, lon: 8 }, pipeline), 127.6));
  assert.ok(near(featureDistanceKm(center, buoy), 127.6));
});

test('a row carries what the feature has, under the listed names', () => {
  const wreck = {
    ...feature({
      id: 'w1',
      kind: 'dangerous',
      name: 'Example Wreck',
      lat: 51.2,
      lon: 1.9,
      time: Date.UTC(2026, 4, 30, 6),
      url: 'https://example.org/w1',
      props: {
        depth: 12.346,
        sunk: '1917',
        flag: '',
        cargo: null,
        surveyed: Date.UTC(2020, 0, 2),
      },
    }),
    dataset: 'ukho-wrecks',
    source: 'UKHO wrecks',
  };
  const fields = [
    ['depth', 'depth_over_wreck_m'],
    ['sunk', 'sunk'],
    ['flag', 'flag'],
    ['cargo', 'cargo'],
    ['surveyed', 'surveyed', 'time'],
    ['@time', 'reported', 'time'],
    ['tonnage', 'tonnage'],
  ];
  assert.deepEqual(seaFields(wreck, fields), {
    depth_over_wreck_m: 12.35,
    sunk: '1917',
    surveyed: '2020-01-02T00:00:00.000Z',
    reported: '2026-05-30T06:00:00.000Z',
  });
  assert.deepEqual(seaRow(wreck, fields, { lat: 51.2, lon: 1.9 }), {
    id: 'w1',
    name: 'Example Wreck',
    kind: 'dangerous',
    lat: 51.2,
    lon: 1.9,
    distance_km: 0,
    depth_over_wreck_m: 12.35,
    sunk: '1917',
    surveyed: '2020-01-02T00:00:00.000Z',
    reported: '2026-05-30T06:00:00.000Z',
    source: 'UKHO wrecks',
    url: 'https://example.org/w1',
  });
  // No reference point, no distance; a line says it is one.
  const cable = feature({
    id: 'c',
    kind: 'power',
    lat: 55,
    lon: 3,
    geometry: { type: 'lines', paths: [] },
  });
  assert.deepEqual(seaRow(cable, []), {
    id: 'c',
    name: null,
    kind: 'power',
    lat: 55,
    lon: 3,
    shape: 'line',
  });
  assert.deepEqual(
    nearestFirst([
      { id: 'far', distance_km: 9 },
      { id: 'near', distance_km: 1 },
    ]).map((row) => row.id),
    ['near', 'far'],
  );
});

test('a view turns the sea layers on over the area, a point, or the globe', () => {
  const layers = ['sea-ports', 'sea-port-traffic'];
  const overArea = seaView({}, layers, { area: northSea });
  assert.deepEqual(overArea.layers, layers);
  assert.deepEqual(
    [overArea.camera.lat, overArea.camera.lon, overArea.url],
    [55, 3, null],
  );
  const atPoint = seaView({}, layers, {
    point: { lat: 30.5, lon: 32.3 },
    altitudeM: 1_500_000,
  });
  assert.deepEqual(
    [atPoint.camera.lat, atPoint.camera.lon, atPoint.camera.altitude_m],
    [30.5, 32.3, 1_500_000],
  );
  const globe = seaView({ app: { baseUrl: 'http://localhost:4180' } }, layers);
  assert.equal(globe.camera.altitude_m, 15_000_000);
  assert.deepEqual(globe.layers, layers);
  assert.match(globe.url, /^http:\/\/localhost:4180\//);
});

test("a layer's card fields name a row's, with their units and times", () => {
  const layer = {
    fields: [
      { key: '@time', format: 'ago' },
      {
        key: 'waveHeight',
        format: 'm',
        also: [{ key: 'waveDir', format: 'bearing', label: 'from' }],
      },
      { key: 'rangeNm', format: 'nm' },
      { key: 'windSpeed', format: 'knFromMps' },
      { key: 'expires', format: 'date' },
      { key: 'source' },
      { key: 'lightList', format: 'id' },
    ],
  };
  assert.deepEqual(layerFields(layer), [
    ['@time', 'time', 'time'],
    ['waveHeight', 'wave_height_m'],
    ['waveDir', 'wave_dir_deg'],
    // A unit the name already ends with is not said twice.
    ['rangeNm', 'range_nm'],
    // The card shows knots; the record holds meters a second.
    ['windSpeed', 'wind_speed_mps'],
    ['expires', 'expires', 'time'],
    // A row's own `source` is the dataset a record came from.
    ['source', 'record_source'],
    ['lightList', 'light_list'],
  ]);
  assert.deepEqual(layerFields({}), []);

  const zone = {
    ...feature({
      id: 'z',
      kind: 'slow-zone',
      name: 'Zone',
      lat: 41,
      lon: -70,
      time: FETCHED_AT,
      props: {
        expires: FETCHED_AT,
        waveHeight: 1.234,
        // Not on the card: plain values still reach the row, lists do not.
        alertId: 'abc',
        zones: ['a'],
        note: '',
      },
    }),
    source: 'NOAA Fisheries',
  };
  assert.deepEqual(layerRow(zone, layer, { lat: 41, lon: -70 }), {
    id: 'z',
    name: 'Zone',
    kind: 'slow-zone',
    lat: 41,
    lon: -70,
    distance_km: 0,
    time: FETCHED,
    wave_height_m: 1.23,
    expires: FETCHED,
    alert_id: 'abc',
    source: 'NOAA Fisheries',
  });
});

test("a record's detail is asked as the catalog says, and adds its fields", async () => {
  const layer = {
    fields: [{ key: 'summary' }, { key: '@time', format: 'ago' }],
    detail: {
      dataset: 'nws-alert',
      params: (record) => ({ id: record.props.alertId, lat: record.lat }),
    },
  };
  const warning = feature({
    id: 'w',
    lat: 37.5,
    lon: -123,
    props: { alertId: 'urn:oid:1' },
  });
  assert.deepEqual(detailParams(layer, warning), {
    id: 'urn:oid:1',
    lat: 37.5,
  });
  // A record without what the query needs has no detail to ask for.
  assert.equal(detailParams(layer, feature({ id: 'x', lat: 1, lon: 1 })), null);
  assert.equal(detailParams({ fields: [] }, warning), null);

  const marine = fakeMarine({
    'nws-alert': (params) => [
      feature({
        id: `nws-alert:${params.id}`,
        lat: params.lat,
        lon: -123,
        time: FETCHED_AT,
        props: {
          summary: 'Northwest winds 25 to 35 kt.',
          severity: 'Moderate',
        },
      }),
    ],
  });
  assert.deepEqual(await recordDetail({ marine }, layer, warning), {
    summary: 'Northwest winds 25 to 35 kt.',
    severity: 'Moderate',
  });
  assert.deepEqual(marine.calls, [
    { dataset: 'nws-alert', params: { id: 'urn:oid:1', lat: 37.5 } },
  ]);
  // No detail to ask for, or none answered: the row stays as it was.
  assert.deepEqual(
    await recordDetail({ marine }, layer, feature({ id: 'x', lat: 1, lon: 1 })),
    {},
  );
  assert.deepEqual(
    await recordDetail({ marine: fakeMarine({}) }, layer, warning),
    {},
  );
});
