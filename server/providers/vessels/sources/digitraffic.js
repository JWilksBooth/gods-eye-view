/**
 * Digitraffic marine (Fintraffic): the Finnish coastal AIS network, keyless.
 *
 * Positions and vessel details are separate reads. Positions are asked for
 * once a minute, which is how long the service caches them, and only for the
 * last five minutes: the unfiltered answer reaches back a day. Details change
 * rarely and are refreshed every half hour, as the service publishes them.
 *
 * The feed is Class A only and leaves fishing vessels out by design.
 */
import { ingestVesselReport } from '../ais-store.js';
import {
  VESSEL_SOURCE_USER_AGENT,
  createSourceHealth,
  createSourceLoop,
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

const DIGITRAFFIC_URL = 'https://meri.digitraffic.fi';
const DIGITRAFFIC_LABEL = 'Digitraffic';
/** The credit the CC BY 4.0 licence requires, as Fintraffic words it. */
export const DIGITRAFFIC_ATTRIBUTION =
  'Source: Fintraffic / digitraffic.fi, license CC 4.0 BY';
const LOCATIONS_INTERVAL_MS = 60_000;
const LOCATIONS_WINDOW_MS = 5 * 60_000;
const METADATA_INTERVAL_MS = 30 * 60_000;
/** A failed details read is tried again sooner than a good one is refreshed. */
const METADATA_RETRY_MS = 5 * 60_000;
const DIGITRAFFIC_MAX_BYTES = 8 * 1024 * 1024;
const DIGITRAFFIC_STALE_MS = 200_000;
const FAILURE_LADDER = Object.freeze({
  baseMs: LOCATIONS_INTERVAL_MS,
  maxMs: 15 * 60_000,
});

/**
 * Digitraffic sends an arrival time as AIS packs it: month in four bits, day
 * in five, hour in five, minute in six. Returns 'MM-DD HH:MM' UTC, or '' when
 * any part is unset (month 0, day 0, hour 24, minute 60).
 * @param {number} packed
 */
export function unpackEta(packed) {
  if (!Number.isInteger(packed) || packed <= 0) return '';
  const month = (packed >> 16) & 15;
  const day = (packed >> 11) & 31;
  const hour = (packed >> 6) & 31;
  const minute = packed & 63;
  if (month < 1 || month > 12 || day < 1 || hour > 23 || minute > 59) return '';
  const two = (value) => String(value).padStart(2, '0');
  return `${two(month)}-${two(day)} ${two(hour)}:${two(minute)}`;
}

/** The sum of two reference-point distances, or null when neither is known. */
function span(a, b) {
  const total =
    Math.max(0, finiteNumber(a) ?? 0) + Math.max(0, finiteNumber(b) ?? 0);
  return total > 0 ? total : null;
}

/**
 * One vessel-details record as a store report (static fields only).
 * @param {object} record An entry of `/api/ais/v1/vessels`.
 */
export function vesselDetailsReport(record) {
  const draught = finiteNumber(record?.draught);
  return {
    mmsi: record?.mmsi,
    source: DIGITRAFFIC_LABEL,
    static: {
      name: record?.name,
      callsign: record?.callSign,
      imo: record?.imo,
      type: record?.shipType,
      destination: record?.destination,
      // Distances from the position antenna to bow, stern, port and starboard.
      length: span(record?.referencePointA, record?.referencePointB),
      beam: span(record?.referencePointC, record?.referencePointD),
      // Sent in tenths of a metre.
      draught: draught !== null && draught > 0 ? draught / 10 : null,
      eta: unpackEta(record?.eta),
    },
  };
}

/**
 * One position feature as a store report, or null without coordinates.
 * `timestampExternal` is when the network received the report; the feature's
 * own `timestamp` is only the UTC second and cannot date a fix.
 * @param {object} feature A feature of `/api/ais/v1/locations`.
 */
export function vesselLocationReport(feature) {
  const coordinates = feature?.geometry?.coordinates;
  const props = feature?.properties;
  if (!Array.isArray(coordinates) || !props) return null;
  return {
    mmsi: props.mmsi ?? feature.mmsi,
    source: DIGITRAFFIC_LABEL,
    position: {
      lon: finiteNumber(coordinates[0]),
      lat: finiteNumber(coordinates[1]),
      speed: finiteNumber(props.sog),
      course: finiteNumber(props.cog),
      heading: finiteNumber(props.heading),
      navStatus: finiteNumber(props.navStat),
      timeMs: finiteNumber(props.timestampExternal),
      aisClass: 'A',
    },
  };
}

/**
 * The start of the positions window: five minutes back, on the whole minute
 * so that every request inside one minute shares the service's cached answer.
 */
export function locationsFrom(nowMs) {
  return Math.floor((nowMs - LOCATIONS_WINDOW_MS) / 60_000) * 60_000;
}

/**
 * The Digitraffic source.
 * @param {{fetchImpl?: Function, now?: () => number, timers?: typeof systemTimers,
 *   ingest?: (report: object) => boolean, baseUrl?: string}} [options]
 */
export function createDigitrafficSource({
  fetchImpl = undefined,
  now = () => Date.now(),
  timers = systemTimers,
  ingest = ingestVesselReport,
  baseUrl = DIGITRAFFIC_URL,
} = {}) {
  const source = {
    id: 'digitraffic',
    label: DIGITRAFFIC_LABEL,
    attribution: DIGITRAFFIC_ATTRIBUTION,
  };
  // The service lifts its anonymous limits for a client that names itself
  // here. An application name only: its terms forbid personal data in it.
  const headers = { 'Digitraffic-User': VESSEL_SOURCE_USER_AGENT };
  const health = createSourceHealth(DIGITRAFFIC_STALE_MS);
  const counters = { details: 0, detailsError: null };
  let detailsDueAt = 0;
  let abort = new AbortController();

  const read = (path, signal) =>
    fetchVesselUpstream(`${baseUrl}${path}`, {
      ...(fetchImpl ? { fetchImpl } : {}),
      headers,
      maxBytes: DIGITRAFFIC_MAX_BYTES,
      signal,
      now,
    });

  /**
   * Refresh names, types and sizes. A failure is kept in the status line and
   * tried again in five minutes; positions carry on without it.
   * @returns {Promise<{ok: boolean, vessels?: number, error?: string}>}
   */
  async function pollDetails() {
    const { signal } = abort;
    try {
      const records = await read('/api/ais/v1/vessels', signal);
      let vessels = 0;
      for (const record of Array.isArray(records) ? records : [])
        if (ingest(vesselDetailsReport(record))) vessels += 1;
      detailsDueAt = now() + METADATA_INTERVAL_MS;
      counters.details = vessels;
      counters.detailsError = null;
      return { ok: true, vessels };
    } catch (error) {
      if (signal.aborted) return { ok: false, error: 'stopped' };
      detailsDueAt = now() + METADATA_RETRY_MS;
      counters.detailsError = failureText(error);
      return { ok: false, error: counters.detailsError };
    }
  }

  /**
   * Read the positions of the last five minutes.
   * @returns {Promise<{ok: boolean, waitMs: number, vessels?: number, error?: string}>}
   */
  async function pollLocations() {
    const { signal } = abort;
    try {
      const collection = await read(
        `/api/ais/v1/locations?from=${locationsFrom(now())}`,
        signal,
      );
      let vessels = 0;
      for (const feature of collection?.features || []) {
        const report = vesselLocationReport(feature);
        if (report && ingest(report)) vessels += 1;
      }
      noteSourceSuccess(health, now(), vessels);
      return { ok: true, waitMs: LOCATIONS_INTERVAL_MS, vessels };
    } catch (error) {
      if (signal.aborted)
        return { ok: false, waitMs: LOCATIONS_INTERVAL_MS, error: 'stopped' };
      const waitMs = retryDelayMs(error, health.failures + 1, FAILURE_LADDER);
      noteSourceFailure(health, failureText(error), now() + waitMs);
      return { ok: false, waitMs, error: health.error };
    }
  }

  /** One turn of the loop: details when they are due, then positions. */
  async function step() {
    // Details first, so the rows the positions build already carry a name.
    if (now() >= detailsDueAt) await pollDetails();
    return (await pollLocations()).waitMs;
  }

  const loop = createSourceLoop({ step, timers });

  return {
    ...source,
    start() {
      if (health.started) return;
      noteSourceStart(health);
      abort = new AbortController();
      loop.start();
    },
    stop() {
      health.started = false;
      loop.stop();
      abort.abort();
    },
    status: () => sourceStatus(source, health, now(), { ...counters }),
    pollDetails,
    pollLocations,
    step,
  };
}
