import assert from 'node:assert/strict';
import test from 'node:test';
import { createMarineStore } from '../store.js';
import * as emodnet from './emodnet.js';
import * as hazards from './hazards.js';
import { marineDatasets } from './index.js';
import * as observations from './observations.js';
import * as offshore from './offshore.js';
import * as ports from './ports.js';
import * as seafloor from './seafloor.js';
import * as seastate from './seastate.js';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/**
 * The names the route serves (server/providers/marine.js): a dataset called
 * anything else would be listed and then answer 404.
 */
const ROUTE_NAME = /^[a-z][a-z0-9-]{1,40}$/;
/** How long the store keeps a failed dataset's answer when it does not say. */
const DEFAULT_STALE_MAX_MS = 7 * DAY;
/** Everything the store reads from a dataset (see ../store.js). */
const SETTINGS = new Set([
  'id',
  'label',
  'attribution',
  'refreshMs',
  'staleMaxMs',
  'persist',
  'version',
  'maxEntries',
  'enabled',
  'query',
  'load',
]);

// Nothing here loads a dataset: the registry is only read.
const datasets = marineDatasets();
const keyed = datasets.filter((dataset) => typeof dataset.query === 'function');
const named = (dataset) => `dataset ${JSON.stringify(dataset?.id)}`;
const isDataset = (value) =>
  value !== null &&
  typeof value === 'object' &&
  typeof value.id === 'string' &&
  typeof value.load === 'function';

test('the registry lists every dataset once, as an object', () => {
  assert.ok(Array.isArray(datasets));
  assert.ok(datasets.length > 0);
  for (const dataset of datasets) assert.ok(isDataset(dataset), named(dataset));
  assert.equal(new Set(datasets).size, datasets.length);
});

test('each caller gets a list of its own to the same datasets', () => {
  const again = marineDatasets();

  assert.notEqual(again, datasets);
  assert.equal(again.length, datasets.length);
  assert.ok(again.every((dataset, index) => dataset === datasets[index]));

  // Emptying one caller's list leaves the registry as it was.
  again.length = 0;
  assert.equal(marineDatasets().length, datasets.length);
});

test('every dataset has a route name of its own', () => {
  for (const dataset of datasets) {
    assert.match(dataset.id, /^[a-z0-9-]+$/, named(dataset));
    assert.match(dataset.id, ROUTE_NAME, named(dataset));
  }

  const ids = datasets.map((dataset) => dataset.id);
  assert.deepEqual(
    ids.filter((id, index) => ids.indexOf(id) !== index),
    [],
    'ids used by more than one dataset',
  );
});

test('every dataset names its source and its credit line', () => {
  for (const dataset of datasets)
    for (const field of ['label', 'attribution']) {
      const text = dataset[field];
      assert.equal(typeof text, 'string', `${named(dataset)} ${field}`);
      assert.ok(text.trim().length > 0, `${named(dataset)} ${field}`);
      assert.equal(text, text.trim(), `${named(dataset)} ${field}`);
    }
});

test('every dataset says how often it refreshes, and outlives a failed refresh', () => {
  for (const dataset of datasets) {
    const { refreshMs, staleMaxMs } = dataset;

    assert.equal(typeof dataset.load, 'function', named(dataset));
    // Without a number here the store would never ask for the feed again.
    assert.ok(Number.isFinite(refreshMs), `${named(dataset)} refreshMs`);
    assert.ok(
      refreshMs >= MINUTE,
      `${named(dataset)} would be asked for more than once a minute`,
    );
    assert.ok(
      refreshMs <= 366 * DAY,
      `${named(dataset)} would not refresh within a year`,
    );

    if (staleMaxMs !== undefined)
      assert.ok(Number.isFinite(staleMaxMs), `${named(dataset)} staleMaxMs`);
    // An answer that may not be kept past its own refresh time would be
    // thrown away by the first failed refresh, with nothing to show.
    assert.ok(
      (staleMaxMs ?? DEFAULT_STALE_MAX_MS) > refreshMs,
      `${named(dataset)} drops its answer on the first failed refresh`,
    );
  }
});

test('every setting is one the store reads, and of the kind it expects', () => {
  for (const dataset of datasets) {
    // A misspelt setting (staleMaxMS, maxEntires) is silently ignored.
    assert.deepEqual(
      Object.keys(dataset).filter((key) => !SETTINGS.has(key)),
      [],
      `${named(dataset)} has settings the store does not read`,
    );

    for (const hook of ['query', 'enabled'])
      assert.ok(
        dataset[hook] === undefined || typeof dataset[hook] === 'function',
        `${named(dataset)} ${hook}`,
      );
    assert.ok(
      dataset.persist === undefined || typeof dataset.persist === 'boolean',
      `${named(dataset)} persist`,
    );
    // Marks the disk copy, so it means nothing without one.
    assert.ok(
      dataset.version === undefined ||
        (dataset.persist && Number.isInteger(dataset.version)),
      `${named(dataset)} version`,
    );
    assert.ok(
      dataset.maxEntries === undefined ||
        (Number.isInteger(dataset.maxEntries) && dataset.maxEntries > 0),
      `${named(dataset)} maxEntries`,
    );
  }
});

test('settings that only suit one scope are not given to the other', () => {
  for (const dataset of datasets) {
    const scope = typeof dataset.query === 'function' ? 'query' : 'world';

    // Only the whole-world answer is written to disk...
    if (scope === 'query')
      assert.notEqual(
        dataset.persist,
        true,
        `${named(dataset)} answers per query, so nothing of it is kept on disk`,
      );
    // ...and only keyed answers are counted against a limit.
    if (scope === 'world')
      assert.equal(
        dataset.maxEntries,
        undefined,
        `${named(dataset)} has one answer, so no limit applies to it`,
      );
  }
});

test('a dataset that takes a query refuses a request it cannot read, and never crashes on one', () => {
  const requests = [
    '',
    'bbox=&id=&lat=&lon=&station=',
    'bbox=north&id=%00&lat=x&lon=y&station=..%2F..',
    'bbox=1,2,3&lat=95&lon=200',
    `bbox=1e309,0,1,1&lat=1e309&lon=-1e309&id=${'a'.repeat(500)}`,
    'bbox=1,2,3,4&id=1&lat=1&lon=2&station=1',
    'bbox=-180,-90,180,90&id=9414290&lat=0&lon=0&station=9414290',
  ];

  for (const dataset of keyed)
    for (const request of requests) {
      const where = `${named(dataset)} asked ${JSON.stringify(request)}`;
      let args;
      try {
        args = dataset.query(new URLSearchParams(request));
      } catch (error) {
        // The route answers these 400 with the code; anything else thrown
        // here would be reported as the feed being down.
        assert.equal(error?.queryError, true, `${where}: ${error}`);
        assert.equal(error.status, 400, where);
        assert.match(String(error.code), /^[a-z][a-z_]*$/, where);
        continue;
      }
      assert.equal(typeof args?.key, 'string', where);
      assert.ok(args.key.length > 0, where);
      // "world" is the store's own name for the whole-world answer.
      assert.notEqual(args.key, 'world', where);
    }
});

test('every dataset these adapters export is registered', () => {
  const modules = {
    emodnet,
    hazards,
    observations,
    offshore,
    ports,
    seafloor,
    seastate,
  };

  for (const [file, exports] of Object.entries(modules)) {
    const exported = Object.entries(exports).filter(([, value]) =>
      isDataset(value),
    );

    assert.ok(exported.length > 0, `${file}.js exports no dataset`);
    assert.deepEqual(
      exported
        .filter(([, dataset]) => !datasets.includes(dataset))
        .map(([name]) => `${file}.js ${name}`),
      [],
      'written but not listed in index.js',
    );
  }
});

test('the store takes the registry as it stands, without loading anything', () => {
  const requests = [];
  const store = createMarineStore({
    datasets,
    fetchImpl: async (...args) => {
      requests.push(args);
      throw new Error('No network in tests');
    },
    env: {},
    now: () => Date.UTC(2026, 11, 18),
    warn: () => {},
    persist: false,
  });

  const rows = store.describe();

  assert.deepEqual(
    rows.map((row) => row.id),
    datasets.map((dataset) => dataset.id),
  );
  rows.forEach((row, index) => {
    const dataset = datasets[index];
    assert.equal(typeof row.enabled, 'boolean', named(dataset));
    assert.deepEqual(
      row,
      {
        id: dataset.id,
        label: dataset.label,
        attribution: dataset.attribution,
        scope: keyed.includes(dataset) ? 'query' : 'world',
        enabled: row.enabled,
        refreshMs: dataset.refreshMs,
        fetchedAt: null,
        count: 0,
        ok: null,
        error: null,
      },
      named(dataset),
    );
    assert.equal(store.has(dataset.id), true, named(dataset));
  });
  assert.equal(store.has('nonesuch'), false);
  assert.deepEqual(requests, []);
});
