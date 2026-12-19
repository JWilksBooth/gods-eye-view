import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { createAisStreamAdapter } from '../../../src/data/aisStreamAdapter.js';
import { parseSilenceTimeoutEnv } from '../../../src/data/aisWatchdog.js';
import { clampInt } from '../common/query.js';
import { clientKey, makeRateLimiter } from '../common/rate-limit.js';
import {
  admitSameSiteKeyless,
  isSameSiteKeyless,
} from '../common/same-site.js';
import {
  AISSTREAM_CACHE_MAX,
  AISSTREAM_STALE_MS,
  aisStreamPosition,
  ingestAisStreamEnvelope,
  readAisTrack,
  aisStreamRows,
  newestAisPositionAt,
} from './ais-store.js';
import { createFixGuard } from './sources/common.js';
import {
  aisStreamSourceLine,
  combineVesselFeed,
  createVesselSources,
  focusBoxAround,
  parseFocusBbox,
  publicSourceLine,
  soonestAskAgain,
  unknownVesselSourceNames,
  vesselPlanLabel,
  vesselSourcePlan,
} from './sources/index.js';
// ---------------------------------------------------------------------------
// AISStream live vessel cache state
// ---------------------------------------------------------------------------
const AISSTREAM_URL = 'wss://stream.aisstream.io/v0/stream';
const AISSTREAM_DEFAULT_BBOXES = [
  [
    [-90, -180],
    [90, 180],
  ],
];
const AISSTREAM_DEFAULT_MESSAGE_TYPES = [
  'PositionReport',
  'StandardClassBPositionReport',
  'ExtendedClassBPositionReport',
  'ShipStaticData',
  'StaticDataReport',
];
// Watchdog budgets (policy lives in src/data/aisWatchdog.js). Silence is
// REPORTED quickly and ACTED ON slowly: a dead feed must read as dead within
// ~2 min, but recycling the socket is throttled so recovery can never become a
// reconnect cycle against AISStream's one-connection-per-key limit.
const AISSTREAM_SILENCE_REPORT_MS = 120_000;
/** Recycle threshold as a multiple of the report threshold. */
const AISSTREAM_RECYCLE_RATIO = 2.5;
const AISSTREAM_BACKOFF_MS = Object.freeze([5_000, 15_000, 60_000, 300_000]);
/** Slow retry cadence once the ladder is spent and the feed reads DOWN. */
const AISSTREAM_DOWN_RETRY_MS = 900_000;
/**
 * Probe cadence while AISStream is rejecting the key. Retrying cannot fix a
 * bad credential, so this exists only to recover from an upstream-side
 * mistake — it must never approach the ladder's pace.
 */
const AISSTREAM_AUTH_PROBE_MS = 3_600_000;
/** How often the watchdog re-evaluates without request traffic. */
const AISSTREAM_TICK_MS = 15_000;
/** AISStream's messages that carry a position of the vessel's own. */
const AISSTREAM_POSITION_TYPES = new Set([
  'PositionReport',
  'StandardClassBPositionReport',
  'ExtendedClassBPositionReport',
]);
/**
 * How long the area the page reported stays in force. The page repeats it
 * while it is looking; a closed tab must not keep an area query running.
 */
const VESSEL_FOCUS_TTL_MS = 120_000;
/**
 * The extra sources stop polling when this app has not asked for vessels for
 * this long, and start again with its next request. A server left running
 * with no page open would otherwise ask the public feeds for the whole world
 * once a minute, for nobody.
 */
const EXTRA_SOURCES_IDLE_MS = 30 * 60_000;
/** The page reports its area at most every few seconds; this is far above it. */
const FOCUS_REQUESTS_PER_MINUTE = 120;

/**
 * @type {ReturnType<typeof createAisStreamAdapter>|null}
 * Module-lifetime: it owns the socket-generation namespace, which must never
 * restart across a dev-server reload (see aisStreamAdapter.js ownership rules).
 */
let _aisAdapter = null;
/** @type {{silenceWatch:boolean,reportMs:number,recycleMs:number,url:string}|null} */
let _aisWatchdogPolicy = null;
/** @type {number|null} */
let _aisStreamTickTimer = null;
/** Set by dispose so the next ensure() re-derives budgets from a reloaded .env. */
let _aisNeedsRearm = false;
/** @type {Function|null|undefined} `ws` constructor; null = unavailable, undefined = not yet probed. */
let _aisWebSocketImpl;
/**
 * @type {string[]|null} Source ids in play. Resolved on first use (after
 * loadEnv) and dropped by dispose, so a restart re-reads .env.
 */
let _vesselPlan = null;
/** @type {ReturnType<typeof createVesselSources>|null} Every planned source but AISStream. */
let _extraSources = null;
let _extraSourcesRunning = false;
let _extraSourcesStartedAt = 0;
/** When this app last asked /api/vessels for rows or a track. */
let _lastVesselRequestAt = 0;
/** @type {{west:number,south:number,east:number,north:number,at:number}|null} */
let _vesselFocus = null;
/**
 * Module-lifetime, like the adapter that feeds it: which vessels an exact
 * feed placed recently, so Open Waters' coarse world tiles leave them alone.
 */
const _fixGuard = createFixGuard();
const _allowFocusRequest = makeRateLimiter({
  windowMs: 60_000,
  max: FOCUS_REQUESTS_PER_MINUTE,
  globalMax: FOCUS_REQUESTS_PER_MINUTE * 10,
});

/**
 * Vite plugin: the live vessel cache.
 *
 * AISStream does not support browser CORS and requires a private API key, so
 * the Vite server keeps one backend websocket open and exposes a same-origin
 * JSON snapshot to the Cesium layer. The other vessel sources (./sources)
 * fill the same cache; they start with this app's first request for vessels
 * and stop when the server closes.
 */
export function aisLiveProxy() {
  function install(middlewares) {
    middlewares.use('/api/vessels', async (req, res) => {
      try {
        // Named before anything can fail, so an error answer still says
        // which feed it is about.
        res.setHeader(
          'X-Feed-Source',
          feedSourceHeader(vesselPlanLabel(vesselPlan())),
        );
        const incoming = new URL(req.url || '', 'http://localhost');

        // Sub-routes MUST be handled before the rows snapshot — this mount
        // prefix-matches every subpath, so without these branches
        // /api/vessels/track would be silently answered with vessel rows.
        if (isSubRoute(incoming.pathname, '/focus')) {
          answerVesselFocus(req, res, incoming);
          return;
        }

        if (vesselPlan().includes('aisstream')) ensureAisStreamConnection();
        // Another site's page gets the same answer but starts nothing.
        if (isSameSiteKeyless(req)) ensureExtraSources();
        // Before the status is read, so it can say this area is on its way.
        const area = noteViewArea(req, incoming.searchParams);
        const feed = vesselFeedSnapshot();
        res.setHeader('X-Feed-Source', feedSourceHeader(feed.source));

        if (isSubRoute(incoming.pathname, '/track')) {
          const mmsi = String(incoming.searchParams.get('mmsi') || '').trim();
          res.statusCode = /^\d{5,10}$/.test(mmsi) ? 200 : 400;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          if (res.statusCode !== 200) {
            res.end(
              JSON.stringify({
                error: 'mmsi query param required',
                samples: [],
              }),
            );
            return;
          }
          res.end(
            JSON.stringify({
              mmsi,
              samples: readAisTrack(mmsi),
              source: `${feed.source} (accumulated since server start)`,
              retainedSec: Math.floor(AISSTREAM_STALE_MS / 1000),
            }),
          );
          return;
        }

        const maxRows = clampInt(
          incoming.searchParams.get('maxRows'),
          1,
          AISSTREAM_CACHE_MAX,
          AISSTREAM_CACHE_MAX,
        );
        const rows = aisStreamRows(maxRows, area);

        res.statusCode = feed.httpStatus;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.end(
          JSON.stringify({
            rows,
            source: feed.source,
            status: feed.status,
            error: feed.error,
            refreshing: feed.status !== 'live',
            newestPositionAt: newestAisPositionAt(rows),
            lastMessageAt: feed.lastMessageAt,
            // Honest-failure metadata: how long the feed has been quiet, which
            // recovery attempt we are on, and when the next one lands.
            silentForMs: feed.silentForMs,
            reconnectAttempt: feed.reconnectAttempt,
            nextAttemptAt: feed.nextAttemptAt,
            staleAfterMs: feed.staleAfterMs,
            watchdog: feed.watchdog,
            // Only when more vessels are on their way: in how long to ask
            // again instead of waiting for the next regular poll.
            ...(feed.askAgainMs ? { askAgainMs: feed.askAgainMs } : {}),
            // One line per planned source: which are delivering, and why the
            // others are not.
            sources: feed.sources,
          }),
        );
      } catch (error) {
        res.statusCode = 502;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.end(
          JSON.stringify({
            error: error?.message || 'AIS live stream error',
            rows: [],
          }),
        );
      }
    });
  }

  return {
    name: 'ais-live-proxy',
    configureServer(server) {
      install(server.middlewares);
      startAisStreamWatchdogTick();
      // Vite restarts the server in-process on a config change while this
      // module's state survives; without teardown each reload stacks another
      // interval and another socket.
      server.httpServer?.on('close', disposeAisStream);
    },
    configurePreviewServer(server) {
      install(server.middlewares);
      startAisStreamWatchdogTick();
      server.httpServer?.on('close', disposeAisStream);
    },
    // Middleware-mode backstop: there is no httpServer to hang 'close' on.
    closeBundle() {
      disposeAisStream();
    },
  };
}

/**
 * A feed label as the X-Feed-Source header, which the page shows as the
 * feed's name. The label joins its sources with a middle dot; this answer's
 * header block is sent as UTF-8 with its body and a browser reads header
 * bytes as Latin-1, so each dot would arrive as two wrong characters. The
 * header joins them with a plus sign instead, and carries nothing else that
 * is not plain ASCII.
 */
function feedSourceHeader(label) {
  return String(label)
    .replaceAll(' · ', ' + ')
    .replace(/[^\x20-\x7e]/g, '');
}

/** Whether a path under the /api/vessels mount is the named sub-route. */
function isSubRoute(pathname, name) {
  return pathname === name || pathname.startsWith(`${name}/`);
}

/**
 * The sources this server runs, resolved once per start.
 *
 * Read lazily for the same reason as the watchdog policy below: module
 * evaluation happens before Vite's loadEnv() copies .env into process.env.
 */
function vesselPlan() {
  if (_vesselPlan) return _vesselPlan;
  _vesselPlan = vesselSourcePlan(process.env);
  const unknown = unknownVesselSourceNames(process.env);
  if (unknown.length) {
    console.warn(
      `[vessels] AIS_SOURCES names no such source: ${unknown.join(', ')}`,
    );
  }
  return _vesselPlan;
}

/**
 * The plan's extra sources, built on first use. A source that is built but
 * not started asks its feed nothing and reports itself idle.
 */
function extraSources() {
  _extraSources ??= createVesselSources(vesselPlan(), {
    env: process.env,
    focus: currentVesselFocus,
    guard: _fixGuard,
  });
  return _extraSources;
}

/**
 * Start the plan's extra sources if they are not running, and note that
 * someone asked. They start with the first request rather than with the
 * server, so a server nobody opens a page on asks the public feeds nothing.
 *
 * For this app's own requests only: any web page can make a visitor's browser
 * load this address, and that must not set the public feeds working, or keep
 * them working, for a map nobody has open.
 */
function ensureExtraSources() {
  _lastVesselRequestAt = Date.now();
  if (_extraSourcesRunning) return;
  _extraSourcesRunning = true;
  _extraSourcesStartedAt = Date.now();
  for (const source of extraSources()) source.start();
}

/** Stop every extra source's timers, requests and sockets. */
function stopExtraSources() {
  if (!_extraSourcesRunning) return;
  _extraSourcesRunning = false;
  for (const source of _extraSources || []) {
    try {
      source.stop();
    } catch (error) {
      console.warn(
        `[vessels] ${source.id} did not stop cleanly`,
        error?.message || '',
      );
    }
  }
}

/** Stop the extra sources once this app has not asked for vessels for a while. */
function stopIdleExtraSources() {
  if (!_extraSourcesRunning) return;
  if (Date.now() - _lastVesselRequestAt > EXTRA_SOURCES_IDLE_MS)
    stopExtraSources();
}

/** The area the page reported, while that report is recent enough to act on. */
function currentVesselFocus() {
  if (!_vesselFocus) return null;
  if (Date.now() - _vesselFocus.at > VESSEL_FOCUS_TTL_MS) _vesselFocus = null;
  return _vesselFocus;
}

/**
 * The page sends the area it is looking at with every poll for vessels
 * (`lat`, `lon`, `radius_km`). That is the report `/focus` takes, so a
 * zoomed-in view gets exact positions for its area without a second request.
 * Same-site callers only, as for `/focus`: another site's page must not
 * steer what this server asks a public feed for.
 * @returns {{west: number, south: number, east: number, north: number}|null}
 *   The area, whoever asked: it also decides which rows are kept.
 */
function noteViewArea(req, params) {
  if (!params.has('lat') || !params.has('lon') || !params.has('radius_km'))
    return null;
  const box = focusBoxAround(
    Number(params.get('lat')),
    Number(params.get('lon')),
    Number(params.get('radius_km')),
  );
  if (box && isSameSiteKeyless(req)) _vesselFocus = { ...box, at: Date.now() };
  return box;
}

/**
 * GET /api/vessels/focus?bbox=west,south,east,north: the page says which
 * area it is looking at. Nothing is fetched here. The sources that can ask a
 * feed for one area read the box on their own schedule, so however often the
 * page reports, the feed is asked no more often than its limits allow.
 */
function answerVesselFocus(req, res, incoming) {
  const refuse = (status, error, headers = {}) => {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...headers,
    });
    res.end(JSON.stringify({ error }));
  };
  if (req.method && req.method !== 'GET')
    return refuse(405, 'method_not_allowed', { Allow: 'GET' });
  if (admitSameSiteKeyless(req, res)) return undefined;
  if (!_allowFocusRequest(clientKey(req)))
    return refuse(429, 'rate_limited', { 'Retry-After': '10' });
  const box = parseFocusBbox(incoming.searchParams.get('bbox'));
  if (!box) return refuse(400, 'bbox must be west,south,east,north in degrees');
  _vesselFocus = { ...box, at: Date.now() };
  res.writeHead(204, { 'Cache-Control': 'no-store' });
  res.end();
  return undefined;
}

/**
 * The feed-level half of an /api/vessels answer: one status and one label
 * from every planned source, and each source's own line.
 *
 * While AISStream is the only source able to run (always so in the default
 * edition) its own status is passed through untouched, so that edition
 * answers exactly as it did before other sources existed, missing-key 503
 * included.
 */
function vesselFeedSnapshot() {
  const lines = [];
  let aisFeed = null;
  if (vesselPlan().includes('aisstream')) {
    aisFeed = aisStreamStatusSnapshot();
    lines.push(
      aisStreamSourceLine(aisFeed, Boolean(process.env.AISSTREAM_API_KEY)),
    );
  }
  for (const source of extraSources()) lines.push(source.status());
  const sources = lines.map(publicSourceLine);
  const othersCanRun = lines.some(
    (line) => line.id !== 'aisstream' && line.state !== 'unconfigured',
  );
  if (aisFeed && !othersCanRun) {
    return {
      httpStatus: process.env.AISSTREAM_API_KEY ? 200 : 503,
      source: 'AISStream',
      status: aisFeed.status,
      error: aisFeed.error,
      lastMessageAt: aisFeed.lastMessageAt,
      silentForMs: aisFeed.silentForMs,
      reconnectAttempt: aisFeed.reconnectAttempt,
      nextAttemptAt: aisFeed.nextAttemptAt,
      staleAfterMs: aisFeed.staleAfterMs,
      watchdog: aisFeed.watchdog,
      sources,
    };
  }
  return {
    ...combineVesselFeed(lines, Date.now()),
    askAgainMs: soonestAskAgain(lines, {
      startedAgoMs: Date.now() - _extraSourcesStartedAt,
    }),
    // These two describe AISStream's silence watch; without AISStream they
    // keep their usual values so the answer's shape does not change.
    staleAfterMs: aisFeed ? aisFeed.staleAfterMs : AISSTREAM_SILENCE_REPORT_MS,
    watchdog: aisFeed ? aisFeed.watchdog : 'armed',
    sources,
  };
}

/**
 * Load the `ws` constructor once.
 *
 * Node's built-in WebSocket cannot be used here: it has no terminate(), and
 * its close() waits forever for a close frame a black-holed peer never sends
 * (verified in src/data/aisWatchdogTransport.test.mjs). A socket parked in
 * CLOSING keeps holding AISStream's single per-key connection, which is how
 * the reverted watchdog wedged.
 *
 * Loaded lazily rather than imported at the top of this file so a missing
 * optional dependency degrades the vessel feed honestly instead of breaking
 * the whole dev server and build.
 *
 * @returns {Function|null}
 */
function aisWebSocketImpl() {
  if (_aisWebSocketImpl !== undefined) return _aisWebSocketImpl;
  try {
    _aisWebSocketImpl = createRequire(import.meta.url)('ws');
  } catch (error) {
    _aisWebSocketImpl = null;
    console.warn(
      '[AISStream] `ws` is unavailable; the live vessel feed is off.',
      error?.message || '',
    );
  }
  return _aisWebSocketImpl;
}

/**
 * Resolve the watchdog policy from the environment, once.
 *
 * Read lazily because module evaluation happens before Vite's loadEnv() copies
 * .env into process.env — the reverted watchdog read these at import time and
 * silently ignored every .env value, including its own kill switch.
 *
 * A custom subscription (one harbor, one message type) can be legitimately
 * silent for minutes, so the silence watch only self-arms for the default
 * worldwide subscription. An operator with a narrow filter opts back in by
 * setting AISSTREAM_SILENCE_TIMEOUT_MS to a value sized for that filter; 0 is
 * an explicit kill switch.
 */
function aisWatchdogPolicy() {
  if (_aisWatchdogPolicy) return _aisWatchdogPolicy;
  const customSubscription = Boolean(
    process.env.AISSTREAM_BOUNDING_BOXES || process.env.AISSTREAM_MESSAGE_TYPES,
  );
  const override = parseSilenceTimeoutEnv(
    process.env.AISSTREAM_SILENCE_TIMEOUT_MS,
    (message) => console.warn(message),
  );
  const reportMs =
    override.kind === 'timeout' ? override.value : AISSTREAM_SILENCE_REPORT_MS;
  _aisWatchdogPolicy = {
    silenceWatch:
      override.kind === 'off'
        ? false
        : override.kind === 'timeout' || !customSubscription,
    reportMs,
    recycleMs: Math.round(reportMs * AISSTREAM_RECYCLE_RATIO),
    // Overridable so the watchdog can be exercised end-to-end against a local
    // stand-in upstream without opening a connection to AISStream (which
    // allows only one per key).
    url: process.env.AISSTREAM_URL || AISSTREAM_URL,
  };
  return _aisWatchdogPolicy;
}

/**
 * The transport adapter, built on first use and kept for the module lifetime.
 *
 * Never rebuilt: it owns the socket-generation namespace, and a restarted
 * namespace would let a pre-disposal handler act on its successor's socket.
 */
function aisAdapter() {
  if (_aisAdapter) return _aisAdapter;
  _aisAdapter = createAisStreamAdapter({
    createSocket: (url) => {
      const WebSocketCtor = aisWebSocketImpl();
      if (!WebSocketCtor) throw new Error('ws transport unavailable');
      return new WebSocketCtor(url);
    },
    resolveUrl: () => aisWatchdogPolicy().url,
    buildSubscription: aisStreamSubscription,
    ingestEnvelope: ingestExactAisStreamEnvelope,
    warn: (message) => console.warn(message),
  });
  _aisAdapter.setWatchdogOptions(aisWatchdogBudgets());
  return _aisAdapter;
}

/**
 * Store one AISStream envelope, and mark the vessel a position report places:
 * AISStream's fixes are exact, so a coarser world tile must not replace one.
 * A report sent without a fix places nothing, so it marks nothing either.
 * The return value is the store's, untouched: it is the feed's liveness proof.
 */
function ingestExactAisStreamEnvelope(envelope) {
  const recognised = ingestAisStreamEnvelope(envelope);
  if (
    recognised &&
    AISSTREAM_POSITION_TYPES.has(envelope?.MessageType) &&
    aisStreamPosition(envelope)
  ) {
    const metadata = envelope.MetaData || envelope.Metadata;
    _fixGuard.noteExact(metadata?.MMSI);
  }
  return recognised;
}

/** Watchdog budgets derived from the resolved environment policy. */
function aisWatchdogBudgets() {
  const policy = aisWatchdogPolicy();
  return {
    staleMs: policy.reportMs,
    recycleAfterMs: policy.recycleMs,
    backoffMs: [...AISSTREAM_BACKOFF_MS],
    downRetryMs: AISSTREAM_DOWN_RETRY_MS,
    authProbeMs: AISSTREAM_AUTH_PROBE_MS,
  };
}

/**
 * Fingerprint the credential so a key change can clear the terminal
 * auth-failed state. Only a truncated digest is kept — never the key.
 */
function aisKeyFingerprint() {
  const key = process.env.AISSTREAM_API_KEY;
  if (!key) return null;
  return createHash('sha256').update(String(key)).digest('hex').slice(0, 12);
}

/**
 * Drive the watchdog once. Called on every /api/vessels request and on the
 * background interval, so recovery does not depend on browser traffic.
 */
function ensureAisStreamConnection() {
  const adapter = aisAdapter();
  if (_aisNeedsRearm) {
    // Post-dispose re-arm, now that the restarted server's .env is loaded. The
    // adapter keeps its generation namespace across this.
    _aisNeedsRearm = false;
    adapter.setWatchdogOptions(aisWatchdogBudgets());
  }
  const policy = aisWatchdogPolicy();
  adapter.ensure({
    hasKey: Boolean(process.env.AISSTREAM_API_KEY),
    hasTransport: Boolean(aisWebSocketImpl()),
    silenceWatch: policy.silenceWatch,
    keyFingerprint: aisKeyFingerprint(),
  });
}
/** Status metadata for /api/vessels, safe to call before the first connect. */
function aisStreamStatusSnapshot() {
  const snapshot = _aisAdapter ? _aisAdapter.snapshot() : null;
  if (snapshot) return snapshot;
  return {
    status: process.env.AISSTREAM_API_KEY ? 'idle' : 'missing-key',
    error: process.env.AISSTREAM_API_KEY
      ? null
      : 'AISSTREAM_API_KEY is not set',
    lastMessageAt: null,
    silentForMs: null,
    reconnectAttempt: 0,
    nextAttemptAt: null,
    watchdog: 'armed',
    staleAfterMs: AISSTREAM_SILENCE_REPORT_MS,
  };
}

/**
 * Start the background watchdog tick. Unref'd so it never holds the dev server
 * open, and idempotent so a Vite in-process restart cannot stack intervals.
 */
function startAisStreamWatchdogTick() {
  if (_aisStreamTickTimer) return;
  _aisStreamTickTimer = setInterval(() => {
    try {
      if (vesselPlan().includes('aisstream')) ensureAisStreamConnection();
      stopIdleExtraSources();
    } catch (error) {
      console.warn('[AISStream] watchdog tick failed', error?.message || '');
    }
  }, AISSTREAM_TICK_MS);
  _aisStreamTickTimer.unref?.();
}

/**
 * Tear down every timer, socket and poll this module owns.
 *
 * Vite restarts the dev server in-process on a config change while module
 * state survives, so without this each reload stacked another interval and
 * another reconnect chain. The cached policy is dropped too, so a restart
 * re-reads .env.
 *
 * The adapter instance itself is deliberately KEPT: it owns the socket
 * generation namespace, which must stay monotonic across restarts so a
 * pre-disposal handler can never collide with a post-disposal socket.
 */
function disposeAisStream() {
  if (_aisStreamTickTimer) {
    clearInterval(_aisStreamTickTimer);
    _aisStreamTickTimer = null;
  }
  if (_aisAdapter) _aisAdapter.dispose();
  // The plan and every source's settings come from .env, so the sources are
  // rebuilt, not just restarted, by the next request.
  stopExtraSources();
  _extraSources = null;
  _vesselPlan = null;
  _vesselFocus = null;
  // Drop the cached policy and re-arm LAZILY. Re-deriving budgets here would
  // read process.env before the restarted server's loadEnv() has repopulated
  // it, caching the outgoing configuration; the next ensure() runs after that.
  _aisWatchdogPolicy = null;
  _aisNeedsRearm = true;
}

function aisStreamSubscription() {
  return {
    APIKey: process.env.AISSTREAM_API_KEY,
    BoundingBoxes: parseJsonEnv(
      'AISSTREAM_BOUNDING_BOXES',
      AISSTREAM_DEFAULT_BBOXES,
    ),
    FilterMessageTypes: parseCsvOrJsonEnv(
      'AISSTREAM_MESSAGE_TYPES',
      AISSTREAM_DEFAULT_MESSAGE_TYPES,
    ),
  };
}

function parseJsonEnv(key, fallback) {
  const value = process.env[key];
  if (!value) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    console.warn(`[AISStream] Invalid ${key}; using default.`);
    return fallback;
  }
}

function parseCsvOrJsonEnv(key, fallback) {
  const value = process.env[key];
  if (!value) return fallback;
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return value
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean);
  }
}
