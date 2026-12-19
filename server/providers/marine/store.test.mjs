import assert from 'node:assert/strict';
import test from 'node:test';
import os from 'node:os';
import path from 'node:path';
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises';
import { MARINE_USER_AGENT, MAX_FEATURES } from './common.js';
import { createMarineStore, queryError } from './store.js';

const NOW = Date.parse('2026-12-18T12:00:00Z');
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const DAY = 24 * 60 * MINUTE;

function clock(start = NOW) {
  let current = start;
  return {
    now: () => current,
    advance(ms) {
      current += ms;
      return current;
    },
  };
}

const buoy = (id, lon, lat) => ({
  id,
  kind: 'buoy',
  name: id,
  lat,
  lon,
  props: {},
});

/** A whole-world dataset whose loads are recorded and scripted per call. */
function scripted(answers, overrides = {}) {
  const loads = [];
  return {
    loads,
    dataset: {
      id: 'buoys',
      label: 'Test buoys',
      attribution: 'Test Buoy Office',
      refreshMs: 10 * MINUTE,
      async load(context) {
        loads.push(context);
        const answer = answers[Math.min(loads.length, answers.length) - 1];
        if (answer instanceof Error) throw answer;
        return typeof answer === 'function' ? answer(context) : answer;
      },
      ...overrides,
    },
  };
}

/** A dataset that answers for a named area, as the view-scoped ones do. */
function byArea(overrides = {}) {
  const loads = [];
  return {
    loads,
    dataset: {
      id: 'wrecks',
      label: 'Test wrecks',
      attribution: 'Test Hydrographic Office',
      refreshMs: 10 * MINUTE,
      query(params) {
        const area = params.get('area');
        if (!area) throw queryError('area_required', 'Name an area');
        return { key: area, area };
      },
      async load({ args }) {
        loads.push(args);
        return [buoy(`wreck:${args.area}`, 2, 54)];
      },
      ...overrides,
    },
  };
}

function open(datasets, options = {}) {
  const time = options.time ?? clock();
  const warnings = [];
  const store = createMarineStore({
    datasets,
    now: time.now,
    warn: (...parts) => warnings.push(parts.join(' ')),
    persist: false,
    env: {},
    ...options.store,
  });
  return { store, time, warnings };
}

const area = (name) => new URLSearchParams({ area: name });

/** A promise the test settles by hand. */
function deferred() {
  let resolve = null;
  let reject = null;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

/** Let everything already queued run. */
const tick = () => new Promise((resolve) => setImmediate(resolve));

/** A request's answer, or 'waiting' when it has not been answered yet. */
const soon = (request) => Promise.race([request, tick().then(() => 'waiting')]);

/** An area dataset whose loads stay open until the test settles them. */
function heldByArea() {
  const loads = [];
  const { dataset } = byArea({
    load({ args, signal }) {
      const held = deferred();
      loads.push({ area: args.area, signal, ...held });
      return held.promise;
    },
  });
  return { dataset, loads };
}

async function temporaryDirectory(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'marine-store-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

// ── Answers ───────────────────────────────────────────────────────────────

test('queryError is an error the route can answer 400 with', () => {
  const detailed = queryError('bbox_too_large', 'Ask for a smaller area');
  assert.ok(detailed instanceof Error);
  assert.equal(detailed.message, 'Ask for a smaller area');
  assert.equal(detailed.code, 'bbox_too_large');
  assert.equal(detailed.status, 400);
  assert.equal(detailed.queryError, true);

  assert.equal(queryError('bbox_required').message, 'bbox_required');
});

test('the first request loads a dataset and answers with its source', async () => {
  const { dataset, loads } = scripted([[buoy('b1', -122.84, 37.75)]]);
  const { store, warnings } = open([dataset]);

  assert.deepEqual(await store.get('buoys'), {
    dataset: 'buoys',
    label: 'Test buoys',
    attribution: 'Test Buoy Office',
    refreshMs: 10 * MINUTE,
    fetchedAt: NOW,
    stale: false,
    ok: true,
    error: null,
    meta: null,
    features: [buoy('b1', -122.84, 37.75)],
  });
  assert.equal(loads.length, 1);
  assert.deepEqual(warnings, []);
});

test('a dataset without a credit line answers a null attribution', async () => {
  const { dataset } = scripted([[]], { attribution: undefined });
  const { store } = open([dataset]);

  const answer = await store.get('buoys');
  assert.equal(answer.attribution, null);
  assert.equal(answer.ok, true);
  assert.deepEqual(answer.features, []);
});

test('an unknown dataset answers null and is not listed', async () => {
  const { dataset } = scripted([[]]);
  const { store } = open([dataset]);

  assert.equal(await store.get('nonesuch'), null);
  assert.equal(store.has('nonesuch'), false);
  assert.equal(store.has('buoys'), true);
});

test("a load is handed its arguments, the environment, the clock and the store's own signal", async () => {
  const { dataset, loads } = scripted([[]]);
  const env = { SEA_REGION: 'north-sea' };
  const time = clock();
  const { store } = open([dataset], { time, store: { env } });
  const caller = new AbortController();

  await store.get('buoys', new URLSearchParams(), { signal: caller.signal });

  const [context] = loads;
  assert.deepEqual(Object.keys(context).sort(), [
    'args',
    'env',
    'fetchUpstream',
    'now',
    'signal',
  ]);
  assert.deepEqual(context.args, { key: 'world' });
  assert.equal(context.env, env);
  assert.equal(context.now(), time.now());
  // The refresh belongs to the cache: it is not the caller's to abort.
  assert.ok(context.signal instanceof AbortSignal);
  assert.notEqual(context.signal, caller.signal);
  assert.equal(context.signal.aborted, false);
  assert.equal(typeof context.fetchUpstream, 'function');
});

test("a load reads upstream through the store's fetch, as the app", async () => {
  const requests = [];
  const dataset = {
    id: 'ports',
    label: 'Test ports',
    refreshMs: DAY,
    async load({ fetchUpstream, signal }) {
      const rows = await fetchUpstream('https://feeds.example.test/ports', {
        signal,
        timeoutMs: 5000,
      });
      return rows.map((port) => buoy(port.id, port.lon, port.lat));
    },
  };
  const { store } = open([dataset], {
    store: {
      fetchImpl: async (url, options) => {
        requests.push({ url, options });
        return new Response(
          JSON.stringify([{ id: 'port:1', lon: 4.4, lat: 51.9 }]),
        );
      },
    },
  });

  const answer = await store.get('ports');

  assert.deepEqual(answer.features, [buoy('port:1', 4.4, 51.9)]);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://feeds.example.test/ports');
  assert.equal(requests[0].options.headers['User-Agent'], MARINE_USER_AGENT);
  assert.equal(requests[0].options.redirect, 'error');
});

test('an upstream error becomes the answer, not a thrown request', async () => {
  const dataset = {
    id: 'ports',
    label: 'Test ports',
    refreshMs: DAY,
    load: ({ fetchUpstream }) =>
      fetchUpstream('https://feeds.example.test/ports'),
  };
  const { store, warnings } = open([dataset], {
    store: { fetchImpl: async () => new Response('down', { status: 503 }) },
  });

  const answer = await store.get('ports');

  assert.equal(answer.ok, false);
  assert.equal(answer.error, 'HTTP 503');
  assert.equal(answer.stale, false);
  assert.equal(answer.fetchedAt, null);
  assert.deepEqual(answer.features, []);
  assert.deepEqual(warnings, ['[marine] Test ports refresh failed: HTTP 503']);
});

test('a load may answer features with notes about them', async () => {
  const { dataset } = scripted([
    {
      features: [null, buoy('b1', 1, 1), undefined, false, buoy('b2', 2, 2)],
      meta: { issued: '2026-12-18', partial: false },
    },
  ]);
  const { store } = open([dataset]);

  const answer = await store.get('buoys');

  assert.deepEqual(answer.meta, { issued: '2026-12-18', partial: false });
  // Records an adapter could not build are dropped on the way in.
  assert.deepEqual(
    answer.features.map((feature) => feature.id),
    ['b1', 'b2'],
  );
});

test('an answer is held to the feature limit', async () => {
  const flood = Array.from({ length: MAX_FEATURES + 5 }, (_, index) => ({
    id: `b${index}`,
    lat: 0,
    lon: 0,
  }));
  const { dataset } = scripted([flood]);
  const { store } = open([dataset]);

  const answer = await store.get('buoys');

  assert.equal(answer.features.length, MAX_FEATURES);
  assert.equal(answer.features.at(-1).id, `b${MAX_FEATURES - 1}`);
  assert.deepEqual(answer.meta, { truncated: true });
});

test('a load that answers no feature list is a failed refresh', async () => {
  for (const junk of [undefined, null, {}, { features: 'none' }, 'ok', 42]) {
    const { dataset } = scripted([junk]);
    const { store, warnings } = open([dataset]);

    const answer = await store.get('buoys');

    assert.equal(answer.ok, false, String(junk));
    assert.equal(answer.error, 'Dataset returned no features');
    assert.deepEqual(answer.features, []);
    assert.deepEqual(warnings, [
      '[marine] Test buoys refresh failed: Dataset returned no features',
    ]);
  }
});

// ── Freshness ─────────────────────────────────────────────────────────────

test('a fresh answer is served from memory and refreshed once it is due', async () => {
  const { dataset, loads } = scripted([
    [buoy('b1', 1, 1)],
    [buoy('b1', 1, 1), buoy('b2', 2, 2)],
  ]);
  const { store, time } = open([dataset]);

  await store.get('buoys');
  time.advance(10 * MINUTE - 3 * SECOND);
  const cached = await store.get('buoys');
  assert.equal(loads.length, 1);
  assert.equal(cached.fetchedAt, NOW);
  assert.equal(cached.features.length, 1);

  time.advance(3 * SECOND);
  const refreshed = await store.get('buoys');
  assert.equal(loads.length, 2);
  assert.equal(refreshed.fetchedAt, NOW + 10 * MINUTE);
  assert.equal(refreshed.features.length, 2);
});

test('a page that asks on the beat gets a new answer every time', async () => {
  const time = clock();
  const { dataset, loads } = scripted([
    () => {
      time.advance(20 * SECOND);
      return [buoy('b1', 1, 1)];
    },
  ]);
  const { store } = open([dataset], { time });

  for (let poll = 0; poll < 6; poll += 1) {
    // Timers fire a little early as well as late.
    const at = NOW + poll * 10 * MINUTE + (poll % 2 ? -SECOND : SECOND);
    time.advance(at - time.now());
    const answer = await store.get('buoys');
    assert.equal(loads.length, poll + 1);
    assert.equal(answer.fetchedAt, at + 20 * SECOND);
  }
});

test('a failed refresh keeps serving the last answer, marked stale', async () => {
  const { dataset, loads } = scripted([
    { features: [buoy('b1', 1, 1)], meta: { issued: 'first' } },
    new Error('HTTP 503'),
    new Error('HTTP 503'),
    { features: [buoy('b2', 2, 2)], meta: { issued: 'second' } },
  ]);
  const { store, time, warnings } = open([dataset]);

  await store.get('buoys');
  time.advance(10 * MINUTE);
  const stale = await store.get('buoys');

  assert.equal(loads.length, 2);
  assert.deepEqual(stale, {
    dataset: 'buoys',
    label: 'Test buoys',
    attribution: 'Test Buoy Office',
    refreshMs: 10 * MINUTE,
    fetchedAt: NOW,
    stale: true,
    ok: false,
    error: 'HTTP 503',
    meta: { issued: 'first' },
    features: [buoy('b1', 1, 1)],
  });
  assert.deepEqual(warnings, ['[marine] Test buoys refresh failed: HTTP 503']);

  // A failed feed is left alone for 45 seconds, however often it is asked.
  time.advance(45 * SECOND - 1);
  assert.equal((await store.get('buoys')).stale, true);
  assert.equal((await store.get('buoys')).error, 'HTTP 503');
  assert.equal(loads.length, 2);

  time.advance(1);
  assert.equal((await store.get('buoys')).stale, true);
  assert.equal(loads.length, 3);

  time.advance(45 * SECOND);
  const recovered = await store.get('buoys');
  assert.equal(loads.length, 4);
  assert.equal(recovered.ok, true);
  assert.equal(recovered.stale, false);
  assert.equal(recovered.error, null);
  assert.equal(recovered.fetchedAt, time.now());
  assert.deepEqual(recovered.meta, { issued: 'second' });
  assert.deepEqual(recovered.features, [buoy('b2', 2, 2)]);
});

test('a dataset that has never loaded answers empty and is retried after a pause', async () => {
  const { dataset, loads } = scripted([
    new Error('getaddrinfo ENOTFOUND feeds.example.test'),
    [buoy('b1', 1, 1)],
  ]);
  const { store, time } = open([dataset]);

  const failed = await store.get('buoys');
  assert.equal(failed.ok, false);
  assert.equal(failed.stale, false);
  assert.equal(failed.fetchedAt, null);
  assert.equal(failed.error, 'getaddrinfo ENOTFOUND feeds.example.test');
  assert.deepEqual(failed.features, []);

  time.advance(44 * SECOND);
  assert.equal((await store.get('buoys')).ok, false);
  assert.equal(loads.length, 1);

  time.advance(SECOND);
  const loaded = await store.get('buoys');
  assert.equal(loads.length, 2);
  assert.equal(loaded.ok, true);
  assert.equal(loaded.error, null);
  assert.equal(loaded.features.length, 1);
});

test('a failure message is kept short, whatever was thrown', async () => {
  const long = scripted([new Error('x'.repeat(500))]);
  const text = scripted([() => Promise.reject('socket hang up')]);
  text.dataset.id = 'text';

  const { store } = open([long.dataset, text.dataset]);

  assert.equal((await store.get('buoys')).error.length, 160);
  assert.equal((await store.get('text')).error, 'socket hang up');
});

test('an answer older than its stale ceiling is dropped when a refresh fails', async () => {
  const { dataset } = scripted([[buoy('b1', 1, 1)], new Error('HTTP 502')], {
    staleMaxMs: 60 * MINUTE,
  });
  const { store, time } = open([dataset]);

  await store.get('buoys');
  time.advance(60 * MINUTE);
  const atCeiling = await store.get('buoys');
  assert.equal(atCeiling.stale, true);
  assert.equal(atCeiling.features.length, 1);

  time.advance(MINUTE);
  const past = await store.get('buoys');
  assert.deepEqual(past, {
    dataset: 'buoys',
    label: 'Test buoys',
    attribution: 'Test Buoy Office',
    refreshMs: 10 * MINUTE,
    fetchedAt: null,
    stale: false,
    ok: false,
    error: 'HTTP 502',
    meta: null,
    features: [],
  });
});

test('without a ceiling of its own a dataset serves stale for a week', async () => {
  const { dataset } = scripted([[buoy('b1', 1, 1)], new Error('HTTP 502')]);
  const { store, time } = open([dataset]);

  await store.get('buoys');
  time.advance(7 * DAY);
  assert.equal((await store.get('buoys')).features.length, 1);

  time.advance(MINUTE);
  const past = await store.get('buoys');
  assert.equal(past.features.length, 0);
  assert.equal(past.fetchedAt, null);
  assert.equal(past.stale, false);
});

test('a clock set back neither empties the cache nor stops it', async () => {
  const { dataset, loads } = scripted([
    [buoy('b1', 1, 1)],
    new Error('HTTP 502'),
    [buoy('b2', 2, 2)],
  ]);
  const { store, time } = open([dataset]);
  await store.get('buoys');

  time.advance(-SECOND);
  assert.equal((await store.get('buoys')).features[0].id, 'b1');
  assert.equal(loads.length, 1, 'a second is not an age');

  // It ran a day fast: the answer is dated tomorrow, and so is the failure.
  time.advance(-DAY);
  const failed = await store.get('buoys');
  assert.equal(loads.length, 2);
  assert.equal(failed.features[0].id, 'b1');
  time.advance(-DAY);
  assert.equal((await store.get('buoys')).features[0].id, 'b2');
});

test('one dataset failing leaves the others live', async () => {
  const good = scripted([[buoy('b1', 1, 1)]]);
  const bad = scripted([new Error('HTTP 500')], {
    id: 'tides',
    label: 'Test tides',
  });
  const { store } = open([good.dataset, bad.dataset]);

  const [buoys, tides] = await Promise.all([
    store.get('buoys'),
    store.get('tides'),
  ]);

  assert.equal(buoys.ok, true);
  assert.equal(buoys.features.length, 1);
  assert.equal(tides.ok, false);
  assert.equal(tides.error, 'HTTP 500');
});

// ── Coalescing ────────────────────────────────────────────────────────────

test('requests that arrive together share one load', async () => {
  const feed = deferred();
  const { dataset, loads } = scripted([() => feed.promise]);
  const { store } = open([dataset]);

  const pending = [
    store.get('buoys'),
    store.get('buoys'),
    store.get('buoys', new URLSearchParams({ bbox: '0,50,10,60' })),
  ];
  await tick();
  assert.equal(loads.length, 1);

  feed.resolve([buoy('b1', 3, 55), buoy('b2', -70, 40)]);
  const [first, second, narrowed] = await Promise.all(pending);

  assert.equal(loads.length, 1);
  assert.equal(first.features.length, 2);
  assert.equal(second.features.length, 2);
  // Each request still gets its own view of the shared answer.
  assert.deepEqual(
    narrowed.features.map((feature) => feature.id),
    ['b1'],
  );
});

test('requests for different areas load side by side', async () => {
  const { dataset, loads } = heldByArea();
  const { store } = open([dataset]);

  const pending = [
    store.get('wrecks', area('north-sea')),
    store.get('wrecks', area('north-sea')),
    store.get('wrecks', area('baltic')),
  ];
  await tick();
  assert.deepEqual(
    loads.map((load) => load.area),
    ['north-sea', 'baltic'],
  );
  // Each refresh has a signal of its own.
  assert.notEqual(loads[0].signal, loads[1].signal);

  for (const load of loads) load.resolve([buoy(`wreck:${load.area}`, 2, 54)]);
  const answers = await Promise.all(pending);
  assert.deepEqual(
    answers.map((answer) => answer.features[0].id),
    ['wreck:north-sea', 'wreck:north-sea', 'wreck:baltic'],
  );
});

// ── Callers that leave ────────────────────────────────────────────────────
//
// A refresh belongs to the cache, not to the request that started it. A
// whole-world refresh always runs to its end; one for an area or a point is
// given up only when nobody is waiting for it any more.

test('a whole-world refresh runs to its end after every caller has left', async () => {
  const feed = deferred();
  const { dataset, loads } = scripted([() => feed.promise]);
  const { store, warnings } = open([dataset]);
  const [one, two] = [new AbortController(), new AbortController()];

  const first = store.get('buoys', undefined, { signal: one.signal });
  const second = store.get('buoys', undefined, { signal: two.signal });
  await tick();
  assert.equal(loads.length, 1);

  one.abort();
  two.abort();

  // Whoever left is answered at once with the cache as it stands: empty.
  for (const answer of [await soon(first), await soon(second)])
    assert.deepEqual(answer, {
      dataset: 'buoys',
      label: 'Test buoys',
      attribution: 'Test Buoy Office',
      refreshMs: 10 * MINUTE,
      fetchedAt: null,
      stale: false,
      ok: false,
      error: null,
      meta: null,
      features: [],
    });
  assert.equal(loads[0].signal.aborted, false, 'the download carries on');

  // A reloaded page joins the refresh still in flight.
  const reloaded = store.get('buoys');
  assert.equal(await soon(reloaded), 'waiting');
  assert.equal(loads.length, 1);

  feed.resolve([buoy('b1', 1, 1)]);
  const answer = await reloaded;
  assert.equal(answer.ok, true);
  assert.equal(answer.fetchedAt, NOW);
  assert.deepEqual(answer.features, [buoy('b1', 1, 1)]);
  // And the cache is full for whoever asks next.
  assert.equal((await store.get('buoys')).features.length, 1);
  assert.equal(loads.length, 1);
  assert.deepEqual(warnings, []);
});

test('a caller that leaves during a refresh is answered with what the cache holds', async () => {
  const feed = deferred();
  const { dataset, loads } = scripted([[buoy('b1', 1, 1)], () => feed.promise]);
  const { store, time } = open([dataset]);
  await store.get('buoys');
  time.advance(10 * MINUTE);

  const leaving = new AbortController();
  const pending = store.get('buoys', undefined, { signal: leaving.signal });
  await tick();
  assert.equal(loads.length, 2);
  leaving.abort();

  const early = await soon(pending);
  assert.equal(early.fetchedAt, NOW);
  assert.equal(early.ok, true);
  assert.deepEqual(early.features, [buoy('b1', 1, 1)]);

  feed.resolve([buoy('b1', 1, 1), buoy('b2', 2, 2)]);
  const refreshed = await store.get('buoys');
  assert.equal(refreshed.fetchedAt, NOW + 10 * MINUTE);
  assert.equal(refreshed.features.length, 2);
  assert.equal(loads.length, 2);
});

test('a request whose caller has already gone still starts a whole-world refresh', async () => {
  const feed = deferred();
  const { dataset, loads } = scripted([() => feed.promise]);
  const { store } = open([dataset]);

  const answer = await soon(
    store.get('buoys', undefined, { signal: AbortSignal.abort() }),
  );

  assert.equal(answer.ok, false);
  assert.equal(answer.error, null);
  assert.deepEqual(answer.features, []);
  assert.equal(loads.length, 1);
  assert.equal(loads[0].signal.aborted, false);

  feed.resolve([buoy('b1', 1, 1)]);
  assert.equal((await store.get('buoys')).features.length, 1);
  assert.equal(loads.length, 1);
});

test('one caller leaving does not fail the load another is waiting on', async () => {
  const feed = deferred();
  const { dataset, loads } = scripted([
    // A load that would fail the moment its signal aborted.
    ({ signal }) =>
      new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), {
          once: true,
        });
        feed.promise.then(resolve);
      }),
  ]);
  const { store, warnings } = open([dataset]);

  const leaving = new AbortController();
  const first = store.get('buoys', undefined, { signal: leaving.signal });
  const waiting = store.get('buoys', undefined, {
    signal: new AbortController().signal,
  });
  await tick();
  leaving.abort();
  assert.equal((await soon(first)).ok, false);
  assert.equal(await soon(waiting), 'waiting');

  feed.resolve([buoy('b1', 1, 1)]);
  const answer = await waiting;

  assert.equal(answer.ok, true);
  assert.equal(answer.features.length, 1);
  assert.equal(loads.length, 1);
  assert.deepEqual(warnings, []);
});

test('a keyed refresh is given up when its only caller leaves, and no failure is remembered', async () => {
  const { dataset, loads } = heldByArea();
  const { store, warnings } = open([dataset]);
  const leaving = new AbortController();
  const reason = new Error('the client closed the connection');

  const first = store.get('wrecks', area('north-sea'), {
    signal: leaving.signal,
  });
  const elsewhere = store.get('wrecks', area('baltic'), {
    signal: new AbortController().signal,
  });
  await tick();
  assert.deepEqual(
    loads.map((load) => load.area),
    ['north-sea', 'baltic'],
  );
  assert.equal(loads[0].signal.aborted, false);

  leaving.abort(reason);

  assert.equal(loads[0].signal.aborted, true);
  assert.equal(loads[0].signal.reason, reason);
  assert.equal(loads[1].signal.aborted, false, 'another area is not touched');
  assert.deepEqual(await soon(first), {
    dataset: 'wrecks',
    label: 'Test wrecks',
    attribution: 'Test Hydrographic Office',
    refreshMs: 10 * MINUTE,
    fetchedAt: null,
    stale: false,
    ok: false,
    error: null,
    meta: null,
    features: [],
  });

  // The next request does not join a refresh on its way out, and has no
  // failure to wait out either: it loads again at once.
  const next = store.get('wrecks', area('north-sea'));
  await tick();
  assert.equal(loads.length, 3);
  assert.equal(loads[2].area, 'north-sea');
  assert.equal(loads[2].signal.aborted, false);

  // However the abandoned request ends, it is not the feed's failure.
  loads[0].reject(new Error('socket hang up'));
  await tick();
  assert.deepEqual(warnings, []);

  loads[2].resolve([buoy('wreck:north-sea', 2, 54)]);
  const answer = await next;
  assert.equal(answer.ok, true);
  assert.equal(answer.error, null);
  assert.deepEqual(answer.features, [buoy('wreck:north-sea', 2, 54)]);

  loads[1].resolve([buoy('wreck:baltic', 19, 57)]);
  assert.equal((await elsewhere).features[0].id, 'wreck:baltic');
});

test('what a refresh given up still brings back is not an answer', async () => {
  const { dataset, loads } = heldByArea();
  const { store } = open([dataset]);
  const leaving = new AbortController();
  const first = store.get('wrecks', area('north-sea'), {
    signal: leaving.signal,
  });
  await tick();
  leaving.abort();
  await first;
  // A loader that reads several things answers with those it had by then.
  loads[0].resolve([buoy('half', 2, 54)]);
  await tick();

  const next = store.get('wrecks', area('north-sea'));
  await tick();
  assert.equal(loads.length, 2, 'the next caller loads it whole');
  loads[1].resolve([buoy('half', 2, 54), buoy('other-half', 3, 54)]);
  assert.equal((await next).features.length, 2);
});

test('a keyed refresh carries on while another caller is still waiting', async () => {
  const { dataset, loads } = heldByArea();
  const { store } = open([dataset]);
  const [one, two] = [new AbortController(), new AbortController()];
  const ask = (caller) =>
    store.get('wrecks', area('north-sea'), { signal: caller.signal });

  const first = ask(one);
  const second = ask(two);
  await tick();
  assert.equal(loads.length, 1);

  one.abort();

  assert.equal(loads[0].signal.aborted, false);
  assert.equal((await soon(first)).ok, false);
  assert.equal(await soon(second), 'waiting');

  loads[0].resolve([buoy('wreck:north-sea', 2, 54)]);
  const answer = await second;
  assert.equal(answer.ok, true);
  assert.deepEqual(answer.features, [buoy('wreck:north-sea', 2, 54)]);
  assert.equal(loads.length, 1);
});

test('the last caller to leave gives a keyed refresh up, with its own reason', async () => {
  const { dataset, loads } = heldByArea();
  const { store, warnings } = open([dataset]);
  const [one, two] = [new AbortController(), new AbortController()];
  const reasons = [
    new Error('the first client left'),
    new Error('the second client left'),
  ];
  const pending = [one, two].map((caller) =>
    store.get('wrecks', area('north-sea'), { signal: caller.signal }),
  );
  await tick();

  one.abort(reasons[0]);
  assert.equal(loads[0].signal.aborted, false);
  two.abort(reasons[1]);
  assert.equal(loads[0].signal.aborted, true);
  assert.equal(loads[0].signal.reason, reasons[1]);

  for (const request of pending) {
    const answer = await soon(request);
    assert.equal(answer.ok, false);
    assert.equal(answer.error, null);
  }
  loads[0].reject(loads[0].signal.reason);
  await tick();
  assert.deepEqual(warnings, []);
  assert.equal(loads.length, 1);
});

test('a caller that cannot leave keeps a keyed refresh going', async () => {
  // A tool asks without a signal; a browser request shares its refresh.
  for (const toolFirst of [true, false]) {
    const { dataset, loads } = heldByArea();
    const { store } = open([dataset]);
    const browser = new AbortController();
    const fromTool = () => store.get('wrecks', area('north-sea'));
    const fromPage = () =>
      store.get('wrecks', area('north-sea'), { signal: browser.signal });

    const tool = toolFirst ? fromTool() : null;
    const page = fromPage();
    const late = toolFirst ? tool : fromTool();
    await tick();
    assert.equal(loads.length, 1);

    browser.abort();

    assert.equal(loads[0].signal.aborted, false, `tool first: ${toolFirst}`);
    assert.equal((await soon(page)).ok, false);
    loads[0].resolve([buoy('wreck:north-sea', 2, 54)]);
    assert.equal((await late).ok, true);
    assert.equal(loads.length, 1);
  }
});

test('a keyed request whose caller has already gone is answered at once and nothing is remembered', async () => {
  const { dataset, loads } = heldByArea();
  const { store, warnings } = open([dataset]);
  const reason = new Error('gone before the request was read');

  const answer = await soon(
    store.get('wrecks', area('north-sea'), {
      signal: AbortSignal.abort(reason),
    }),
  );

  assert.equal(answer.ok, false);
  assert.equal(answer.error, null);
  assert.equal(answer.fetchedAt, null);
  assert.deepEqual(answer.features, []);
  // Whatever it started was told to stop, for that caller's reason.
  for (const load of loads) {
    assert.equal(load.signal.aborted, true);
    assert.equal(load.signal.reason, reason);
    load.reject(reason);
  }
  await tick();
  assert.deepEqual(warnings, []);

  const started = loads.length;
  const next = store.get('wrecks', area('north-sea'));
  await tick();
  assert.equal(loads.length, started + 1, 'the next request loads afresh');
  loads.at(-1).resolve([buoy('wreck:north-sea', 2, 54)]);
  assert.equal((await next).ok, true);
});

test('a caller that has already gone does not disturb a refresh others wait on', async () => {
  const { dataset, loads } = heldByArea();
  const { store } = open([dataset]);
  const waiting = store.get('wrecks', area('north-sea'), {
    signal: new AbortController().signal,
  });
  await tick();

  const gone = await soon(
    store.get('wrecks', area('north-sea'), { signal: AbortSignal.abort() }),
  );

  assert.equal(gone.ok, false);
  assert.equal(gone.error, null);
  assert.equal(loads.length, 1);
  assert.equal(loads[0].signal.aborted, false);
  loads[0].resolve([buoy('wreck:north-sea', 2, 54)]);
  assert.equal((await waiting).ok, true);
});

test('a keyed refresh that fails upstream is still remembered for 45 seconds', async () => {
  const { dataset, loads } = heldByArea();
  const { store, time, warnings } = open([dataset]);
  const caller = new AbortController();
  const ask = (options) => store.get('wrecks', area('north-sea'), options);

  const pending = ask({ signal: caller.signal });
  await tick();
  loads[0].reject(new Error('HTTP 503'));
  const failed = await pending;

  assert.equal(failed.ok, false);
  assert.equal(failed.error, 'HTTP 503');
  assert.deepEqual(warnings, ['[marine] Test wrecks refresh failed: HTTP 503']);
  // The feed failed while it was being waited for: the caller leaving
  // afterwards does not excuse it.
  caller.abort();
  time.advance(45 * SECOND - 1);
  assert.equal((await ask()).error, 'HTTP 503');
  assert.equal(loads.length, 1);

  time.advance(1);
  const retried = ask();
  await tick();
  assert.equal(loads.length, 2);
  loads[1].resolve([buoy('wreck:north-sea', 2, 54)]);
  assert.equal((await retried).ok, true);
});

// ── Queries and keyed answers ─────────────────────────────────────────────

test('a dataset with a query keeps one answer per key and hands the load its arguments', async () => {
  const { dataset, loads } = byArea();
  const { store, time } = open([dataset]);

  const northSea = await store.get('wrecks', area('north-sea'));
  const baltic = await store.get('wrecks', area('baltic'));
  const again = await store.get('wrecks', area('north-sea'));

  assert.deepEqual(loads, [
    { key: 'north-sea', area: 'north-sea' },
    { key: 'baltic', area: 'baltic' },
  ]);
  assert.equal(northSea.features[0].id, 'wreck:north-sea');
  assert.equal(baltic.features[0].id, 'wreck:baltic');
  assert.deepEqual(again, northSea);

  // Each key ages on its own clock.
  time.advance(10 * MINUTE);
  await store.get('wrecks', area('baltic'));
  assert.equal(loads.length, 3);
  assert.deepEqual(loads[2], { key: 'baltic', area: 'baltic' });
});

test('a keyed answer is returned whole, whatever box the request names', async () => {
  const { dataset } = byArea();
  const { store } = open([dataset]);

  const answer = await store.get(
    'wrecks',
    new URLSearchParams({ area: 'north-sea', bbox: '100,-10,110,0' }),
  );

  assert.equal(answer.features.length, 1);
});

test('a request the dataset refuses is thrown before anything loads', async () => {
  const { dataset, loads } = byArea();
  const { store } = open([dataset]);

  await assert.rejects(store.get('wrecks'), (error) => {
    assert.equal(error.queryError, true);
    assert.equal(error.code, 'area_required');
    assert.equal(error.message, 'Name an area');
    assert.equal(error.status, 400);
    return true;
  });
  assert.equal(loads.length, 0);
});

test('a query that names no key is an invalid request', async () => {
  for (const args of [undefined, null, {}, { key: '' }, { key: 7 }, 'world']) {
    const { dataset, loads } = byArea({ query: () => args });
    const { store } = open([dataset]);

    await assert.rejects(
      store.get('wrecks', area('north-sea')),
      { code: 'invalid_query', queryError: true, status: 400 },
      JSON.stringify(args),
    );
    assert.equal(loads.length, 0);
  }
});

test('the oldest unused keys leave when a dataset holds too many', async () => {
  const { dataset, loads } = byArea({ maxEntries: 2 });
  const { store } = open([dataset]);
  const ask = (name) => store.get('wrecks', area(name));
  const loaded = () => loads.map((args) => args.area).join(' ');

  await ask('a');
  await ask('b');
  // Asking for `a` again makes `b` the one that has waited longest.
  await ask('a');
  await ask('c');
  assert.equal(loaded(), 'a b c');

  await ask('a');
  assert.equal(loaded(), 'a b c', 'a recently used key is still held');
  await ask('b');
  assert.equal(loaded(), 'a b c b', 'the evicted key loads again');
});

test('a dataset holds forty-eight keyed answers unless it says otherwise', async () => {
  const { dataset, loads } = byArea();
  const { store } = open([dataset]);

  for (let index = 0; index < 48; index += 1)
    await store.get('wrecks', area(`area-${index}`));
  await store.get('wrecks', area('area-0'));
  assert.equal(loads.length, 48);

  await store.get('wrecks', area('one-more'));
  await store.get('wrecks', area('area-1'));
  assert.equal(loads.length, 50);
});

test('an answer still on its way is never the one to leave', async () => {
  const { dataset, loads } = heldByArea();
  dataset.maxEntries = 2;
  const { store } = open([dataset]);
  const names = ['a', 'b', 'c', 'd'];
  const pending = names.map((name) => store.get('wrecks', area(name)));
  await tick();
  for (const load of loads) load.resolve([buoy(`wreck:${load.area}`, 2, 54)]);

  assert.deepEqual(
    (await Promise.all(pending)).map((answer) => answer.features[0]?.id),
    names.map((name) => `wreck:${name}`),
  );
});

test('an answer that holds nothing leaves before one that does', async () => {
  const { dataset, loads } = byArea({ maxEntries: 2 });
  const { store } = open([dataset]);
  await store.get('wrecks', area('a'));
  // Views panned past: each is asked for and given up before it answers.
  for (const name of ['b', 'c', 'd'])
    await store.get('wrecks', area(name), { signal: AbortSignal.abort() });
  await tick();

  const started = loads.length;
  assert.equal((await store.get('wrecks', area('a'))).ok, true);
  assert.equal(loads.length, started, 'the one good answer is still held');
});

test('a dataset switched off answers disabled without loading', async () => {
  const { dataset, loads } = scripted([[buoy('b1', 1, 1)]], {
    enabled: (env) => env.SEA_BUOYS !== 'off',
  });

  const off = open([dataset], { store: { env: { SEA_BUOYS: 'off' } } });
  assert.deepEqual(await off.store.get('buoys'), {
    dataset: 'buoys',
    label: 'Test buoys',
    attribution: 'Test Buoy Office',
    refreshMs: 10 * MINUTE,
    fetchedAt: null,
    stale: false,
    ok: false,
    error: 'disabled',
    meta: null,
    features: [],
  });
  assert.equal(loads.length, 0);
  assert.equal(off.store.describe()[0].enabled, false);

  const on = open([dataset], { store: { env: {} } });
  assert.equal((await on.store.get('buoys')).ok, true);
  assert.equal(loads.length, 1);
  assert.equal(on.store.describe()[0].enabled, true);
});

test('a dataset whose switch answers nothing counts as on', async () => {
  const { dataset, loads } = scripted([[buoy('b1', 1, 1)]], {
    enabled: () => undefined,
  });
  const { store } = open([dataset]);

  assert.equal((await store.get('buoys')).ok, true);
  assert.equal(loads.length, 1);
  assert.equal(store.describe()[0].enabled, true);
});

// ── Narrowing a whole-world answer ────────────────────────────────────────

test('a whole-world answer is narrowed to the box a request names', async () => {
  const pipeline = {
    id: 'pipe',
    kind: 'gas',
    name: 'Trunk line',
    // Its label sits outside the box; the line itself runs through it.
    lat: 59,
    lon: 30,
    geometry: {
      type: 'lines',
      paths: [
        [
          [-20, 50],
          [2, 54],
          [40, 60],
        ],
      ],
    },
    props: {},
  };
  const basin = {
    id: 'basin',
    kind: 'military',
    name: 'Exercise area',
    lat: 55,
    lon: 5,
    geometry: {
      type: 'areas',
      rings: [
        [
          [-30, 30],
          [30, 30],
          [30, 70],
          [-30, 70],
          [-30, 30],
        ],
      ],
    },
    props: {},
  };
  const farLine = {
    id: 'far-pipe',
    kind: 'oil',
    name: 'Gulf line',
    lat: 28,
    lon: -90,
    geometry: {
      type: 'lines',
      paths: [
        [
          [-92, 27],
          [-88, 29],
        ],
      ],
    },
    props: {},
  };
  const { dataset, loads } = scripted([
    [
      buoy('inside', 3, 55),
      buoy('on-the-edge', 10, 60),
      buoy('far', -70, 40),
      pipeline,
      basin,
      farLine,
    ],
  ]);
  const { store } = open([dataset]);
  const ids = async (query) =>
    (await store.get('buoys', new URLSearchParams(query))).features.map(
      (feature) => feature.id,
    );

  assert.deepEqual(await ids({ bbox: '0,50,10,60' }), [
    'inside',
    'on-the-edge',
    'pipe',
    'basin',
  ]);
  assert.deepEqual(await ids({ bbox: '-95,25,-85,30' }), ['far-pipe']);
  assert.deepEqual(await ids({ bbox: '100,-40,120,-20' }), []);
  // No box answers everything; one that cannot be read answers nothing.
  assert.equal((await ids({})).length, 6);
  for (const bbox of ['north-sea', '10,60,0,50', '0,50,10'])
    await assert.rejects(ids({ bbox }), {
      queryError: true,
      status: 400,
      code: 'bbox_invalid',
      message: 'bbox is west,south,east,north',
    });
  // Narrowing never costs a second load.
  assert.equal(loads.length, 1);
});

test('a box across the antimeridian is narrowed to both its sides', async () => {
  const { dataset } = scripted([
    [
      buoy('fiji', 178, -18),
      buoy('tonga', -175, -20),
      buoy('hawaii', -157, 21),
      buoy('coral-sea', 155, -18),
    ],
  ]);
  const { store } = open([dataset]);
  const { features } = await store.get(
    'buoys',
    new URLSearchParams({ bbox: '170,-30,-170,-10' }),
  );

  assert.deepEqual(
    features.map((feature) => feature.id),
    ['fiji', 'tonga'],
  );
});

// ── Doubtful answers ──────────────────────────────────────────────────────

test('a partial load does not replace a complete answer that is recent', async () => {
  const some = { features: [buoy('a', 1, 1)], partial: true };
  const { dataset, loads } = scripted([
    [buoy('a', 1, 1), buoy('b', 2, 2)],
    some,
    [buoy('a', 1, 1), buoy('b', 2, 2), buoy('c', 3, 3)],
  ]);
  const { store, time } = open([dataset]);

  const whole = await store.get('buoys');
  assert.equal('partial' in whole, false);

  time.advance(10 * MINUTE);
  const held = await store.get('buoys');
  assert.equal(held.features.length, 2);
  assert.equal(held.stale, true);
  assert.equal(held.error, 'Some of its sources did not answer');
  assert.equal(held.fetchedAt, NOW);

  // Asked again soon, not at the next refresh; and not at once, for all its
  // other sources are read again too.
  time.advance(5 * MINUTE - 1);
  await store.get('buoys');
  assert.equal(loads.length, 2);
  time.advance(1);
  const again = await store.get('buoys');
  assert.equal(again.features.length, 3);
  assert.equal(again.stale, false);
  assert.equal(again.error, null);
  assert.equal(loads.length, 3);
});

test('a source that stays partial is taken as it is after three refreshes', async () => {
  const { dataset } = scripted([
    [buoy('a', 1, 1), buoy('b', 2, 2)],
    { features: [buoy('a', 1, 1)], partial: true },
  ]);
  const { store, time } = open([dataset]);
  await store.get('buoys');

  time.advance(29 * MINUTE);
  assert.equal((await store.get('buoys')).features.length, 2);
  time.advance(5 * MINUTE);
  const answer = await store.get('buoys');
  assert.equal(answer.features.length, 1);
  assert.equal(answer.ok, true);
  assert.equal(answer.stale, false);
  assert.equal(answer.partial, true);
});

test('a partial first answer is served, said to be partial and soon completed', async (t) => {
  const cacheDir = await temporaryDirectory(t);
  const { dataset, loads } = scripted(
    [
      { features: [buoy('a', 1, 1)], partial: true },
      { features: [buoy('a', 1, 1), buoy('b', 2, 2)], partial: false },
    ],
    { refreshMs: DAY, persist: true },
  );
  const { store, time } = open([dataset], {
    store: { cacheDir, persist: true },
  });

  const first = await store.get('buoys');
  assert.equal(first.ok, true);
  assert.equal(first.partial, true);
  assert.equal(first.features.length, 1);
  // A restart would take the disk copy for the whole answer.
  assert.deepEqual(await readdir(cacheDir), []);

  time.advance(5 * MINUTE - 3 * SECOND);
  await store.get('buoys');
  assert.equal(loads.length, 1);
  time.advance(3 * SECOND);
  const second = await store.get('buoys');
  assert.equal(loads.length, 2);
  assert.equal('partial' in second, false);
  assert.equal(second.features.length, 2);
  assert.deepEqual(await readdir(cacheDir), ['buoys.json']);
});

test('a partial answer is not given up for a poorer one', async () => {
  const some = (...ids) => ({
    features: ids.map((id) => buoy(id, 1, 1)),
    partial: true,
  });
  const { dataset } = scripted([
    some('a', 'b', 'c'),
    some('a'),
    some('a', 'b', 'c', 'd'),
  ]);
  const { store, time } = open([dataset]);
  await store.get('buoys');

  time.advance(5 * MINUTE);
  const held = await store.get('buoys');
  assert.equal(held.features.length, 3);
  assert.equal(held.partial, true);
  assert.equal(held.stale, true);
  time.advance(5 * MINUTE);
  const richer = await store.get('buoys');
  assert.equal(richer.features.length, 4);
  assert.equal(richer.stale, false);
});

/**
 * Warnings of two offices, told apart. `said` is what each answers now, or
 * an Error when it does not.
 */
function offices(said) {
  return {
    id: 'warnings',
    label: 'Test warnings',
    refreshMs: 10 * MINUTE,
    staleMaxMs: 60 * MINUTE,
    async load() {
      const silent = Object.keys(said).filter(
        (office) => said[office] instanceof Error,
      );
      return {
        features: Object.values(said).flatMap((answer) =>
          answer instanceof Error ? [] : answer,
        ),
        partial: silent.length > 0,
        keep: (feature) => silent.includes(feature.props.office),
      };
    },
  };
}
const warning = (id, office) => ({ ...buoy(id, 1, 1), props: { office } });
const idsOf = (answer) => answer.features.map((feature) => feature.id).sort();

test('news of one source does not wait for another that is silent', async () => {
  const said = {
    north: [warning('gale', 'north')],
    south: [warning('storm', 'south'), warning('squall', 'south')],
  };
  const { store, time } = open([offices(said)]);
  assert.deepEqual(idsOf(await store.get('warnings')), [
    'gale',
    'squall',
    'storm',
  ]);

  said.north = new Error('HTTP 503');
  said.south = [warning('storm', 'south'), warning('tsunami', 'south')];
  time.advance(10 * MINUTE);
  const answer = await store.get('warnings');
  // The new one is there at once and the one that ended is gone; what the
  // silent office said last still stands.
  assert.deepEqual(idsOf(answer), ['gale', 'storm', 'tsunami']);
  assert.equal(answer.ok, true);
  assert.equal(answer.stale, false);
  assert.equal(answer.partial, true);
  assert.equal(answer.fetchedAt, time.now());

  // It stands for as long as a failed refresh would have served it.
  for (let minute = 15; minute <= 60; minute += 5) {
    time.advance(5 * MINUTE);
    assert.ok(idsOf(await store.get('warnings')).includes('gale'), minute);
  }
  time.advance(10 * MINUTE);
  const later = await store.get('warnings');
  assert.deepEqual(idsOf(later), ['storm', 'tsunami']);
  assert.equal(later.partial, true);

  said.north = [];
  time.advance(60 * MINUTE);
  const whole = await store.get('warnings');
  assert.deepEqual(idsOf(whole), ['storm', 'tsunami']);
  assert.equal('partial' in whole, false);
});

test('a dataset does not end while its last answer may still be served', async () => {
  const many = Array.from({ length: 20 }, (_, index) =>
    buoy(`b${index}`, index, index),
  );
  const { dataset } = scripted([many, []], { staleMaxMs: 60 * MINUTE });
  const { store, time } = open([dataset]);
  await store.get('buoys');

  time.advance(10 * MINUTE);
  const held = await store.get('buoys');
  assert.equal(held.features.length, 20);
  assert.equal(held.stale, true);
  assert.equal(held.error, 'The source answered with nothing');

  // However often it is asked: an outage may last longer than a few refreshes.
  time.advance(50 * MINUTE);
  assert.equal((await store.get('buoys')).features.length, 20);

  // Past its ceiling the old answer goes, and then there is nothing.
  time.advance(6 * MINUTE);
  const ended = await store.get('buoys');
  assert.deepEqual(ended.features, []);
  assert.equal(ended.ok, true);
  assert.equal(ended.stale, false);
});

test('a standing record does not end however short it is; a warning does', async (t) => {
  const cacheDir = await temporaryDirectory(t);
  const record = scripted([[buoy('a', 1, 1)], []], {
    id: 'record',
    persist: true,
  });
  const warnings = scripted([[buoy('gale', 1, 1)], []], { id: 'warnings' });
  const { store, time } = open([record.dataset, warnings.dataset], {
    store: { cacheDir, persist: true },
  });
  await store.get('record');
  await store.get('warnings');

  time.advance(10 * MINUTE);
  assert.equal((await store.get('record')).features.length, 1);
  const calm = await store.get('warnings');
  assert.deepEqual(calm.features, []);
  assert.equal(calm.ok, true);
});

test('a standing record with nothing in it is soon asked for again, and not kept', async (t) => {
  const cacheDir = await temporaryDirectory(t);
  const { dataset, loads } = scripted([[], [buoy('a', 1, 1)], []], {
    refreshMs: 7 * DAY,
    persist: true,
  });
  const time = clock();
  const start = () =>
    open([dataset], { time, store: { cacheDir, persist: true } }).store;
  const store = start();

  const first = await store.get('buoys');
  assert.deepEqual(first.features, []);
  assert.equal(first.ok, true);
  assert.equal('partial' in first, false, 'it may be out of season');
  assert.deepEqual(await readdir(cacheDir), []);

  time.advance(5 * MINUTE);
  assert.equal((await store.get('buoys')).features.length, 1);
  assert.deepEqual(await readdir(cacheDir), ['buoys.json']);

  // Weeks later, after a restart, one empty answer changes nothing.
  time.advance(6 * DAY);
  await store.get('buoys');
  time.advance(DAY);
  const held = await start().get('buoys');
  assert.equal(loads.length, 3);
  assert.equal(held.features.length, 1);
  assert.equal(held.stale, true);
  assert.equal(
    JSON.parse(await readFile(path.join(cacheDir, 'buoys.json'), 'utf8'))
      .features.length,
    1,
  );
});

test('an area may hold nothing the next time it is asked for', async () => {
  let wrecks = 30;
  const { dataset } = byArea({
    load: async () =>
      Array.from({ length: wrecks }, (_, index) => buoy(`w${index}`, 2, 54)),
  });
  const { store, time } = open([dataset]);
  const area = new URLSearchParams({ area: 'dogger' });
  await store.get('wrecks', area);

  wrecks = 0;
  time.advance(10 * MINUTE);
  const answer = await store.get('wrecks', area);
  assert.deepEqual(answer.features, []);
  assert.equal(answer.ok, true);
});

// ── A fault that stays ────────────────────────────────────────────────────

/** The waits between a dataset's loads, asked every `step` without end. */
async function waitsBetweenLoads(answers, overrides, count, step = SECOND) {
  const at = [];
  const time = clock();
  const { dataset } = scripted(
    answers.map((answer) => () => {
      at.push(time.now());
      if (answer instanceof Error) throw answer;
      return answer;
    }),
    overrides,
  );
  const { store } = open([dataset], { time });
  while (at.length <= count) {
    await store.get('buoys');
    time.advance(step);
  }
  return at.slice(1).map((later, index) => later - at[index]);
}

test('a source that keeps failing is asked less and less often', async () => {
  const down = [new Error('HTTP 500')];
  const seconds = (waits) => waits.map((wait) => wait / SECOND);

  assert.deepEqual(
    seconds(await waitsBetweenLoads(down, { refreshMs: DAY }, 10)),
    [45, 45, 45, 90, 180, 360, 720, 900, 900, 900],
  );
  // Never less often than when it works.
  assert.deepEqual(
    seconds(await waitsBetweenLoads(down, { refreshMs: 5 * MINUTE }, 7)),
    [45, 45, 45, 90, 180, 300, 300],
  );
  // One good answer and it is trusted again.
  assert.deepEqual(
    seconds(
      await waitsBetweenLoads(
        [...Array(5).fill(down[0]), [buoy('a', 1, 1)], down[0]],
        { refreshMs: 5 * MINUTE },
        8,
      ),
    ),
    [45, 45, 45, 90, 180, 298, 45, 45],
  );
});

test('an answer that keeps lacking a source is asked for less and less often', async () => {
  const minutes = (waits) => waits.map((wait) => wait / MINUTE);
  const some = { features: [buoy('a', 1, 1)], partial: true };
  const weekly = { refreshMs: 7 * DAY };

  // Each of these may be a large download.
  assert.deepEqual(
    minutes(await waitsBetweenLoads([some], weekly, 10, MINUTE)),
    [5, 5, 5, 10, 20, 40, 80, 160, 320, 360],
  );
  // Refused in favour of a complete answer, or taken: the same.
  assert.deepEqual(
    minutes(
      await waitsBetweenLoads(
        [[buoy('a', 1, 1), buoy('b', 2, 2)], some],
        weekly,
        6,
        MINUTE,
      ),
    ),
    [7 * 24 * 60, 5, 5, 5, 10, 20],
  );
});

// ── A source that asks to be left alone ───────────────────────────────────

const refusal = (status, retryAfterMs = null) =>
  Object.assign(new Error(`HTTP ${status}`), { status, retryAfterMs });

test('a source that is asked too often is left alone for every area', async () => {
  let busy = true;
  const asked = [];
  const { dataset } = byArea({
    async load({ args }) {
      asked.push(args.area);
      if (busy) throw refusal(429, 120 * SECOND);
      return [buoy(`wreck:${args.area}`, 2, 54)];
    },
  });
  const { store, time } = open([dataset]);
  const ask = (area) => store.get('wrecks', new URLSearchParams({ area }));

  assert.equal((await ask('dogger')).error, 'HTTP 429');
  const other = await ask('solent');
  assert.equal(other.ok, false);
  assert.equal(other.error, 'HTTP 429');
  assert.deepEqual(asked, ['dogger'], 'the second area is not asked for');

  busy = false;
  time.advance(120 * SECOND - 1);
  await ask('solent');
  assert.deepEqual(asked, ['dogger']);
  time.advance(1);
  assert.equal((await ask('solent')).features.length, 1);
  assert.deepEqual(asked, ['dogger', 'solent']);
});

test('how long a source is left alone has bounds, and a default', async () => {
  const waits = async (error) => {
    const { dataset, loads } = scripted([error, [buoy('a', 1, 1)]]);
    const { store, time } = open([dataset]);
    await store.get('buoys');
    let waited = 0;
    while (loads.length < 2) {
      time.advance(SECOND);
      waited += SECOND;
      await store.get('buoys');
    }
    return waited;
  };

  // Never sooner than any other failure is retried.
  assert.equal(await waits(refusal(429, 1)), 45 * SECOND);
  assert.equal(await waits(refusal(429)), 60 * SECOND);
  assert.equal(await waits(refusal(429, DAY)), 15 * MINUTE);
  // Closed for now, and for how long: the same. Closed alone: a failure.
  assert.equal(await waits(refusal(503, 90 * SECOND)), 90 * SECOND);
  assert.equal(await waits(refusal(503)), 45 * SECOND);
});

test('a host that refuses one dataset is not asked by any other', async () => {
  const asked = [];
  const reading = (id, url, options = {}) => ({
    id,
    label: id,
    refreshMs: 10 * MINUTE,
    async load({ fetchUpstream }) {
      const rows = await fetchUpstream(url).catch((error) => {
        if (options.swallows) return null;
        throw error;
      });
      return { features: rows ?? [], partial: rows === null };
    },
  });
  const { store, time } = open(
    [
      // Its loader says nothing of the refusal, only that something is missing.
      reading('cables', 'https://busy.example.test/cables', { swallows: true }),
      reading('pipes', 'https://busy.example.test/pipes'),
      reading('ports', 'https://calm.example.test/ports'),
    ],
    {
      store: {
        fetchImpl: async (url) => {
          asked.push(new URL(url).pathname);
          return asked.length === 1
            ? new Response('', {
                status: 429,
                headers: { 'retry-after': '600' },
              })
            : new Response(JSON.stringify([buoy('a', 1, 1)]));
        },
      },
    },
  );

  assert.equal((await store.get('cables')).partial, true);
  const pipes = await store.get('pipes');
  assert.equal(pipes.ok, false);
  assert.equal(pipes.error, 'HTTP 429');
  assert.equal((await store.get('ports')).ok, true);
  time.advance(9 * MINUTE);
  await store.get('cables');
  await store.get('pipes');
  assert.deepEqual(asked, ['/cables', '/ports']);

  time.advance(MINUTE);
  assert.equal((await store.get('pipes')).ok, true);
  time.advance(5 * MINUTE);
  assert.equal('partial' in (await store.get('cables')), false);
  assert.deepEqual(asked, ['/cables', '/ports', '/pipes', '/cables']);
});

test('a second refusal does not shorten what the first one asked for', async () => {
  const { dataset, loads } = heldByArea();
  const { store, time } = open([dataset]);
  const pending = ['dogger', 'solent'].map((name) =>
    store.get('wrecks', area(name)),
  );
  await tick();
  loads[0].reject(refusal(429, 10 * MINUTE));
  loads[1].reject(refusal(429));
  await Promise.all(pending);

  time.advance(10 * MINUTE - 1);
  await store.get('wrecks', area('fisher'));
  assert.equal(loads.length, 2);
  time.advance(1);
  void store.get('wrecks', area('fisher'));
  await tick();
  assert.equal(loads.length, 3);
});

test('an answer past its ceiling goes even while its source is left alone', async () => {
  const { dataset } = scripted(
    [[buoy('b1', 1, 1)], refusal(429, 15 * MINUTE)],
    { staleMaxMs: 60 * MINUTE },
  );
  const { store, time } = open([dataset]);
  await store.get('buoys');
  time.advance(55 * MINUTE);
  assert.equal((await store.get('buoys')).stale, true);

  time.advance(6 * MINUTE);
  const past = await store.get('buoys');
  assert.deepEqual(past.features, []);
  assert.equal(past.fetchedAt, null);
  assert.equal(past.stale, false);
  assert.equal(past.error, 'HTTP 429');
});

test('an answer past its time is stale while its source is left alone', async () => {
  let busy = false;
  const { dataset } = byArea({
    async load({ args }) {
      if (busy) throw refusal(429, 10 * MINUTE);
      return [buoy(`wreck:${args.area}`, 2, 54)];
    },
  });
  const { store, time } = open([dataset]);
  const ask = (area) => store.get('wrecks', new URLSearchParams({ area }));
  await ask('dogger');
  time.advance(5 * MINUTE);
  await ask('solent');

  busy = true;
  time.advance(5 * MINUTE);
  await ask('dogger');
  // Half its time left: nothing is owed yet.
  assert.equal((await ask('solent')).stale, false);
  time.advance(5 * MINUTE);
  const solent = await ask('solent');
  assert.equal(solent.stale, true);
  assert.equal(solent.ok, false);
  assert.equal(solent.error, 'HTTP 429');
  assert.equal(solent.features.length, 1);
});

// ── Slow refreshes ────────────────────────────────────────────────────────

/** A load that answers when told to. */
function gated() {
  const waiting = [];
  return {
    load: () => new Promise((resolve) => waiting.push(resolve)),
    answer: (features) => waiting.shift()(features),
    waiting,
  };
}

test('a slow refresh does not hold up an answer already in hand', async () => {
  const slow = gated();
  const { dataset, loads } = scripted([[buoy('old', 1, 1)], slow.load]);
  const { store, time } = open([dataset], { store: { heldWaitMs: 5 } });
  const first = await store.get('buoys');
  assert.equal('refreshing' in first, false);

  time.advance(10 * MINUTE);
  const meanwhile = await store.get('buoys');
  assert.equal(meanwhile.features[0].id, 'old');
  assert.equal(meanwhile.refreshing, true);
  // Nothing has failed: the copy is the latest there is.
  assert.equal(meanwhile.stale, false);
  assert.equal(meanwhile.ok, true);

  slow.answer([buoy('new', 1, 1)]);
  await new Promise((resolve) => setImmediate(resolve));
  const after = await store.get('buoys');
  assert.equal(after.features[0].id, 'new');
  assert.equal('refreshing' in after, false);
  assert.equal(loads.length, 2, 'the request after it joins no new load');
});

test('a caller served early does not end the refresh by leaving', async () => {
  const slow = gated();
  let calls = 0;
  let signalled = null;
  const { dataset } = byArea({
    load: ({ args, signal }) => {
      calls += 1;
      if (calls === 1) return [buoy(`old:${args.area}`, 2, 54)];
      signalled = signal;
      return slow.load();
    },
  });
  const { store, time } = open([dataset], { store: { heldWaitMs: 5 } });
  const area = new URLSearchParams({ area: 'dogger' });
  await store.get('wrecks', area);
  time.advance(10 * MINUTE);

  const caller = new AbortController();
  const early = await store.get('wrecks', area, { signal: caller.signal });
  assert.equal(early.refreshing, true);
  caller.abort();
  assert.equal(signalled.aborted, false);

  slow.answer([buoy('new', 2, 54)]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal((await store.get('wrecks', area)).features[0].id, 'new');
  assert.equal(calls, 2);
});

test('an answer too old to show is not served early', async () => {
  const slow = gated();
  const { dataset } = scripted([[buoy('old', 1, 1)], slow.load], {
    staleMaxMs: DAY,
  });
  const { store, time } = open([dataset], { store: { heldWaitMs: 0 } });
  await store.get('buoys');

  time.advance(DAY + 1);
  const pending = store.get('buoys');
  let settled = false;
  void pending.then(() => {
    settled = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(settled, false);
  slow.answer([buoy('new', 1, 1)]);
  assert.equal((await pending).features[0].id, 'new');
});

// ── Persistence ───────────────────────────────────────────────────────────

test('a whole-world answer is kept on disk and survives a restart', async (t) => {
  const cacheDir = await temporaryDirectory(t);
  const time = clock();
  const { dataset, loads } = scripted(
    [{ features: [buoy('port:1', 103.8, 1.26)], meta: { edition: '2026' } }],
    { id: 'ports', label: 'Test ports', refreshMs: DAY, persist: true },
  );
  const start = () =>
    open([dataset], { time, store: { cacheDir, persist: true } });

  const first = start();
  await first.store.get('ports');

  assert.deepEqual(await readdir(cacheDir), ['ports.json']);
  assert.deepEqual(
    JSON.parse(await readFile(path.join(cacheDir, 'ports.json'), 'utf8')),
    {
      version: 1,
      fetchedAt: NOW,
      meta: { edition: '2026' },
      features: [buoy('port:1', 103.8, 1.26)],
    },
  );
  assert.deepEqual(first.warnings, []);

  time.advance(60 * MINUTE);
  const restarted = start();
  const answer = await restarted.store.get('ports');

  assert.equal(loads.length, 1, 'the restart does not download again');
  assert.equal(answer.fetchedAt, NOW);
  assert.equal(answer.ok, true);
  assert.equal(answer.stale, false);
  assert.deepEqual(answer.meta, { edition: '2026' });
  assert.deepEqual(answer.features, [buoy('port:1', 103.8, 1.26)]);
  assert.equal(restarted.store.describe()[0].count, 1);
});

test('requests that arrive together after a restart all get the disk copy', async (t) => {
  const cacheDir = await temporaryDirectory(t);
  await writeFile(
    path.join(cacheDir, 'ports.json'),
    JSON.stringify({
      fetchedAt: NOW,
      meta: null,
      features: [buoy('port:1', 103.8, 1.26)],
    }),
  );
  const { dataset, loads } = scripted([[buoy('port:2', 4.4, 51.9)]], {
    id: 'ports',
    persist: true,
  });
  const { store } = open([dataset], { store: { cacheDir, persist: true } });

  const answers = await Promise.all([
    store.get('ports'),
    store.get('ports'),
    store.get('ports', new URLSearchParams({ bbox: '100,0,110,5' })),
  ]);
  for (const answer of answers)
    assert.deepEqual(
      answer.features.map((feature) => feature.id),
      ['port:1'],
    );
  assert.equal(loads.length, 0);
});

test('a disk copy written for another version of a dataset is not read', async (t) => {
  const cacheDir = await temporaryDirectory(t);
  const file = path.join(cacheDir, 'ports.json');
  const { dataset, loads } = scripted([[buoy('port:new', 4.4, 51.9)]], {
    id: 'ports',
    persist: true,
    version: 2,
  });
  const start = () =>
    open([dataset], { store: { cacheDir, persist: true } }).store;
  const copy = { fetchedAt: NOW, meta: null, features: [buoy('old', 1, 1)] };

  for (const written of [copy, { ...copy, version: 1 }]) {
    await writeFile(file, JSON.stringify(written));
    const { features } = await start().get('ports');
    assert.equal(features[0].id, 'port:new');
  }
  assert.equal(loads.length, 2);
  assert.equal(JSON.parse(await readFile(file, 'utf8')).version, 2);
  await start().get('ports');
  assert.equal(loads.length, 2, 'a copy of its own version is read');
});

test('a disk answer past its refresh time is refreshed, and served stale if that fails', async (t) => {
  const cacheDir = await temporaryDirectory(t);
  await writeFile(
    path.join(cacheDir, 'ports.json'),
    JSON.stringify({
      fetchedAt: NOW - 2 * DAY,
      meta: null,
      features: [buoy('port:old', 4.4, 51.9)],
    }),
  );
  const { dataset, loads } = scripted(
    [new Error('HTTP 503'), [buoy('port:new', 4.4, 51.9)]],
    {
      id: 'ports',
      label: 'Test ports',
      refreshMs: DAY,
      staleMaxMs: 30 * DAY,
      persist: true,
    },
  );
  const { store, time } = open([dataset], {
    store: { cacheDir, persist: true },
  });

  const stale = await store.get('ports');
  assert.equal(loads.length, 1);
  assert.equal(stale.ok, false);
  assert.equal(stale.stale, true);
  assert.equal(stale.fetchedAt, NOW - 2 * DAY);
  assert.deepEqual(stale.features, [buoy('port:old', 4.4, 51.9)]);

  time.advance(MINUTE);
  const fresh = await store.get('ports');
  assert.equal(fresh.ok, true);
  assert.deepEqual(fresh.features, [buoy('port:new', 4.4, 51.9)]);
  const saved = JSON.parse(
    await readFile(path.join(cacheDir, 'ports.json'), 'utf8'),
  );
  assert.equal(saved.fetchedAt, NOW + MINUTE);
  assert.equal(saved.features[0].id, 'port:new');
});

test('an unreadable cache file is ignored and rewritten', async (t) => {
  for (const contents of [
    'not json at all',
    '{"fetchedAt":"yesterday","features":[]}',
    '{"fetchedAt":1797595200000,"features":"none"}',
    'null',
  ]) {
    const cacheDir = await temporaryDirectory(t);
    await writeFile(path.join(cacheDir, 'ports.json'), contents);
    const { dataset, loads } = scripted([[buoy('port:1', 4.4, 51.9)]], {
      id: 'ports',
      label: 'Test ports',
      refreshMs: DAY,
      persist: true,
    });
    const { store, warnings } = open([dataset], {
      store: { cacheDir, persist: true },
    });

    const answer = await store.get('ports');

    assert.equal(loads.length, 1, contents);
    assert.equal(answer.ok, true);
    assert.deepEqual(warnings, []);
    assert.equal(
      JSON.parse(await readFile(path.join(cacheDir, 'ports.json'), 'utf8'))
        .features[0].id,
      'port:1',
    );
  }
});

test('only whole-world answers of datasets that ask for it reach the disk', async (t) => {
  const cacheDir = await temporaryDirectory(t);
  const memoryOnly = scripted([[buoy('b1', 1, 1)]]);
  const keyed = byArea({ persist: true });
  const { store } = open([memoryOnly.dataset, keyed.dataset], {
    store: { cacheDir, persist: true },
  });

  await store.get('buoys');
  await store.get('wrecks', area('north-sea'));
  assert.deepEqual(await readdir(cacheDir), []);

  // And nothing at all when the store is told not to persist.
  const wanted = scripted([[buoy('port:1', 1, 1)]], {
    id: 'ports',
    persist: true,
  });
  await writeFile(
    path.join(cacheDir, 'ports.json'),
    JSON.stringify({ fetchedAt: NOW, features: [buoy('port:disk', 2, 2)] }),
  );
  const off = open([wanted.dataset], { store: { cacheDir, persist: false } });
  const answer = await off.store.get('ports');
  assert.equal(wanted.loads.length, 1, 'the disk copy is not read');
  assert.equal(answer.features[0].id, 'port:1');
  assert.equal(
    JSON.parse(await readFile(path.join(cacheDir, 'ports.json'), 'utf8'))
      .features[0].id,
    'port:disk',
    'and not overwritten',
  );
});

test('a cache file is named for its dataset and stays inside the cache folder', async (t) => {
  const cacheDir = await temporaryDirectory(t);
  const { dataset } = scripted([[buoy('b1', 1, 1)]], {
    id: '../Tide.Gauges/v2',
    persist: true,
  });
  const { store } = open([dataset], { store: { cacheDir, persist: true } });

  await store.get('../Tide.Gauges/v2');

  assert.deepEqual(await readdir(cacheDir), ['___Tide_Gauges_v2.json']);
});

test('two stores that write the same file at once both leave it whole', async (t) => {
  const cacheDir = await temporaryDirectory(t);
  const stores = [1, 2, 3, 4].map((writer) => {
    const { dataset } = scripted(
      [Array.from({ length: 2000 }, (_, at) => buoy(`${writer}:${at}`, 1, 1))],
      { id: 'ports', persist: true },
    );
    return open([dataset], { store: { cacheDir, persist: true } }).store;
  });

  await Promise.all(stores.map((store) => store.get('ports')));

  assert.deepEqual(await readdir(cacheDir), ['ports.json']);
  const saved = JSON.parse(
    await readFile(path.join(cacheDir, 'ports.json'), 'utf8'),
  );
  assert.equal(saved.features.length, 2000);
  const [writer] = saved.features[0].id.split(':');
  assert.ok(saved.features.every(({ id }) => id.startsWith(`${writer}:`)));
});

test('a copy that cannot be put in place leaves nothing behind', async (t) => {
  const cacheDir = await temporaryDirectory(t);
  // Something that holds the name, as a program that has the file open does.
  await mkdir(path.join(cacheDir, 'ports.json', 'held'), { recursive: true });
  const { dataset } = scripted([[buoy('port:1', 4.4, 51.9)]], {
    id: 'ports',
    persist: true,
  });
  const { store, warnings } = open([dataset], {
    store: { cacheDir, persist: true },
  });

  assert.equal((await store.get('ports')).features.length, 1);
  assert.equal(warnings.length, 1);
  assert.deepEqual(await readdir(cacheDir), ['ports.json']);
});

test('a cache that cannot be written is reported and the answer still served', async (t) => {
  const directory = await temporaryDirectory(t);
  const blocker = path.join(directory, 'not-a-folder');
  await writeFile(blocker, 'a file where the cache folder should go');
  const { dataset } = scripted([[buoy('port:1', 4.4, 51.9)]], {
    id: 'ports',
    label: 'Test ports',
    persist: true,
  });
  const { store, warnings } = open([dataset], {
    store: { cacheDir: path.join(blocker, 'marine'), persist: true },
  });

  const answer = await store.get('ports');

  assert.equal(answer.ok, true);
  assert.equal(answer.features.length, 1);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /^\[marine\] ports cache write failed: \S/);
});

// ── describe ──────────────────────────────────────────────────────────────

test('describe lists every dataset without loading any', async () => {
  const world = scripted([[buoy('b1', 1, 1), buoy('b2', 2, 2)]]);
  const keyed = byArea();
  const failing = scripted([new Error('HTTP 500')], {
    id: 'tides',
    label: 'Test tides',
    attribution: undefined,
    refreshMs: DAY,
  });
  const { store } = open([world.dataset, keyed.dataset, failing.dataset]);

  assert.deepEqual(store.describe(), [
    {
      id: 'buoys',
      label: 'Test buoys',
      attribution: 'Test Buoy Office',
      scope: 'world',
      enabled: true,
      refreshMs: 10 * MINUTE,
      fetchedAt: null,
      count: 0,
      ok: null,
      error: null,
    },
    {
      id: 'wrecks',
      label: 'Test wrecks',
      attribution: 'Test Hydrographic Office',
      scope: 'query',
      enabled: true,
      refreshMs: 10 * MINUTE,
      fetchedAt: null,
      count: 0,
      ok: null,
      error: null,
    },
    {
      id: 'tides',
      label: 'Test tides',
      attribution: null,
      scope: 'world',
      enabled: true,
      refreshMs: DAY,
      fetchedAt: null,
      count: 0,
      ok: null,
      error: null,
    },
  ]);
  assert.equal(world.loads.length + keyed.loads.length, 0);

  await store.get('buoys');
  await store.get('wrecks', area('north-sea'));
  await store.get('tides');
  const [buoys, wrecks, tides] = store.describe();

  assert.deepEqual(
    { fetchedAt: buoys.fetchedAt, count: buoys.count, ok: buoys.ok },
    { fetchedAt: NOW, count: 2, ok: true },
  );
  // Keyed answers belong to their requests: the listing does not count them.
  assert.deepEqual(
    { fetchedAt: wrecks.fetchedAt, count: wrecks.count, ok: wrecks.ok },
    { fetchedAt: null, count: 0, ok: null },
  );
  assert.deepEqual(
    { count: tides.count, ok: tides.ok, error: tides.error },
    { count: 0, ok: false, error: 'HTTP 500' },
  );
  assert.equal(buoys.error, null);
});
