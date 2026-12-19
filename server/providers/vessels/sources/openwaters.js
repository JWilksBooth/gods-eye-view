/**
 * Open Waters AIS (https://ais.openwaters.io): the keyless world feed.
 *
 * Two reads, both far under the service's anonymous limits:
 *
 *   - the world, from its vector tiles at zoom 3: 64 tiles, one a second, so
 *     the whole map refreshes about once a minute against a limit of 600
 *     tiles a minute. Tile positions are rounded to the tile grid (about a
 *     kilometre at this zoom) and crowded water is thinned;
 *   - the area the page is looking at, from the area query: six calls a
 *     minute while it stays put, up to fifteen while it keeps moving on,
 *     against a limit of twenty, for a box of at most 100 square degrees.
 *     This one is exact, unthinned, and carries each vessel's full static
 *     data.
 *
 * A 429 stops both reads until the time the server names. Open Waters holds a
 * client that keeps asking for longer each time, so waiting is the only
 * correct answer to a refusal.
 */
import zlib from 'node:zlib';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { AISSTREAM_STALE_MS, ingestVesselReport } from '../ais-store.js';
import {
  VESSEL_SOURCE_USER_AGENT,
  createSourceHealth,
  createSourceLoop,
  exactIngest,
  failureText,
  fetchVesselUpstream,
  finiteNumber,
  noteSourceFailure,
  noteSourceStart,
  noteSourceSuccess,
  retryDelayMs,
  sourceStatus,
  systemTimers,
} from './common.js';

const OPEN_WATERS_URL = 'https://ais.openwaters.io';
const OPEN_WATERS_LABEL = 'Open Waters';
/** The credit Open Waters asks for on data its own volunteers received. */
export const OPEN_WATERS_ATTRIBUTION =
  'Open Waters AIS (https://openwaters.io/ais/)';
/**
 * Feeds Open Waters relays keep their own terms. Each record names the feed
 * it came from, so the credit shown can be the one that feed asks for.
 */
const RELAYED_FEEDS = Object.freeze({
  aishub: Object.freeze({
    label: 'AISHub',
    attribution:
      'Open Waters AIS (https://openwaters.io/ais/). AISHub (https://www.aishub.net)',
  }),
  aisstream: Object.freeze({
    label: 'AISStream',
    attribution: 'Open Waters AIS (https://openwaters.io/ais/). aisstream.io',
  }),
  barentswatch: Object.freeze({
    label: 'BarentsWatch',
    attribution:
      'Open Waters AIS (https://openwaters.io/ais/). Data delivered by BarentsWatch. Contains data under the Norwegian licence for Open Government data (NLOD) distributed by the Norwegian Coastal Administration.',
  }),
  digitraffic: Object.freeze({
    label: 'Digitraffic',
    attribution: 'Source: Fintraffic / digitraffic.fi, license CC BY 4.0.',
  }),
});

const TILE_ZOOM = 3;
/** Start-to-start pace of the tile cycle. */
const TILE_INTERVAL_MS = 1_000;
/** A slow tile must not be followed at once by the next one. */
const TILE_MIN_GAP_MS = 250;
const TILE_MAX_BYTES = 4 * 1024 * 1024;
/**
 * A tile may be served from a cache for ten seconds, and `age_s` was counted
 * when it was drawn, so "read time less age" can be that much too new. A fix
 * is dated by the earliest it can be instead: a tile's copy of a report must
 * never look newer than the same report from an exact feed, or the store,
 * which keeps the newest, would keep the rounded position.
 */
const TILE_AGE_ALLOWANCE_MS = 15_000;
const FOCUS_INTERVAL_MS = 10_000;
/** How soon after the last area query one for an area just moved to may go. */
const FOCUS_MOVED_INTERVAL_MS = 4_000;
/**
 * How far past the edge of the last answered area a new one may reach, as a
 * share of its own size, and still count as answered. The page asks for more
 * than it shows, so this is out of sight.
 */
const FOCUS_EDGE_SLACK = 0.1;
/** An answer older than this says nothing about who is there now. */
const FOCUS_ANSWER_TTL_MS = 3 * FOCUS_INTERVAL_MS;
/** When the page should ask again: for an area not answered yet, */
const ASK_AGAIN_AREA_MS = 1_500;
/** for the next reading of the area it stays on, */
const ASK_AGAIN_WATCHED_MS = FOCUS_INTERVAL_MS + 2_000;
/** and while the first round of tiles fills in the world. */
const ASK_AGAIN_WORLD_MS = 6_000;
/** A hint this far off is no use: the page asks once a minute by itself. */
const ASK_AGAIN_MAX_MS = 45_000;
const FOCUS_MAX_BYTES = 16 * 1024 * 1024;
/** The anonymous area limit, in square degrees. */
const FOCUS_MAX_AREA = 100;
/** What a larger box is cut to: under the limit by more than rounding moves it. */
const FOCUS_CLAMPED_AREA = 98;
const FAILURE_LADDER = Object.freeze({ baseMs: 1_000, maxMs: 300_000 });
const FOCUS_FAILURE_LADDER = Object.freeze({
  baseMs: FOCUS_INTERVAL_MS,
  maxMs: 300_000,
});
/**
 * A 403 is the service refusing this client, which from 1 February 2027 is
 * what a User-Agent without a contact gets. Asking again cannot change that.
 */
const REFUSED_WAIT_MS = 60 * 60_000;
const OPEN_WATERS_STALE_MS = 120_000;
const CONTACT_MAX = 120;
/** How long a relayed feed stays in the credits after its last vessel. */
const CREDIT_HOLD_MS = 30 * 60_000;

const AIS_CLASS_OF_MESSAGE = Object.freeze({
  PositionReport: 'A',
  LongRangeAisBroadcastMessage: 'A',
  ShipStaticData: 'A',
  StandardClassBPositionReport: 'B',
  ExtendedClassBPositionReport: 'B',
  StaticDataReport: 'B',
});

/** Every tile of the world at one zoom, west to east, north to south. */
export function worldTiles(z) {
  const tiles = [];
  for (let y = 0; y < 2 ** z; y += 1)
    for (let x = 0; x < 2 ** z; x += 1) tiles.push({ z, x, y });
  return tiles;
}

/**
 * The User-Agent Open Waters is sent. The contact is the operator's own
 * choice (`AIS_CONTACT`), appended in the `app/version (contact)` form the
 * service documents; nothing is ever made up in its place.
 * @param {string|undefined|null} contact A URL or address the operator chose to publish.
 */
export function openWatersUserAgent(contact) {
  const clean = String(contact ?? '')
    // A header value is one printable line; brackets would end the comment.
    .replace(/[^\x20-\x7e]/g, '')
    .replace(/[()]/g, '')
    .trim()
    .slice(0, CONTACT_MAX);
  return clean
    ? `${VESSEL_SOURCE_USER_AGENT} (${clean})`
    : VESSEL_SOURCE_USER_AGENT;
}

/** The feed an Open Waters `source` value names, or '' for its own receivers. */
function relayedFeed(value) {
  const kind = String(value ?? '')
    .split(':')[0]
    .toLowerCase();
  return Object.hasOwn(RELAYED_FEEDS, kind) ? kind : '';
}

/** The label a record keeps: 'Open Waters', or 'Open Waters (AISHub)'. */
function recordLabel(feed) {
  return feed
    ? `${OPEN_WATERS_LABEL} (${RELAYED_FEEDS[feed].label})`
    : OPEN_WATERS_LABEL;
}

/**
 * A tile-local point as longitude and latitude (Web Mercator tiles).
 * @returns {{lon: number, lat: number}}
 */
export function tilePointToLonLat(px, py, extent, z, x, y) {
  const size = extent * 2 ** z;
  const lon = ((px + x * extent) / size) * 360 - 180;
  const n = Math.PI - (2 * Math.PI * (py + y * extent)) / size;
  return {
    // A tile's margin reaches a little past the antimeridian.
    lon: ((((lon + 180) % 360) + 360) % 360) - 180,
    lat: (180 / Math.PI) * Math.atan(Math.sinh(n)),
  };
}

/**
 * Tile bytes as the decoder needs them. A tile store sometimes serves its
 * gzip bytes without saying so; no vector tile begins with gzip's two magic
 * bytes, so they are safe to test for.
 */
function tileBytes(bytes) {
  return bytes[0] === 0x1f && bytes[1] === 0x8b
    ? zlib.gunzipSync(bytes, { maxOutputLength: TILE_MAX_BYTES })
    : bytes;
}

/**
 * The vessels in one tile, as store reports.
 *
 * Only `kind: vessel` is kept: aids to navigation, base stations, search and
 * rescue aircraft and fishing-gear buoys are not ships. A feature older than
 * the store keeps, or with no age to date its fix by, is counted in `stale`.
 *
 * A tile repeats the vessels just past its edges, which the next tile has
 * too. They are all reported, since the two tiles are not thinned alike, but
 * `inside` counts only the tile's own, so a sum over tiles counts a vessel
 * once.
 * @param {Uint8Array} bytes
 * @param {{z: number, x: number, y: number, receivedAt: number}} tile
 * @returns {{reports: object[], feeds: Set<string>, inside: number,
 *   other: number, stale: number}}
 */
export function vesselReportsFromTile(bytes, { z, x, y, receivedAt }) {
  const result = {
    reports: [],
    feeds: new Set(),
    inside: 0,
    other: 0,
    stale: 0,
  };
  const layer = new VectorTile(new PbfReader(tileBytes(bytes))).layers.vessels;
  if (!layer) return result;
  for (let index = 0; index < layer.length; index += 1) {
    const feature = layer.feature(index);
    const props = feature.properties;
    if (props.kind !== 'vessel') {
      result.other += 1;
      continue;
    }
    const ageS = finiteNumber(props.age_s);
    if (ageS === null || ageS < 0 || ageS * 1000 > AISSTREAM_STALE_MS) {
      result.stale += 1;
      continue;
    }
    const point = feature.loadGeometry()[0]?.[0];
    if (!point) continue;
    const { extent } = layer;
    if (point.x >= 0 && point.x < extent && point.y >= 0 && point.y < extent)
      result.inside += 1;
    const feed = relayedFeed(props.source);
    result.feeds.add(feed);
    result.reports.push({
      mmsi: props.mmsi,
      source: recordLabel(feed),
      position: {
        ...tilePointToLonLat(point.x, point.y, layer.extent, z, x, y),
        speed: finiteNumber(props.sog),
        course: finiteNumber(props.cog),
        // `hdg` is heading-else-course, for turning an icon; it is not a heading.
        heading: finiteNumber(props.heading),
        navStatus: finiteNumber(props.nav_status),
        timeMs: receivedAt - ageS * 1000 - TILE_AGE_ALLOWANCE_MS,
        // AISHub's records are rebuilt as Class A whatever sent them.
        aisClass: feed === 'aishub' ? '' : props.class,
      },
      static: {
        name: props.name,
        type: props.type,
        length: finiteNumber(props.length),
        beam: finiteNumber(props.beam),
      },
    });
  }
  return result;
}

/**
 * One feature of the area query as a store report, or null when it is not a
 * vessel or has no time to date its fix by.
 *
 * `seen` is when the vessel was last heard. When that was a static report the
 * position is a little older than its date says; the feed gives no other time.
 * @param {object} feature A GeoJSON point feature from `/v1/vessels`.
 * @returns {{report: object, feed: string}|null}
 */
export function vesselReportFromFeature(feature) {
  const props = feature?.properties;
  if (!props || props.kind !== 'vessel') return null;
  const coordinates = feature.geometry?.coordinates;
  const seenMs = Date.parse(props.seen);
  if (!Array.isArray(coordinates) || !Number.isFinite(seenMs)) return null;
  const feed = relayedFeed(props.source);
  return {
    feed,
    report: {
      mmsi: props.mmsi ?? feature.id,
      source: recordLabel(feed),
      position: {
        lon: finiteNumber(coordinates[0]),
        lat: finiteNumber(coordinates[1]),
        speed: finiteNumber(props.sog),
        course: finiteNumber(props.cog),
        heading: finiteNumber(props.heading),
        navStatus: finiteNumber(props.nav_status),
        timeMs: seenMs,
        aisClass:
          feed === 'aishub' ? '' : AIS_CLASS_OF_MESSAGE[props.msg_type] || '',
      },
      static: {
        name: props.name,
        callsign: props.callsign,
        imo: props.imo,
        type: props.type,
        destination: props.destination,
        length: finiteNumber(props.length),
        beam: finiteNumber(props.beam),
        draught: finiteNumber(props.draught),
        eta: props.eta,
      },
    },
  };
}

/**
 * The box to ask the area query for: the focus area itself, or the same
 * shape cut down around its centre when it is larger than the service allows.
 * @param {{west: number, south: number, east: number, north: number}|null} focus
 * @returns {{south: number, west: number, north: number, east: number}|null}
 */
export function focusQueryBox(focus) {
  if (!focus) return null;
  const width = focus.east - focus.west;
  const height = focus.north - focus.south;
  if (!(width > 0) || !(height > 0)) return null;
  const area = width * height;
  const scale =
    area > FOCUS_MAX_AREA ? Math.sqrt(FOCUS_CLAMPED_AREA / area) : 1;
  const lon = (focus.west + focus.east) / 2;
  const lat = (focus.south + focus.north) / 2;
  const round = (value) => Math.round(value * 1e4) / 1e4;
  return {
    south: round(lat - (height * scale) / 2),
    west: round(lon - (width * scale) / 2),
    north: round(lat + (height * scale) / 2),
    east: round(lon + (width * scale) / 2),
  };
}

/** Whether `outer` holds `inner`, give or take the slack at its edges. */
function boxCovers(outer, inner) {
  const lonSlack = (inner.east - inner.west) * FOCUS_EDGE_SLACK;
  const latSlack = (inner.north - inner.south) * FOCUS_EDGE_SLACK;
  return (
    inner.west >= outer.west - lonSlack &&
    inner.east <= outer.east + lonSlack &&
    inner.south >= outer.south - latSlack &&
    inner.north <= outer.north + latSlack
  );
}

/**
 * The Open Waters source.
 * @param {{fetchImpl?: Function, now?: () => number, timers?: typeof systemTimers,
 *   ingest?: (report: object) => boolean,
 *   focus?: () => ({west: number, south: number, east: number, north: number}|null),
 *   contact?: string, guard?: {holdsExact: Function, noteExact: Function}|null,
 *   baseUrl?: string}} [options] `focus` returns the area the page is looking
 *   at, or null; `guard` is the shared record of vessels an exact feed placed.
 */
export function createOpenWatersSource({
  fetchImpl = undefined,
  now = () => Date.now(),
  timers = systemTimers,
  ingest = ingestVesselReport,
  focus = () => null,
  contact = '',
  guard = null,
  baseUrl = OPEN_WATERS_URL,
} = {}) {
  const source = {
    id: 'openwaters',
    label: OPEN_WATERS_LABEL,
    attribution: OPEN_WATERS_ATTRIBUTION,
  };
  const tiles = worldTiles(TILE_ZOOM);
  const headers = { 'User-Agent': openWatersUserAgent(contact) };
  const health = createSourceHealth(OPEN_WATERS_STALE_MS);
  const counters = {
    tilesFetched: 0,
    tilesFailed: 0,
    focusQueries: 0,
    focusFailed: 0,
    focusCount: 0,
  };
  const ingestExact = exactIngest(ingest, guard);
  /** Vessels in each tile at its last read; their sum is the world count. */
  const tileCounts = new Array(tiles.length).fill(0);
  /** @type {Map<string, number>} relayed feed -> when a vessel of it was last seen */
  const feedSeenAt = new Map();
  let tileIndex = 0;
  let tileFailures = 0;
  /** Tiles still unread in the first round since the source started. */
  let firstRoundLeft = tiles.length;
  let focusFailures = 0;
  let focusAskedAt = -Infinity;
  /** No area query before this time, after one that failed. */
  let focusHeldUntil = 0;
  /** @type {{box: object, at: number}|null} the area last answered */
  let answered = null;
  /** No request of either kind is made before this time. */
  let pausedUntil = 0;
  let abort = new AbortController();

  const read = (url, signal, options) =>
    fetchVesselUpstream(url, {
      ...(fetchImpl ? { fetchImpl } : {}),
      headers,
      signal,
      now,
      ...options,
    });

  /**
   * Record a failed request and say when the next may be made: the server's
   * own time after a 429, an hour after a 403, otherwise the ladder's step.
   */
  function failed(error, failures, ladder) {
    let waitMs = retryDelayMs(error, failures, ladder);
    let message = failureText(error);
    if (error?.status === 403) {
      waitMs = REFUSED_WAIT_MS;
      message =
        'refused (HTTP 403): Open Waters asks for a contact in the User-Agent; set AIS_CONTACT';
    }
    const retryAt = now() + waitMs;
    noteSourceFailure(health, message, retryAt);
    return { retryAt, refused: [403, 429].includes(error?.status) };
  }

  /** A tile vessel an exact feed is placing adds only its static fields. */
  function ingestTileReport(report) {
    return guard?.holdsExact(report.mmsi, report.position.timeMs)
      ? ingest({
          mmsi: report.mmsi,
          source: report.source,
          static: report.static,
        })
      : ingest(report);
  }

  /**
   * Read the next tile of the cycle. A tile that fails is counted and the
   * cycle moves on: it comes round again in a minute.
   * @returns {Promise<{ok: boolean, tile: object, vessels?: number, error?: string}>}
   */
  async function pollTile() {
    const index = tileIndex;
    const tile = tiles[index];
    tileIndex = (index + 1) % tiles.length;
    firstRoundLeft = Math.max(0, firstRoundLeft - 1);
    // This run's signal: after a stop and a restart, `abort` is a new one.
    const { signal } = abort;
    try {
      const bytes = await read(
        `${baseUrl}/v1/vessels/tiles/${tile.z}/${tile.x}/${tile.y}`,
        signal,
        { as: 'bytes', maxBytes: TILE_MAX_BYTES },
      );
      const receivedAt = now();
      const decoded = vesselReportsFromTile(bytes, { ...tile, receivedAt });
      for (const report of decoded.reports) ingestTileReport(report);
      for (const feed of decoded.feeds) feedSeenAt.set(feed, receivedAt);
      tileCounts[index] = decoded.inside;
      tileFailures = 0;
      counters.tilesFetched += 1;
      noteSourceSuccess(
        health,
        receivedAt,
        tileCounts.reduce((sum, count) => sum + count, 0),
      );
      return { ok: true, tile, vessels: decoded.reports.length };
    } catch (error) {
      if (signal.aborted) return { ok: false, tile, error: 'stopped' };
      counters.tilesFailed += 1;
      tileFailures += 1;
      pausedUntil = failed(error, tileFailures, FAILURE_LADDER).retryAt;
      return { ok: false, tile, error: health.error };
    }
  }

  /** Whether the vessels in a box were read exactly a moment ago. */
  function isAnswered(box, nowMs) {
    return (
      answered !== null &&
      nowMs - answered.at <= FOCUS_ANSWER_TTL_MS &&
      boxCovers(answered.box, box)
    );
  }

  /**
   * Whether the area query may be made now: at its own pace while the page
   * stays on one area, sooner once it has moved to another.
   */
  function isFocusDue(nowMs) {
    if (nowMs < focusHeldUntil) return false;
    const box = focusQueryBox(focus());
    const waitMs =
      box && !isAnswered(box, nowMs)
        ? FOCUS_MOVED_INTERVAL_MS
        : FOCUS_INTERVAL_MS;
    return nowMs - focusAskedAt >= waitMs;
  }

  /**
   * In how many milliseconds the store will hold vessels it does not hold
   * now, so the page can ask again then; null to leave it at its own pace.
   */
  function askAgainMs(nowMs) {
    if (!health.started) return null;
    const box = focusQueryBox(focus());
    let dueMs = null;
    let heldUntil = pausedUntil;
    if (box) {
      dueMs = isAnswered(box, nowMs) ? ASK_AGAIN_WATCHED_MS : ASK_AGAIN_AREA_MS;
      heldUntil = Math.max(heldUntil, focusHeldUntil);
    } else if (firstRoundLeft > 0) dueMs = ASK_AGAIN_WORLD_MS;
    if (dueMs === null) return null;
    const waitMs = Math.max(0, heldUntil - nowMs) + dueMs;
    return waitMs <= ASK_AGAIN_MAX_MS ? waitMs : null;
  }

  /**
   * Ask for the vessels in the focus area, when there is one.
   * @returns {Promise<{ok: boolean, vessels?: number, error?: string}|null>}
   *   Null when no area is set.
   */
  async function pollFocus() {
    const box = focusQueryBox(focus());
    if (!box) {
      counters.focusCount = 0;
      return null;
    }
    focusAskedAt = now();
    counters.focusQueries += 1;
    const { signal } = abort;
    try {
      const collection = await read(
        // Latitude first: this API's order, not GeoJSON's.
        `${baseUrl}/v1/vessels?bbox=${box.south},${box.west},${box.north},${box.east}&max_age=30m`,
        signal,
        { maxBytes: FOCUS_MAX_BYTES },
      );
      const receivedAt = now();
      let vessels = 0;
      for (const feature of collection?.features || []) {
        const entry = vesselReportFromFeature(feature);
        if (!entry) continue;
        vessels += 1;
        ingestExact(entry.report);
        feedSeenAt.set(entry.feed, receivedAt);
      }
      focusFailures = 0;
      answered = { box, at: receivedAt };
      counters.focusCount = vessels;
      noteSourceSuccess(health, receivedAt);
      return { ok: true, vessels };
    } catch (error) {
      if (signal.aborted) return { ok: false, error: 'stopped' };
      counters.focusFailed += 1;
      focusFailures += 1;
      const outcome = failed(error, focusFailures, FOCUS_FAILURE_LADDER);
      // A refusal covers every request; any other failure holds back only
      // the area query, so the world keeps refreshing.
      if (outcome.refused) pausedUntil = outcome.retryAt;
      else focusHeldUntil = outcome.retryAt;
      return { ok: false, error: health.error };
    }
  }

  /** One turn of the loop; returns the wait before the next. */
  async function step() {
    const startedAt = now();
    if (startedAt < pausedUntil) return pausedUntil - startedAt;
    if (isFocusDue(startedAt)) await pollFocus();
    if (now() >= pausedUntil) await pollTile();
    const endedAt = now();
    if (endedAt < pausedUntil) return pausedUntil - endedAt;
    return Math.max(TILE_MIN_GAP_MS, TILE_INTERVAL_MS - (endedAt - startedAt));
  }

  /** The credits owed for what was delivered recently. */
  function credits(nowMs) {
    const list = [OPEN_WATERS_ATTRIBUTION];
    for (const [feed, seenAt] of feedSeenAt) {
      if (nowMs - seenAt > CREDIT_HOLD_MS) feedSeenAt.delete(feed);
      else if (feed) list.push(RELAYED_FEEDS[feed].attribution);
    }
    return list;
  }

  const loop = createSourceLoop({ step, timers });

  return {
    ...source,
    start() {
      if (health.started) return;
      noteSourceStart(health);
      firstRoundLeft = tiles.length;
      abort = new AbortController();
      loop.start();
    },
    stop() {
      health.started = false;
      loop.stop();
      abort.abort();
    },
    status() {
      const nowMs = now();
      return sourceStatus(source, health, nowMs, {
        ...counters,
        credits: credits(nowMs),
        askAgainMs: askAgainMs(nowMs),
      });
    },
    pollTile,
    pollFocus,
    step,
  };
}
