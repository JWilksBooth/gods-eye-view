/**
 * Which vessel sources run, the set of them the vessel route starts and
 * stops, and how their separate status lines become the one feed status the
 * page already understands.
 *
 * AISStream is in the plan like any other source, but the vessel route runs
 * it itself (its socket adapter predates this folder); everything else is
 * built here.
 */
import { isSeaEdition } from '../../../../src/edition/index.js';
import { ingestVesselReport } from '../ais-store.js';
import { createBarentsWatchSource } from './barentswatch.js';
import { exactIngest } from './common.js';
import { createDigitrafficSource } from './digitraffic.js';
import { createFerriesSource } from './ferries.js';
import { createNmeaSource, parseNmeaEndpoints } from './nmea.js';
import { createOpenWatersSource } from './openwaters.js';

/** Every source, in the order a plan lists them and a label joins them. */
export const VESSEL_SOURCE_IDS = Object.freeze([
  'aisstream',
  'openwaters',
  'digitraffic',
  'nmea',
  'ferries',
  'barentswatch',
]);

const SOURCE_LABELS = Object.freeze({
  aisstream: 'AISStream',
  openwaters: 'Open Waters',
  digitraffic: 'Digitraffic',
  nmea: 'NMEA receiver',
  ferries: 'Ferries',
  barentswatch: 'BarentsWatch',
});

const COMBINED_ERROR_MAX = 300;
/** Sources that have yet to answer are worth a second look this soon... */
const ASK_AGAIN_CONNECTING_MS = 2_000;
/** ...but only just after they were started: some never answer. */
const CONNECTING_WINDOW_MS = 30_000;

const envText = (env, key) => String(env?.[key] ?? '').trim();

/** The names `AIS_SOURCES` lists, lower-cased, in the order written. */
function listedSourceNames(env) {
  return envText(env, 'AIS_SOURCES')
    .split(',')
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * Why a source cannot run, or '' when it can. The keyless public feeds always
 * can; the others need what only the operator can supply.
 * @param {string} id
 * @param {Record<string, string|undefined>} env
 */
export function vesselSourceUnconfigured(id, env) {
  if (id === 'aisstream')
    return envText(env, 'AISSTREAM_API_KEY')
      ? ''
      : 'AISSTREAM_API_KEY is not set';
  if (id === 'nmea')
    return envText(env, 'AIS_NMEA_SOURCES')
      ? ''
      : 'AIS_NMEA_SOURCES is not set';
  if (id === 'barentswatch')
    return envText(env, 'BARENTSWATCH_CLIENT_ID') &&
      envText(env, 'BARENTSWATCH_CLIENT_SECRET')
      ? ''
      : 'BARENTSWATCH_CLIENT_ID and BARENTSWATCH_CLIENT_SECRET are not set';
  return '';
}

/**
 * The sources this process runs.
 *
 * `AIS_SOURCES` (a comma list of `VESSEL_SOURCE_IDS`) is taken as written.
 * Without it the sea edition runs AISStream and the keyless public feeds,
 * plus a receiver or BarentsWatch when their settings are present, and the
 * default edition runs AISStream alone: it reaches no new host unless its
 * operator asks for one.
 * @param {Record<string, string|undefined>} [env]
 * @returns {string[]} Source ids in `VESSEL_SOURCE_IDS` order.
 */
export function vesselSourcePlan(env = process.env) {
  const listed = listedSourceNames(env);
  if (listed.length)
    return VESSEL_SOURCE_IDS.filter((id) => listed.includes(id));
  if (!isSeaEdition({ built: null, env })) return ['aisstream'];
  return VESSEL_SOURCE_IDS.filter(
    (id) =>
      (id !== 'nmea' && id !== 'barentswatch') ||
      !vesselSourceUnconfigured(id, env),
  );
}

/** A plan's sources by name, for a feed label before any has reported. */
export function vesselPlanLabel(plan) {
  return plan.map((id) => SOURCE_LABELS[id]).join(' · ');
}

/** Names in `AIS_SOURCES` that are no source, so a typo can be reported. */
export function unknownVesselSourceNames(env = process.env) {
  return listedSourceNames(env).filter(
    (name) => !VESSEL_SOURCE_IDS.includes(name),
  );
}

/** A planned source that lacks its settings: it only reports why. */
function unconfiguredSource(id, reason) {
  const label = SOURCE_LABELS[id];
  return {
    id,
    label,
    attribution: '',
    start() {},
    stop() {},
    status: () => ({
      id,
      label,
      ok: false,
      state: 'unconfigured',
      count: 0,
      error: reason,
      lastAt: null,
      failures: 0,
      nextAttemptAt: null,
    }),
  };
}

/**
 * Build a plan's sources, AISStream excepted.
 *
 * Every feed but Open Waters' tiles places a vessel exactly, so their reports
 * pass through `guard` on the way to the store; Open Waters is handed the
 * guard itself, to consult for its tiles and mark from its area query.
 * @param {string[]} plan From `vesselSourcePlan`.
 * @param {{env?: Record<string, string|undefined>,
 *   focus?: () => ({west: number, south: number, east: number, north: number}|null),
 *   guard?: object|null, fetchImpl?: Function, now?: () => number,
 *   timers?: object, ingest?: (report: object) => boolean}} [options]
 * @returns {Array<{id: string, label: string, attribution: string,
 *   start: () => void, stop: () => void, status: () => object}>}
 */
export function createVesselSources(
  plan,
  {
    env = process.env,
    focus = () => null,
    guard = null,
    fetchImpl = undefined,
    now = undefined,
    timers = undefined,
    ingest = ingestVesselReport,
  } = {},
) {
  const shared = { fetchImpl, now, timers };
  const exact = exactIngest(ingest, guard);
  const build = {
    openwaters: () =>
      createOpenWatersSource({
        ...shared,
        ingest,
        focus,
        guard,
        contact: envText(env, 'AIS_CONTACT'),
      }),
    digitraffic: () => createDigitrafficSource({ ...shared, ingest: exact }),
    nmea: () =>
      createNmeaSource({
        ...parseNmeaEndpoints(env?.AIS_NMEA_SOURCES),
        now,
        timers,
        ingest: exact,
      }),
    ferries: () => createFerriesSource({ ...shared, ingest: exact }),
    barentswatch: () =>
      createBarentsWatchSource({
        ...shared,
        ingest: exact,
        clientId: envText(env, 'BARENTSWATCH_CLIENT_ID'),
        clientSecret: envText(env, 'BARENTSWATCH_CLIENT_SECRET'),
      }),
  };
  return plan
    .filter((id) => Object.hasOwn(build, id))
    .map((id) => {
      const reason = vesselSourceUnconfigured(id, env);
      return reason ? unconfiguredSource(id, reason) : build[id]();
    });
}

/**
 * AISStream's status line, from its socket adapter's snapshot.
 * @param {{status: string, error: string|null, lastMessageAt: number|null,
 *   reconnectAttempt: number, nextAttemptAt: number|null}} feed
 * @param {boolean} hasKey
 */
export function aisStreamSourceLine(feed, hasKey) {
  let state = 'failing';
  if (!hasKey) state = 'unconfigured';
  else if (feed.status === 'live') state = 'live';
  else if (feed.status === 'idle' || feed.status === 'connecting')
    state = 'connecting';
  return {
    id: 'aisstream',
    label: SOURCE_LABELS.aisstream,
    ok: state === 'live',
    state,
    error: feed.error || null,
    lastAt: feed.lastMessageAt || null,
    failures: Number(feed.reconnectAttempt) || 0,
    nextAttemptAt: feed.nextAttemptAt || null,
    attribution: 'AISStream (aisstream.io)',
  };
}

/** A status line as `/api/vessels` publishes it: empty fields left out. */
export function publicSourceLine(line) {
  return Object.fromEntries(
    Object.entries(line).filter(
      ([key, value]) =>
        value !== null &&
        value !== undefined &&
        value !== '' &&
        !(key === 'failures' && value === 0),
    ),
  );
}

/**
 * One feed status from every source's line, in the vocabulary the page
 * already reads for AISStream:
 *
 *   - `live` when any source delivered recently: one feed failing does not
 *     make the map stale while another is filling it;
 *   - `connecting` while a source has yet to answer for the first time;
 *   - `stale` when sources delivered before and none does now;
 *   - `down` when nothing has delivered at all.
 *
 * `source` names the sources that are delivering, falling back to the ones
 * that could, so the label never credits a feed that sent nothing.
 * @param {Array<object>} lines Status lines, planned order.
 * @param {number} nowMs
 * @returns {{httpStatus: number, status: string, source: string,
 *   error: string|null, lastMessageAt: number|null, silentForMs: number|null,
 *   reconnectAttempt: number, nextAttemptAt: number|null}}
 */
export function combineVesselFeed(lines, nowMs) {
  const configured = lines.filter((line) => line.state !== 'unconfigured');
  const delivering = configured.filter((line) => line.ok);
  const lastAts = lines.map((line) => line.lastAt).filter(Number.isFinite);
  const lastMessageAt = lastAts.length ? Math.max(...lastAts) : null;

  let status = 'down';
  if (delivering.length) status = 'live';
  else if (
    configured.some((line) => ['connecting', 'idle'].includes(line.state))
  )
    status = 'connecting';
  else if (lastMessageAt !== null) status = 'stale';

  // A source that answered with no vessels is alive but is not what filled
  // the map; AISStream has no count, so it is named whenever it is live.
  const withVessels = delivering.filter((line) => line.count !== 0);
  const named = [withVessels, delivering, configured, lines].find(
    (group) => group.length,
  );
  const problems = (configured.length ? configured : lines)
    .filter((line) => line.error)
    .map((line) => `${line.label}: ${line.error}`)
    .join('; ');
  const retryAts = configured
    .filter((line) => !line.ok)
    .map((line) => line.nextAttemptAt)
    .filter(Number.isFinite);

  const live = status === 'live';
  return {
    httpStatus: configured.length ? 200 : 503,
    status,
    source: (named || []).map((line) => line.label).join(' · '),
    error: live
      ? null
      : problems.slice(0, COMBINED_ERROR_MAX) ||
        (configured.length ? null : 'No vessel source is configured'),
    lastMessageAt,
    silentForMs:
      lastMessageAt === null ? null : Math.max(0, nowMs - lastMessageAt),
    reconnectAttempt: live
      ? 0
      : Math.max(0, ...configured.map((line) => Number(line.failures) || 0)),
    nextAttemptAt: live || !retryAts.length ? null : Math.min(...retryAts),
  };
}

/**
 * How soon a page should ask for vessels again because more are on their way,
 * in milliseconds, or null to leave it at its own pace: the soonest any
 * source names (`askAgainMs` on its status line), and shortly after the
 * sources were started, while one has yet to answer.
 * @param {Array<object>} lines Status lines.
 * @param {{startedAgoMs?: number}} [since] Time since the sources started.
 * @returns {number|null}
 */
export function soonestAskAgain(lines, { startedAgoMs = Infinity } = {}) {
  const times = lines
    .map((line) => line.askAgainMs)
    .filter((ms) => Number.isFinite(ms) && ms > 0);
  if (
    startedAgoMs < CONNECTING_WINDOW_MS &&
    lines.some((line) => line.state === 'connecting')
  )
    times.push(ASK_AGAIN_CONNECTING_MS);
  return times.length ? Math.min(...times) : null;
}

/**
 * The box around the area a page asks vessels for (`lat`, `lon`,
 * `radius_km` on `/api/vessels`), in the shape `/focus` takes. Null for
 * anything that is not a plain area on one side of the antimeridian.
 * @param {number} lat
 * @param {number} lon
 * @param {number} radiusKm
 * @returns {{west: number, south: number, east: number, north: number}|null}
 */
export function focusBoxAround(lat, lon, radiusKm) {
  if (![lat, lon, radiusKm].every(Number.isFinite)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  if (radiusKm <= 0 || radiusKm > 2000) return null;
  const dLat = radiusKm / 111.32;
  const dLon = dLat / Math.max(0.1, Math.cos((lat * Math.PI) / 180));
  const round = (value) => Math.round(value * 1e4) / 1e4;
  const west = round(lon - dLon);
  const east = round(lon + dLon);
  // Like parseFocusBbox: a box across the antimeridian is not guessed at.
  if (west < -180 || east > 180) return null;
  const south = round(Math.max(-90, lat - dLat));
  const north = round(Math.min(90, lat + dLat));
  if (west >= east || south >= north) return null;
  return { west, south, east, north };
}

/**
 * Read `bbox=west,south,east,north` (degrees) from `/api/vessels/focus`.
 * Returns null unless it is four plain numbers, in range and in order: a box
 * that crosses the antimeridian or has no area is not guessed at.
 * @param {string|null|undefined} text
 * @returns {{west: number, south: number, east: number, north: number}|null}
 */
export function parseFocusBbox(text) {
  const parts = String(text ?? '').split(',');
  if (parts.length !== 4) return null;
  if (!parts.every((part) => /^-?\d{1,3}(\.\d{1,12})?$/.test(part.trim())))
    return null;
  const [west, south, east, north] = parts.map(Number);
  if (west < -180 || east > 180 || west >= east) return null;
  if (south < -90 || north > 90 || south >= north) return null;
  return { west, south, east, north };
}
