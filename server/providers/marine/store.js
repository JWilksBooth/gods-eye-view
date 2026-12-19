/**
 * The sea datasets' cache. Every dataset refreshes on its own cadence into a
 * process-scoped cache, independently of the others: one feed failing leaves
 * the rest live, and a failed dataset keeps serving its last answer, marked
 * stale, for a bounded time. Whole-world datasets are also written to disk so
 * a restart does not re-download them.
 *
 * A dataset is a plain object:
 *
 *   id            route name: GET /api/marine/<id>
 *   label         its source, as shown in a source list
 *   attribution   credit line returned with every answer
 *   refreshMs     how long an answer is fresh
 *   staleMaxMs    how long a failed refresh may keep serving the last answer
 *   persist       true to keep the whole-world answer on disk
 *   version       raised when the meaning of its features changes: a disk
 *                 copy with another version is not read
 *   maxEntries    how many keyed answers (areas, points) to keep in memory
 *   enabled(env)  false to switch the dataset off (answers 'disabled')
 *   query(params) validate a request's URLSearchParams into `{key, ...args}`;
 *                 omit for a whole-world dataset. Throw `queryError(...)` to
 *                 answer 400. A whole-world dataset still honours `?bbox=`:
 *                 its cached answer is narrowed to that area on the way out.
 *   load(ctx)     fetch and normalize: resolves to `{features, meta?,
 *                 partial?, keep?}` or a bare feature array. `partial: true`
 *                 says some of its sources did not answer; `keep(feature)`
 *                 then tells whether a feature already held came from one of
 *                 those. `ctx` carries `args`, `fetchUpstream`, `env`,
 *                 `now` and `signal`.
 *
 * A good answer is not given up for a doubtful one. A load that suddenly
 * holds nothing counts as a failed refresh for as long as the answer in hand
 * may be served at all; a partial one does while that answer is recent. Where
 * the sources can be told apart (`keep`), one that answers is never held back
 * by one that does not: its news is served at once, beside what the silent
 * one said last. A lesser answer is never written to disk and is asked for
 * again soon, then less and less often while the fault stays.
 *
 * A refresh belongs to the cache, not to the request that happened to start
 * it. `signal` is therefore the store's own: a whole-world refresh always
 * runs to its end (a reloaded page joins it instead of starting the download
 * again), and a keyed one (an area, a point) is given up only once every
 * request waiting on it has gone. A refresh given up that way is not a
 * failure and is not remembered as one, and whatever it still brings back is
 * not an answer.
 *
 * A host that answers "too many requests" is asked nothing more, by any
 * dataset, for as long as it says: at most a quarter of an hour.
 */
import { randomUUID } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  MAX_FEATURES,
  boundsIntersect,
  featureBounds,
  fetchMarineUpstream,
  parseBbox,
} from './common.js';

/**
 * How long until a dataset is asked again, and the most that wait grows to
 * while the fault stays: after a refresh that failed, and after one that
 * worked but lacked something, which may be a large download each time.
 */
const FAILURE_RETRY = Object.freeze({ first: 45_000, most: 15 * 60_000 });
const LACKING_RETRY = Object.freeze({
  first: 5 * 60_000,
  most: 6 * 60 * 60_000,
});
/** This many misses in a row may be bad luck; each wait after is doubled. */
const PATIENT_MISSES = 3;
/** A good answer stands in for partial ones this many refreshes. */
const DOUBTFUL_REFRESHES = 3;
/** A dataset of this many features does not end from one refresh to the next. */
const MANY_FEATURES = 20;
/**
 * With an answer in hand, a request waits this long for a newer one before it
 * is given the one held. The refresh goes on and serves the next request.
 */
const HELD_WAIT_MS = 4_000;
/**
 * A page that polls on a dataset's own beat must not find every second answer
 * a moment too young.
 */
const BEAT_SLACK_MS = 2_000;
/**
 * A source that answers "too many requests" is left alone, whatever area is
 * asked for next: for as long as it says, within bounds, or for a minute.
 */
const HOLD_DEFAULT_MS = 60_000;
const HOLD_MIN_MS = 5_000;
const HOLD_MAX_MS = 15 * 60_000;
const DEFAULT_STALE_MAX_MS = 7 * 24 * 60 * 60_000;
const DEFAULT_MAX_ENTRIES = 48;
const GLOBAL_KEY = 'world';

/** A request the dataset cannot answer: the route replies 400 with `code`. */
export function queryError(code, detail) {
  return Object.assign(new Error(detail || code), {
    status: 400,
    code,
    queryError: true,
  });
}

const safeFileName = (id) => id.replace(/[^a-z0-9-]/gi, '_');

/** The wait after `misses` in a row, never longer than the dataset's beat. */
const retryWait = ({ first, most }, misses, dataset) =>
  Math.min(
    first * 2 ** Math.max(0, misses - PATIENT_MISSES),
    most,
    Math.max(dataset.refreshMs, FAILURE_RETRY.first),
  );

export function createMarineStore({
  datasets,
  fetchImpl = (...args) => globalThis.fetch(...args),
  env = process.env,
  now = () => Date.now(),
  warn = (...args) => console.warn(...args),
  cacheDir = path.join(process.cwd(), '.gev-cache', 'marine'),
  persist = true,
  heldWaitMs = HELD_WAIT_MS,
} = {}) {
  const byId = new Map(datasets.map((dataset) => [dataset.id, dataset]));
  /** @type {Map<string, Map<string, object>>} dataset id -> key -> entry */
  const entries = new Map(datasets.map((dataset) => [dataset.id, new Map()]));
  const inFlight = new Map();
  /** @type {Map<string, Promise<void>>} dataset id -> its one disk read */
  const diskReads = new Map();
  /** @type {Map<string, {until: number, error: string}>} dataset id or host */
  const holds = new Map();
  /** Extents of cached features, computed on first use. */
  const boundsCache = new WeakMap();

  /** How long ago something was, whichever way the clock has been set since. */
  const since = (time) => Math.abs(now() - time);

  /**
   * Every upstream read of every dataset. A host that answers "too many
   * requests" is noted here, whatever the loader makes of the error.
   */
  async function fetchUpstream(url, options = {}) {
    const { host } = new URL(url);
    const refusal = heldOff(host);
    if (refusal)
      throw Object.assign(new Error(refusal), {
        status: 429,
        retryAfterMs: holds.get(host).until - now(),
      });
    try {
      return await fetchMarineUpstream(url, { fetchImpl, ...options });
    } catch (error) {
      holdOff(host, error);
      throw error;
    }
  }

  function entryFor(dataset, key) {
    const keyed = entries.get(dataset.id);
    let entry = keyed.get(key);
    if (!entry) {
      entry = {
        features: [],
        meta: null,
        fetchedAt: null,
        /** When the load that brought the answer began. */
        askedAt: null,
        error: null,
        failedAt: null,
        ok: false,
        complete: false,
        /** Refreshes in a row that failed or lacked something. */
        misses: 0,
        /** How long the answer is fresh, or a failure is left alone. */
        waitMs: 0,
        /** Features of silent sources, by id: when they were last named. */
        lastNamed: new Map(),
      };
      keyed.set(key, entry);
      const cap = dataset.maxEntries ?? DEFAULT_MAX_ENTRIES;
      while (keyed.size > cap) {
        const spare = leastWanted(dataset, keyed, key);
        if (spare === undefined) break;
        keyed.delete(spare);
      }
    } else {
      // Recently used keys move to the back of the eviction order.
      keyed.delete(key);
      keyed.set(key, entry);
    }
    return entry;
  }

  /**
   * The keyed answer to let go of: one that holds nothing, else the one asked
   * for longest ago. Never the whole world, nor one still being loaded: its
   * callers would be left with a blank.
   */
  function leastWanted(dataset, keyed, newest) {
    const spare = [...keyed.keys()].filter(
      (key) =>
        key !== GLOBAL_KEY &&
        key !== newest &&
        !inFlight.has(flightName(dataset, key)),
    );
    return spare.find((key) => keyed.get(key).fetchedAt == null) ?? spare[0];
  }

  const flightName = (dataset, key) => `${dataset.id}\n${key}`;

  const diskPath = (dataset) =>
    path.join(cacheDir, `${safeFileName(dataset.id)}.json`);

  /** Read a dataset's disk copy once; requests that arrive together share it. */
  function readDiskOnce(dataset, entry) {
    if (!persist || !dataset.persist) return undefined;
    let read = diskReads.get(dataset.id);
    if (!read) {
      read = readDisk(dataset, entry);
      diskReads.set(dataset.id, read);
    }
    return read;
  }

  async function readDisk(dataset, entry) {
    try {
      const parsed = JSON.parse(await fsp.readFile(diskPath(dataset), 'utf8'));
      if (
        entry.fetchedAt == null &&
        Number.isFinite(parsed?.fetchedAt) &&
        Array.isArray(parsed?.features) &&
        (parsed.version ?? 1) === (dataset.version ?? 1)
      ) {
        entry.features = parsed.features.slice(0, MAX_FEATURES);
        entry.meta = parsed.meta ?? null;
        entry.fetchedAt = parsed.fetchedAt;
        entry.askedAt = parsed.fetchedAt;
        entry.waitMs = dataset.refreshMs;
        entry.ok = true;
        entry.complete = true;
      }
    } catch {
      /* no cache yet, or an unreadable one: the next refresh rewrites it */
    }
  }

  async function writeDisk(dataset, entry) {
    if (!persist || !dataset.persist) return;
    const target = diskPath(dataset);
    // Named for this write alone: another store may be writing the same file.
    const temporary = `${target}.${randomUUID()}.tmp`;
    try {
      await fsp.mkdir(cacheDir, { recursive: true });
      await fsp.writeFile(
        temporary,
        JSON.stringify({
          version: dataset.version ?? 1,
          fetchedAt: entry.fetchedAt,
          meta: entry.meta,
          features: entry.features,
        }),
      );
      await fsp.rename(temporary, target);
    } catch (error) {
      warn(`[marine] ${dataset.id} cache write failed:`, error?.message);
      await fsp.rm(temporary, { force: true }).catch(() => {});
    }
  }

  /**
   * Join the refresh in flight for one answer, or start it, and wait until it
   * ends or this caller's own `signal` says the caller has gone.
   */
  function joinRefresh(dataset, entry, args, signal) {
    const name = flightName(dataset, args.key);
    let flight = inFlight.get(name);
    if (!flight) {
      const controller = new AbortController();
      const started = { controller, waiting: 0, kept: false, promise: null };
      started.promise = refresh(dataset, entry, args, controller.signal).then(
        () => {
          if (inFlight.get(name) === started) inFlight.delete(name);
        },
      );
      inFlight.set(name, started);
      flight = started;
    }
    // A caller that can never leave, or a whole-world answer, keeps it going.
    if (!signal || args.key === GLOBAL_KEY) flight.kept = true;
    if (!signal) return flight.promise;
    if (signal.aborted) {
      abandon(name, flight, signal);
      return Promise.resolve();
    }
    flight.waiting += 1;
    return new Promise((resolve) => {
      const leave = () => {
        flight.waiting -= 1;
        abandon(name, flight, signal);
        resolve();
      };
      signal.addEventListener('abort', leave, { once: true });
      flight.promise.then(() => {
        signal.removeEventListener('abort', leave);
        resolve();
      });
    });
  }

  /** Give a keyed refresh up once nobody is waiting for it any more. */
  function abandon(name, flight, signal) {
    if (flight.kept || flight.waiting > 0) return;
    // The next request starts afresh rather than joining a refresh on its
    // way out.
    if (inFlight.get(name) === flight) inFlight.delete(name);
    flight.controller.abort(signal.reason);
  }

  async function refresh(dataset, entry, args, signal) {
    const askedAt = now();
    const world = args.key === GLOBAL_KEY;
    // Whether the load worked, and what came of it lacked something.
    let lacking = false;
    try {
      const loaded = await dataset.load({
        args,
        fetchUpstream,
        env,
        now,
        signal,
      });
      // Given up meanwhile: what came may lack what was still on its way.
      if (signal.aborted) return entry;
      const answer = Array.isArray(loaded) ? { features: loaded } : loaded;
      if (!Array.isArray(answer?.features))
        throw new Error('Dataset returned no features');
      const features = answer.features.filter(Boolean);
      const partial = answer.partial === true;
      const apart = partial && typeof answer.keep === 'function';
      // A standing record with nothing in it is more likely a fault.
      lacking =
        partial || Boolean(world && dataset.persist && !features.length);
      const silent = apart
        ? stillStanding(dataset, entry, features, answer.keep)
        : new Map();
      features.push(...silent.keys());
      const doubt = doubtAbout(
        dataset,
        entry,
        world,
        features,
        partial && !apart,
      );
      if (doubt) {
        lacking = true;
        throw new Error(doubt);
      }
      entry.lastNamed = new Map(
        [...silent].map(([feature, time]) => [feature.id, time]),
      );
      entry.features = features.slice(0, MAX_FEATURES);
      entry.meta =
        features.length > MAX_FEATURES
          ? { ...answer.meta, truncated: true }
          : (answer.meta ?? null);
      entry.fetchedAt = now();
      entry.askedAt = askedAt;
      entry.error = null;
      entry.failedAt = null;
      entry.ok = true;
      entry.complete = !partial;
      entry.misses = lacking ? entry.misses + 1 : 0;
      entry.waitMs = lacking
        ? retryWait(LACKING_RETRY, entry.misses, dataset)
        : dataset.refreshMs;
      if (world && !lacking) await writeDisk(dataset, entry);
    } catch (error) {
      // Given up because every caller left: nothing failed upstream.
      if (signal.aborted) return entry;
      holdOff(dataset.id, error);
      entry.error = String(error?.message || error).slice(0, 160);
      entry.failedAt = now();
      entry.ok = false;
      entry.misses += 1;
      entry.waitMs = retryWait(
        lacking ? LACKING_RETRY : FAILURE_RETRY,
        entry.misses,
        dataset,
      );
      warn(`[marine] ${dataset.label} refresh failed:`, entry.error);
    }
    return entry;
  }

  const staleMaxMs = (dataset) => dataset.staleMaxMs ?? DEFAULT_STALE_MAX_MS;

  /** Let go of an answer past its stale ceiling: it is history, not data. */
  function dropHistory(dataset, entry) {
    if (
      entry.fetchedAt == null ||
      since(entry.fetchedAt) <= staleMaxMs(dataset)
    )
      return;
    entry.features = [];
    entry.meta = null;
    entry.fetchedAt = null;
    entry.askedAt = null;
    entry.ok = false;
    entry.complete = false;
    entry.lastNamed = new Map();
  }

  /**
   * The features in hand that a silent source named last, each with when that
   * was: they stand for as long as a failed refresh would serve them.
   */
  function stillStanding(dataset, entry, features, keep) {
    const named = new Set(features.map((feature) => feature.id));
    const standing = new Map();
    for (const feature of entry.features) {
      if (named.has(feature.id) || !keep(feature)) continue;
      const time = entry.lastNamed.get(feature.id) ?? entry.fetchedAt;
      if (since(time) <= staleMaxMs(dataset)) standing.set(feature, time);
    }
    return standing;
  }

  /**
   * Why a load that worked should still not replace the answer in hand, or
   * null when it should.
   */
  function doubtAbout(dataset, entry, world, features, partial) {
    if (entry.fetchedAt == null) return null;
    // What is kept on disk is a standing record; warnings and storms do end.
    const standing = dataset.persist ? 1 : MANY_FEATURES;
    if (world && !features.length && entry.features.length >= standing)
      return 'The source answered with nothing';
    return partial &&
      (entry.complete || features.length < entry.features.length) &&
      since(entry.fetchedAt) < DOUBTFUL_REFRESHES * dataset.refreshMs
      ? 'Some of its sources did not answer'
      : null;
  }

  /** Leave a dataset's source, or a host, alone that says it is overasked. */
  function holdOff(name, error) {
    const asked = Number(error?.retryAfterMs) || 0;
    const limited =
      error?.status === 429 || (error?.status === 503 && asked > 0);
    if (!limited) return;
    const until =
      now() +
      (asked
        ? Math.min(Math.max(asked, HOLD_MIN_MS), HOLD_MAX_MS)
        : HOLD_DEFAULT_MS);
    // A second refusal does not shorten what the first one asked for.
    if (heldOff(name) && holds.get(name).until >= until) return;
    holds.set(name, { until, error: String(error.message).slice(0, 160) });
  }

  /** What a source that asked to be left alone said, while that lasts. */
  function heldOff(name) {
    const hold = holds.get(name);
    const left = hold ? hold.until - now() : 0;
    // More than was ever asked for: the clock has been set back.
    return left > 0 && left <= HOLD_MAX_MS ? hold.error : null;
  }

  /** Whether an answer has had its time, counted from when it was asked for. */
  const overdue = (entry) =>
    !entry.ok || since(entry.askedAt) >= entry.waitMs - BEAT_SLACK_MS;

  function due(dataset, entry) {
    if (heldOff(dataset.id)) return false;
    return entry.failedAt == null
      ? overdue(entry)
      : since(entry.failedAt) >= entry.waitMs;
  }

  /**
   * Bring an answer up to date for one request. Resolves to true when the
   * request is better served by the answer already held than by waiting on.
   */
  async function bringUpToDate(dataset, entry, args, signal) {
    const ended = joinRefresh(dataset, entry, args, signal);
    if (entry.fetchedAt == null) {
      await ended;
      return false;
    }
    let timer;
    const patience = new Promise((resolve) => {
      timer = setTimeout(resolve, heldWaitMs, true);
    });
    const early = await Promise.race([ended.then(() => false), patience]);
    clearTimeout(timer);
    if (early) {
      // This request leaves satisfied: the refresh is for the next one.
      const flight = inFlight.get(flightName(dataset, args.key));
      if (flight) flight.kept = true;
    }
    return early;
  }

  /**
   * One dataset's answer for a request, refreshed when due.
   * @param {string} id
   * @param {URLSearchParams} [params]
   * @param {{signal?: AbortSignal}} [options]
   */
  async function get(id, params = new URLSearchParams(), { signal } = {}) {
    const dataset = byId.get(id);
    if (!dataset) return null;
    const args =
      typeof dataset.query === 'function'
        ? dataset.query(params)
        : { key: GLOBAL_KEY };
    if (typeof args?.key !== 'string' || !args.key)
      throw queryError('invalid_query');
    const box = args.key === GLOBAL_KEY ? requestedBox(params) : null;
    const base = {
      dataset: dataset.id,
      label: dataset.label,
      attribution: dataset.attribution ?? null,
      refreshMs: dataset.refreshMs,
    };
    if (dataset.enabled && dataset.enabled(env) === false)
      return {
        ...base,
        fetchedAt: null,
        stale: false,
        ok: false,
        error: 'disabled',
        meta: null,
        features: [],
      };
    const entry = entryFor(dataset, args.key);
    if (args.key === GLOBAL_KEY) await readDiskOnce(dataset, entry);
    dropHistory(dataset, entry);
    const refreshing =
      due(dataset, entry) &&
      (await bringUpToDate(dataset, entry, args, signal));
    // Nothing newer may be asked for while the source wants to be left alone.
    const waiting = overdue(entry) ? heldOff(dataset.id) : null;
    const ok = entry.ok && !waiting;
    return {
      ...base,
      fetchedAt: entry.fetchedAt,
      stale: !ok && entry.fetchedAt != null,
      // Only when true: some of its sources did not answer, or a newer answer
      // is on its way.
      ...(entry.fetchedAt != null && !entry.complete ? { partial: true } : {}),
      ...(refreshing ? { refreshing: true } : {}),
      ok,
      error: ok ? null : (entry.error ?? waiting),
      meta: entry.meta,
      features: box ? withinBox(entry.features, box) : entry.features,
    };
  }

  /** The area a request narrows a whole-world answer to, or null for all. */
  function requestedBox(params) {
    const text = params.get('bbox');
    if (!text) return null;
    const box = parseBbox(text, { crossing: true });
    if (!box) throw queryError('bbox_invalid', 'bbox is west,south,east,north');
    return box;
  }

  /**
   * A whole-world answer narrowed to the area a request names, so a dense
   * dataset (pipelines, wrecks) is only sent for the view that asks for it.
   */
  function withinBox(features, box) {
    return features.filter((feature) => {
      let bounds = boundsCache.get(feature);
      if (!bounds) {
        bounds = featureBounds(feature);
        boundsCache.set(feature, bounds);
      }
      return boundsIntersect(bounds, box);
    });
  }

  /** Every dataset's state, without loading anything. */
  function describe() {
    return datasets.map((dataset) => {
      const world = entries.get(dataset.id).get(GLOBAL_KEY);
      return {
        id: dataset.id,
        label: dataset.label,
        attribution: dataset.attribution ?? null,
        scope: typeof dataset.query === 'function' ? 'query' : 'world',
        enabled: !(dataset.enabled && dataset.enabled(env) === false),
        refreshMs: dataset.refreshMs,
        fetchedAt: world?.fetchedAt ?? null,
        count: world?.features.length ?? 0,
        ok: world?.ok ?? null,
        error: world && !world.ok ? world.error : null,
      };
    });
  }

  return { get, describe, has: (id) => byId.has(id) };
}
