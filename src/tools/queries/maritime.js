/** Maritime queries over the live vessel source (src/sources/live). */

import { isSeaEdition } from '../../edition/index.js';
import { suggestView } from '../views.js';
import { defineTool, ToolError } from '../catalog.js';
import {
  AREA_SCHEMA,
  areaCenter,
  areaContains,
  areaRadiusKm,
  distanceKm,
  resolveArea,
} from '../area.js';
import {
  LIMIT_SCHEMA,
  breakdown,
  breakdownPhrase,
  capRows,
  countNoun,
  isoTime,
  numericSummary,
  thinEvenly,
} from '../results.js';
import { normalizeVesselType } from '../../data/vesselTypes.js';
import {
  VESSEL_CATEGORIES,
  VESSEL_CATEGORY_GROUPS,
  vesselCategory,
  vesselCategoryGroup,
} from '../../data/vesselCategories.js';

const MMSI_SCHEMA = Object.freeze({
  type: 'string',
  pattern: '^\\d{5,10}$',
  description: 'Maritime Mobile Service Identity, such as "366999712".',
});
const MAX_TRACK_POINTS = 200;
const ALL_VESSELS = 1_000_000;
/** More vessels due within this long are worth waiting for; later ones are not. */
const WORTH_WAITING_MS = 3_000;
/** Times one question asks the feed at most. */
const MAX_ASKS = 4;
/**
 * The same for a question that has waited for another one: the app looks up
 * an area only some seconds after the one before it.
 */
const MAX_ASKS_AFTER_ANOTHER = 6;
/** Vessels due within this long are said to be on their way. */
const ON_THEIR_WAY_MS = 8_000;
/** How long an area question waits for the ones before it. */
const MAX_WAIT_IN_LINE_MS = 20_000;
// What `category` accepts: a category, or a group of them ("commercial" is
// cargo, tanker, passenger and high-speed craft together).
const CATEGORY_FILTERS = Object.freeze([
  ...new Set([
    ...VESSEL_CATEGORIES.map((category) => category.id),
    ...VESSEL_CATEGORY_GROUPS.map((group) => group.id),
  ]),
]);

const round = (value, digits) =>
  Number.isFinite(value) ? Number(value.toFixed(digits)) : null;
const text = (value) => (typeof value === 'string' && value ? value : null);
// AIS sends ship types as ITU-R M.1371 codes ("70" to "79" are all cargo), so
// a code reads as its family ("CARGO"), which is what group_by counts and the
// type filter matches; text types pass through. Type 0 is "not available" and
// reads as unknown.
const vesselType = (value) => normalizeVesselType(text(value) ?? '') || null;

// Crews type the destination by hand; one with no letters ("0", "---") names
// no port and reads as unknown.
const vesselDestination = (value) => {
  const destination = text(value);
  return destination && /\p{L}/u.test(destination) ? destination : null;
};

// The kind of traffic a vessel is (src/data/vesselCategories.js): from its AIS
// type, or for a vessel that reports none, from its AIS class.
const recordCategory = (record) =>
  vesselCategory({
    type: record.type,
    aisClass: record.aisClass,
    mmsi: record.id,
  });

function vesselRow(record, from) {
  const point = { lat: record.latitude, lon: record.longitude };
  return {
    mmsi: record.id,
    name: text(record.name),
    imo: text(record.imo),
    type: vesselType(record.type),
    category: recordCategory(record),
    destination: vesselDestination(record.destination),
    lat: round(record.latitude, 5),
    lon: round(record.longitude, 5),
    speed_mps: round(record.speedMps, 1),
    course_deg: round(record.courseDeg, 0),
    heading_deg: round(record.headingDeg, 0),
    // AIS navigational status code, 0 to 14 (0 under way, 1 at anchor, 5 moored).
    nav_status: Number.isInteger(record.navStatus) ? record.navStatus : null,
    callsign: text(record.callsign),
    length_m: round(record.lengthM, 1),
    beam_m: round(record.beamM, 1),
    draught_m: round(record.draughtM, 1),
    // As broadcast: 'MM-DD HH:MM' UTC, with no year.
    eta: text(record.eta),
    ais_class: text(record.aisClass),
    observed_at: isoTime(record.observedAtMs),
    ...(from ? { distance_km: round(distanceKm(from, point), 1) } : {}),
  };
}

/**
 * Resolves after `ms`, or as soon as `until` does, saying whether it did;
 * rejects as soon as `signal` aborts.
 */
function pause(ms, signal, until = null) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const end = (early) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      resolve(early);
    };
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(end, ms, false);
    signal?.addEventListener('abort', stop, { once: true });
    until?.then(() => end(true));
  });
}

/**
 * Every vessel the source retains, or with `area`, every vessel around it.
 * The source's default is the newest few thousand, which can leave out a
 * vessel the server still holds; asking for more than any server keeps lets
 * the server return all of them. The area lets a server answer for that
 * place alone; callers still keep only the vessels inside it.
 *
 * A server may say that more vessels are due in a moment: it has just opened
 * its feeds, or is looking this area up for the first time. Then the question
 * waits that moment and asks again, `maxAsks` times at most.
 */
async function readVessels(services, signal, area, maxAsks = MAX_ASKS) {
  const center = area ? areaCenter(area) : null;
  const ask = () =>
    services.vessels.getSnapshot(
      {
        maxRows: ALL_VESSELS,
        ...(center
          ? {
              area: {
                lat: center.lat,
                lon: center.lon,
                radiusKm: areaRadiusKm(area),
              },
            }
          : {}),
      },
      { signal },
    );
  let snapshot = await ask();
  for (
    let asked = 1;
    asked < maxAsks &&
    snapshot.askAgainMs > 0 &&
    snapshot.askAgainMs <= WORTH_WAITING_MS;
    asked += 1
  ) {
    await pause(snapshot.askAgainMs, signal);
    snapshot = await ask();
  }
  return snapshot;
}

/** The last area question in line at each vessel source, when it is done. */
const lines = new WeakMap();

/**
 * Every vessel around `area`. The sea edition's app looks ships up for one
 * area at a time, the one named last, so questions asked together would take
 * it from each other and none would get a full answer: they go one by one.
 * One that has waited long enough reads what the app already holds, without
 * naming its area, and so without the ships still to be looked up there.
 */
async function readAreaVessels(services, signal, area) {
  if (!isSeaEdition()) return readVessels(services, signal, area);
  const { vessels } = services;
  const before = lines.get(vessels);
  let leave;
  const done = new Promise((resolve) => {
    leave = resolve;
  });
  const line = before ? before.then(() => done) : done;
  lines.set(vessels, line);
  line.then(() => {
    if (lines.get(vessels) === line) lines.delete(vessels);
  });
  try {
    if (!before) return await readVessels(services, signal, area);
    if (await pause(MAX_WAIT_IN_LINE_MS, signal, before))
      return await readVessels(services, signal, area, MAX_ASKS_AFTER_ANOTHER);
    return {
      ...(await readVessels(services, signal, null, 1)),
      askAgainMs: WORTH_WAITING_MS,
    };
  } finally {
    leave();
  }
}

function snapshotInfo(snapshot) {
  return {
    source: snapshot.source ?? null,
    coverage: snapshot.coverage ?? null,
    observed_at: isoTime(snapshot.observedAtMs),
    freshness: snapshot.freshness ?? 'unknown',
  };
}

/**
 * What an answer still lacks:
 *
 *   - `feeds`: nothing has been heard yet. The app opens its ship feeds on
 *     the first question, so that question can be answered before they are
 *     up. A feed that has failed already is not starting: it may never answer;
 *   - `ships`: more are due within seconds;
 *   - `all`: the sea edition holds none here and no feed of its answers, so
 *     there may be any number. (The default edition has one feed, and says
 *     only that its data may be stale.)
 *
 * Null when it lacks nothing that is known of.
 */
function missingFrom(snapshot) {
  const empty = !snapshot.records.length;
  if (
    empty &&
    ['connecting', 'idle'].includes(snapshot.transportStatus) &&
    !(snapshot.reconnectAttempt > 0)
  )
    return 'feeds';
  if (snapshot.askAgainMs > 0 && snapshot.askAgainMs <= ON_THEIR_WAY_MS)
    return 'ships';
  return empty && snapshot.freshness === 'stale' && isSeaEdition()
    ? 'all'
    : null;
}

const FEEDS_STARTING =
  ' The ship feed is still connecting and holds no positions yet: ask ' +
  'again in a few seconds.';

/** The rows found. None found is no count while something is missing. */
function foundRows(rows, limit, missing) {
  return {
    ...capRows(rows, limit),
    ...(missing && !rows.length && isSeaEdition()
      ? { total: null, truncated: null }
      : {}),
    ...(['feeds', 'ships'].includes(missing) ? { still_arriving: true } : {}),
  };
}

export const vesselsInArea = defineTool({
  name: 'vessels_in_area',
  title: 'Vessels in an area',
  description:
    'Ships currently reported by AIS inside an area, nearest the center ' +
    'first, optionally filtered by vessel type or by category (commercial ' +
    'or recreational traffic, fishing, service craft and so on). group_by ' +
    'counts every matched ship by type, category or destination, and stats ' +
    'summarizes their speed; both cover all matches, not just the rows ' +
    'returned.',
  inputSchema: {
    type: 'object',
    properties: {
      area: AREA_SCHEMA,
      type: {
        type: 'string',
        minLength: 1,
        maxLength: 40,
        description: 'Vessel type to match, such as "tanker" or "cargo".',
      },
      category: {
        type: 'string',
        enum: CATEGORY_FILTERS,
        description:
          'Kind of traffic to keep. "commercial" is cargo, tanker, ' +
          'passenger and highspeed together; "service" is tugs, pilots and ' +
          'other working craft; "government" is military, law enforcement ' +
          'and search and rescue; "recreational" is sailing and pleasure ' +
          'craft, including Class B vessels that report no type.',
      },
      group_by: {
        type: 'string',
        enum: ['type', 'category', 'destination'],
        description: 'Count matched vessels by this field, largest first.',
      },
      stats: {
        type: 'boolean',
        description: 'Summarize speed over matched vessels.',
      },
      limit: LIMIT_SCHEMA,
    },
    required: ['area'],
    additionalProperties: false,
  },
  requires: ['vessels'],
  async run(args, { services, signal }) {
    const area = await resolveArea(args.area, { services, signal });
    const center = areaCenter(area);
    const snapshot = await readAreaVessels(services, signal, area);
    const missing = missingFrom(snapshot);
    const wanted = args.type?.toLowerCase();
    const inCategory = (record) => {
      if (!args.category) return true;
      const category = recordCategory(record);
      return (
        category === args.category ||
        vesselCategoryGroup(category) === args.category
      );
    };
    const rows = snapshot.records
      .filter(
        (record) =>
          areaContains(area, { lat: record.latitude, lon: record.longitude }) &&
          (!wanted ||
            (vesselType(record.type) ?? '').toLowerCase().includes(wanted)) &&
          inCategory(record),
      )
      .map((record) => vesselRow(record, center))
      .sort((a, b) => a.distance_km - b.distance_km);
    const kind = [args.category, args.type, 'vessel'].filter(Boolean).join(' ');
    const groups = args.group_by ? breakdown(rows, args.group_by) : null;
    const counted =
      `${countNoun(rows.length, kind)} in ${area.label}` +
      (missing === 'ships' ? ' so far' : '') +
      (groups ? breakdownPhrase(groups, args.group_by) : '');
    return {
      summary:
        missing === 'all'
          ? `No ship feed is answering right now, so ${kind}s in ` +
            `${area.label} are unknown.`
          : missing === 'feeds'
            ? `${counted}.${FEEDS_STARTING}`
            : counted +
              (snapshot.freshness === 'stale' ? ' (data may be stale).' : '.') +
              (missing === 'ships'
                ? ' More ships there are still being looked up: ask again ' +
                  'in a few seconds.'
                : ''),
      data: {
        view: suggestView(services, { area, layers: ['ais-live-vessels'] }),
        ...foundRows(rows, args.limit, missing),
        ...(groups ? { breakdown: groups } : {}),
        ...(args.stats
          ? { stats: { speed_mps: numericSummary(rows, 'speed_mps') } }
          : {}),
        ...snapshotInfo(snapshot),
      },
    };
  },
});

export const findVessel = defineTool({
  name: 'find_vessel',
  title: 'Find a vessel',
  description:
    'Find ships currently reported anywhere by MMSI, IMO number or name. ' +
    'Names match when they contain the given text.',
  inputSchema: {
    type: 'object',
    properties: {
      mmsi: MMSI_SCHEMA,
      imo: { type: 'string', pattern: '^\\d{7}$' },
      name: { type: 'string', minLength: 2, maxLength: 60 },
      limit: LIMIT_SCHEMA,
    },
    additionalProperties: false,
  },
  requires: ['vessels'],
  async run(args, { services, signal }) {
    const given = ['mmsi', 'imo', 'name'].filter((key) => args[key] != null);
    if (given.length !== 1)
      throw new ToolError(
        'invalid_arguments',
        'Give exactly one of mmsi, imo or name',
      );
    const [key] = given;
    const wanted = args[key].trim().toUpperCase();
    const matches = {
      mmsi: (record) => record.id === wanted,
      imo: (record) => String(record.imo).replace(/^IMO/i, '') === wanted,
      name: (record) => String(record.name).toUpperCase().includes(wanted),
    }[key];
    const snapshot = await readVessels(services, signal);
    const missing = missingFrom(snapshot);
    const rows = snapshot.records
      .filter(matches)
      .map((record) => vesselRow(record));
    return {
      summary: rows.length
        ? `Found ${countNoun(rows.length, 'vessel')} with ${key} ${args[key]}.`
        : `No vessel with ${key} ${args[key]} is currently reported.` +
          ({
            feeds: FEEDS_STARTING,
            ships:
              ' More ships are still arriving: ask again in a few seconds.',
            all: ' No ship feed is answering right now.',
          }[missing] ?? ''),
      data: {
        // Ships cannot be followed from a link; one match is framed closely.
        view:
          rows.length === 1
            ? suggestView(services, {
                point: { lat: rows[0].lat, lon: rows[0].lon },
                layers: ['ais-live-vessels'],
                altitudeM: 5_000,
              })
            : null,
        ...foundRows(rows, args.limit, missing),
        ...snapshotInfo(snapshot),
      },
    };
  },
});

export const getVesselTrack = defineTool({
  name: 'get_vessel_track',
  title: 'Vessel track',
  description:
    'Recent positions of one ship by MMSI, oldest first. Long tracks are ' +
    `evenly thinned to at most ${MAX_TRACK_POINTS} points.`,
  inputSchema: {
    type: 'object',
    properties: { mmsi: MMSI_SCHEMA },
    required: ['mmsi'],
    additionalProperties: false,
  },
  requires: ['vessels'],
  async run(args, { services, signal }) {
    const track = await services.vessels.getTrack(args.mmsi, { signal });
    const points = track.records
      .filter((point) => Number.isFinite(point.observedAtMs))
      .sort((a, b) => a.observedAtMs - b.observedAtMs);
    const kept = thinEvenly(points, MAX_TRACK_POINTS);
    return {
      summary: points.length
        ? `${countNoun(points.length, 'position')} for ${args.mmsi} from ${isoTime(points[0].observedAtMs)} to ${isoTime(points.at(-1).observedAtMs)}.`
        : `No recent track is available for ${args.mmsi}.`,
      data: {
        view: kept.length
          ? suggestView(services, {
              point: { lat: kept.at(-1).latitude, lon: kept.at(-1).longitude },
              layers: ['ais-live-vessels'],
              altitudeM: 20_000,
            })
          : null,
        mmsi: args.mmsi,
        total: points.length,
        returned: kept.length,
        thinned: kept.length < points.length,
        points: kept.map((point) => ({
          time: isoTime(point.observedAtMs),
          lat: round(point.latitude, 5),
          lon: round(point.longitude, 5),
        })),
      },
    };
  },
});
