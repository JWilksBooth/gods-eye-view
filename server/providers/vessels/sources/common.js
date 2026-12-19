/**
 * What the extra vessel sources share: the client name they send, one bounded
 * upstream read that keeps the server's `Retry-After`, a loop that paces
 * itself, the bookkeeping behind a source's status line, and the guard that
 * stops a coarse position replacing an exact one.
 */
import { parseRetryAfterMs } from '../../../../src/data/aisStreamAdapter.js';
import {
  readResponseBytesCapped,
  readResponseJsonCapped,
  readResponseTextCapped,
} from '../../common/http.js';
import { isUsablePosition } from '../ais-store.js';

/** A generic client name: feeds are asked as an application, never a person. */
export const VESSEL_SOURCE_USER_AGENT = 'poseidon-marine/1.0';
export const SOURCE_FETCH_TIMEOUT_MS = 25_000;
export const SOURCE_MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
/** The shortest wait after a 429 that names no time of its own. */
export const RATE_LIMIT_MIN_WAIT_MS = 60_000;
/** No server's `Retry-After` holds a source off for longer than this. */
const RATE_LIMIT_MAX_WAIT_MS = 24 * 60 * 60_000;
/**
 * How much newer than a vessel's last exact fix a coarse one has to be before
 * it may replace it. A vessel at anchor reports every three minutes and a
 * feed is polled every minute, so the hold has to outlast both together; it
 * is still short enough that a vessel the exact feed lost is placed again soon.
 */
export const EXACT_FIX_HOLD_MS = 6 * 60_000;
const FIX_GUARD_MAX_VESSELS = 100_000;
const FAILURE_TEXT_MAX = 160;

/** Real timers; a test passes its own pair to step a source by hand. */
export const systemTimers = Object.freeze({
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (handle) => clearTimeout(handle),
});

/** A finite number from a number or numeric text, else null. */
export function finiteNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string' || !value.trim()) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/**
 * One bounded upstream read: a deadline over headers and body, no redirects,
 * a byte cap, and the body released when it will not be read. A refusal
 * throws with the status and the wait the server asked for, because a source
 * that loses `Retry-After` cannot obey it.
 * @param {string} url A constant the source built; nothing a client sends names a host.
 * @param {{fetchImpl?: Function, headers?: Record<string, string>, method?: string,
 *   body?: string, as?: 'json'|'bytes'|'text', timeoutMs?: number,
 *   maxBytes?: number, signal?: AbortSignal|null, now?: () => number}} [options]
 * @returns {Promise<any>}
 */
export async function fetchVesselUpstream(
  url,
  {
    fetchImpl = (...args) => globalThis.fetch(...args),
    headers = {},
    method = 'GET',
    body = undefined,
    as = 'json',
    timeoutMs = SOURCE_FETCH_TIMEOUT_MS,
    maxBytes = SOURCE_MAX_RESPONSE_BYTES,
    signal = null,
    now = () => Date.now(),
  } = {},
) {
  const deadline = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const response = await fetchImpl(url, {
    method,
    headers: {
      'User-Agent': VESSEL_SOURCE_USER_AGENT,
      // Named outright: Digitraffic refuses a request without it, and it
      // keeps a server from choosing an encoding this runtime cannot read.
      'Accept-Encoding': 'gzip',
      ...headers,
    },
    ...(body === undefined ? {} : { body }),
    redirect: 'error',
    signal: combined,
  });
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    throw Object.assign(new Error(`HTTP ${response.status}`), {
      status: response.status,
      retryAfterMs: parseRetryAfterMs(
        response.headers.get('retry-after'),
        now(),
      ),
    });
  }
  if (as === 'bytes')
    return readResponseBytesCapped(response, maxBytes, combined);
  if (as === 'text')
    return readResponseTextCapped(response, maxBytes, combined);
  return readResponseJsonCapped(response, maxBytes, combined);
}

/**
 * How long to wait after a failed request: a ladder that doubles from
 * `baseMs` to `maxMs`. A 429 waits at least a minute and at least as long as
 * the server asked, so a refused source never answers a refusal with a retry.
 * @param {{status?: number, retryAfterMs?: number}|null|undefined} error
 * @param {number} failures Consecutive failures, this one included.
 * @param {{baseMs: number, maxMs: number}} ladder
 * @returns {number}
 */
export function retryDelayMs(error, failures, { baseMs, maxMs }) {
  const step = Math.min(maxMs, baseMs * 2 ** Math.max(0, failures - 1));
  if (error?.status !== 429) return step;
  const asked = Math.min(
    RATE_LIMIT_MAX_WAIT_MS,
    Math.max(0, Number(error.retryAfterMs) || 0),
  );
  return Math.max(step, RATE_LIMIT_MIN_WAIT_MS, asked);
}

/** A failure as one short line for a status entry: never a URL or a body. */
export function failureText(error) {
  if (error?.status === 429) return 'rate limited (HTTP 429)';
  if (error?.name === 'TimeoutError') return 'timed out';
  const code = error?.cause?.code || error?.code;
  const message = String(error?.message || 'request failed');
  const text = typeof code === 'string' ? `${message} (${code})` : message;
  return text.length > FAILURE_TEXT_MAX
    ? `${text.slice(0, FAILURE_TEXT_MAX - 1)}…`
    : text;
}

/**
 * Run `step` over and over, one call at a time. Each call returns the wait
 * before the next, so a source paces itself by what just happened (a normal
 * interval, a backoff, a server's `Retry-After`). Timers are unref'd so a loop
 * never holds the process open, and `stop()` also outdates a step in flight.
 * @param {{step: () => Promise<number|void>, timers?: typeof systemTimers,
 *   fallbackDelayMs?: number}} options
 */
export function createSourceLoop({
  step,
  timers = systemTimers,
  fallbackDelayMs = 60_000,
}) {
  let timer = null;
  let active = false;
  // Bumped by every start and stop: a timer or a step from an earlier run
  // sees a different number and does nothing.
  let run = 0;

  function schedule(delayMs, scheduledRun) {
    timer = timers.setTimeout(
      () => {
        timer = null;
        void tick(scheduledRun);
      },
      Math.max(0, delayMs),
    );
    timer?.unref?.();
  }

  async function tick(tickRun) {
    if (tickRun !== run) return;
    let delayMs = fallbackDelayMs;
    try {
      const next = await step();
      if (Number.isFinite(next)) delayMs = next;
    } catch {
      // A step records its own failures; the loop only keeps time.
    }
    if (tickRun === run && active) schedule(delayMs, tickRun);
  }

  return {
    start(firstDelayMs = 0) {
      if (active) return;
      active = true;
      run += 1;
      schedule(firstDelayMs, run);
    },
    stop() {
      active = false;
      run += 1;
      if (timer !== null) timers.clearTimeout(timer);
      timer = null;
    },
    isRunning: () => active,
  };
}

/**
 * The few facts a status line is built from. A plain record, so a source
 * updates it with the three functions below and nothing hides in a closure.
 * @param {number} staleAfterMs How long after its last delivery a source
 *   still counts as delivering.
 */
export function createSourceHealth(staleAfterMs) {
  return {
    staleAfterMs,
    started: false,
    attempted: false,
    lastAt: null,
    count: 0,
    error: null,
    failures: 0,
    nextAttemptAt: null,
  };
}

/** A source started (or restarted): what it knew about failing is forgotten. */
export function noteSourceStart(health) {
  health.started = true;
  health.attempted = false;
  health.error = null;
  health.failures = 0;
  health.nextAttemptAt = null;
}

/** The feed answered with data that could be read; `count` is its vessels. */
export function noteSourceSuccess(health, nowMs, count) {
  health.attempted = true;
  health.lastAt = nowMs;
  health.error = null;
  health.failures = 0;
  health.nextAttemptAt = null;
  if (Number.isFinite(count)) health.count = count;
}

/**
 * A request failed. Returns the consecutive failure count, which is what the
 * caller's backoff is measured in.
 * @param {object} health
 * @param {string} message
 * @param {number|null} [retryAtMs] When the next attempt is due.
 */
export function noteSourceFailure(health, message, retryAtMs = null) {
  health.attempted = true;
  health.failures += 1;
  health.error = message;
  health.nextAttemptAt = retryAtMs;
  return health.failures;
}

/**
 * One source's line in `/api/vessels`. `ok` means it delivered recently, not
 * that its last request worked: a feed polled once a minute is still the
 * reason ships are on the map between polls.
 * @param {{id: string, label: string, attribution: string}} source
 * @param {ReturnType<typeof createSourceHealth>} health
 * @param {number} nowMs
 * @param {object} [extra] Source-specific counters, added as they are.
 */
export function sourceStatus(source, health, nowMs, extra = {}) {
  const ok =
    health.started &&
    health.lastAt !== null &&
    nowMs - health.lastAt <= health.staleAfterMs;
  let state = 'failing';
  if (!health.started) state = 'idle';
  else if (ok) state = 'live';
  else if (!health.attempted) state = 'connecting';
  return {
    id: source.id,
    label: source.label,
    ok,
    state,
    count: ok ? health.count : 0,
    error: health.error,
    lastAt: health.lastAt,
    failures: health.failures,
    nextAttemptAt: health.nextAttemptAt,
    attribution: source.attribution,
    ...extra,
  };
}

/**
 * Remembers when an exact feed last placed each vessel.
 *
 * Open Waters' world tiles round a position to the tile grid, about a
 * kilometre at the zoom they are read at. The store keeps whichever fix is
 * newest, so without this a vessel an exact feed is following would jump to
 * the grid whenever a tile happened to carry the later report, and back again
 * at the exact feed's next poll.
 *
 * Both sides are compared by the time of the fix, not by when a feed was
 * read. A feed that keeps repeating an old position (a ferry laid up for
 * weeks, still in its operator's list) is not following the vessel, and must
 * not keep the tiles from placing it.
 * @param {{now?: () => number, holdMs?: number, maxVessels?: number}} [options]
 */
export function createFixGuard({
  now = () => Date.now(),
  holdMs = EXACT_FIX_HOLD_MS,
  maxVessels = FIX_GUARD_MAX_VESSELS,
} = {}) {
  /** @type {Map<number, number>} mmsi -> time of the newest exact fix */
  const exactAt = new Map();

  /** A fix's time as given, or now when it has none; never in the future. */
  function fixTime(fixMs) {
    const nowMs = now();
    return Number.isFinite(fixMs) && fixMs > 0 ? Math.min(fixMs, nowMs) : nowMs;
  }

  /** Forget the vessels placed longest ago, once the map outgrows its limit. */
  function trim() {
    const target = Math.floor(maxVessels * 0.9);
    for (const mmsi of exactAt.keys()) {
      if (exactAt.size <= target) break;
      exactAt.delete(mmsi);
    }
  }

  return {
    /**
     * An exact feed placed this vessel at `fixMs` (default: just now). A fix
     * older than the one already noted changes nothing.
     */
    noteExact(mmsi, fixMs = undefined) {
      const key = Number(mmsi);
      if (!Number.isInteger(key) || key <= 0) return;
      const at = fixTime(fixMs);
      if (exactAt.get(key) >= at) return;
      // Re-inserting keeps the map ordered by when a vessel was last placed.
      exactAt.delete(key);
      exactAt.set(key, at);
      if (exactAt.size > maxVessels) trim();
    },
    /**
     * Whether a coarse position dated `fixMs` (default: just now) should be
     * left out: it is not yet `holdMs` newer than the vessel's last exact fix.
     */
    holdsExact(mmsi, fixMs = undefined) {
      const at = exactAt.get(Number(mmsi));
      return at !== undefined && fixTime(fixMs) - at <= holdMs;
    },
    size: () => exactAt.size,
  };
}

/**
 * Wrap an ingest function for a feed whose positions are exact: every stored
 * report that places its vessel marks it in the guard, at the time of that
 * position. A report can be stored for its static data alone, so the position
 * is checked too: a vessel no exact feed has placed is left to the tiles.
 * @param {(report: object) => boolean} ingest
 * @param {ReturnType<typeof createFixGuard>|null} guard
 */
export function exactIngest(ingest, guard) {
  if (!guard) return ingest;
  return (report) => {
    const stored = ingest(report);
    const position = report?.position;
    if (
      stored &&
      isUsablePosition(finiteNumber(position?.lat), finiteNumber(position?.lon))
    )
      guard.noteExact(report.mmsi, position.timeMs);
    return stored;
  };
}
