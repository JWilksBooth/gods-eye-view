/**
 * Ferry operators' own position feeds: the ones that need no key and name
 * each vessel by its MMSI, so a ferry joins the same row an AIS feed writes
 * and is never drawn twice.
 *
 *   - Washington State Ferries (Puget Sound), a plain JSON list;
 *   - Entur (all of Norway), a GraphQL query for vehicles in ferry mode.
 *
 * Operators that publish positions without an MMSI (NY Waterway, NYC Ferry,
 * MBTA, TransLink SEQ) are left out: with only a vessel name or hull number
 * there is nothing to join on.
 *
 * Each feed is asked once a minute, which is as often as the page refreshes.
 */
import { AISSTREAM_STALE_MS, ingestVesselReport } from '../ais-store.js';
import {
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

const FERRIES_LABEL = 'Ferries';
const WSF_LABEL = 'Washington State Ferries';
const ENTUR_LABEL = 'Entur';
const WSF_URL =
  'https://www.wsdot.wa.gov/Ferries/API/Vessels/rest/vessellocations';
const ENTUR_URL = 'https://api.entur.io/realtime/v2/vehicles/graphql';
/** Entur asks every client to name itself; an application name, not a person. */
const ENTUR_CLIENT_NAME = 'poseidon-marine';
// `speed` is left out on purpose: it was empty for every ferry when this was
// written and its unit is not documented, so it is not guessed at.
const ENTUR_QUERY =
  '{ vehicles(mode: FERRY) { vehicleId lastUpdated bearing location { latitude longitude } } }';
const FERRY_INTERVAL_MS = 60_000;
const FERRY_MAX_BYTES = 2 * 1024 * 1024;
const FERRY_STALE_MS = 200_000;
const FAILURE_LADDER = Object.freeze({
  baseMs: FERRY_INTERVAL_MS,
  maxMs: 15 * 60_000,
});
/**
 * These feeds list ferries and nothing else but carry no ship type, so each
 * vessel is given AIS's passenger family. A ferry an AIS feed also hears
 * reports its own type there.
 */
const FERRY_SHIP_TYPE = 60;

/**
 * A ship's MMSI as a number, or null. Ship stations are nine digits starting
 * 2 to 7 (the first three are the flag's code); an operator's own fleet
 * number, or any other id, is not something to join on.
 */
export function shipMmsi(value) {
  const text =
    typeof value === 'number' ? String(value) : String(value ?? '').trim();
  return /^[2-7]\d{8}$/.test(text) ? Number(text) : null;
}

/**
 * WSF writes a time as `/Date(1797633324000-0800)/`: epoch milliseconds, then
 * a zone offset that is only for display and does not move the instant.
 */
export function wsfTimeMs(value) {
  const match = /^\/Date\((\d+)(?:[+-]\d{4})?\)\/$/.exec(String(value ?? ''));
  return match ? Number(match[1]) : null;
}

/** An instant as the store's arrival time, 'MM-DD HH:MM' UTC, or ''. */
function etaText(timeMs) {
  if (timeMs === null) return '';
  const date = new Date(timeMs);
  const two = (value) => String(value).padStart(2, '0');
  return `${two(date.getUTCMonth() + 1)}-${two(date.getUTCDate())} ${two(date.getUTCHours())}:${two(date.getUTCMinutes())}`;
}

/**
 * One Washington State Ferries vessel as a store report, or null without an
 * MMSI or a time. A vessel out of service keeps its last record for weeks;
 * its timestamp says so, and the store drops a fix that old.
 * @param {object} vessel An entry of the `vessellocations` list.
 */
export function wsfVesselReport(vessel) {
  const mmsi = shipMmsi(vessel?.Mmsi);
  const timeMs = wsfTimeMs(vessel?.TimeStamp);
  if (mmsi === null || timeMs === null) return null;
  return {
    mmsi,
    source: WSF_LABEL,
    position: {
      lat: finiteNumber(vessel.Latitude),
      lon: finiteNumber(vessel.Longitude),
      speed: finiteNumber(vessel.Speed),
      course: null,
      heading: finiteNumber(vessel.Heading),
      navStatus: null,
      timeMs,
    },
    static: {
      name: vessel.VesselName,
      type: FERRY_SHIP_TYPE,
      destination: vessel.ArrivingTerminalName,
      eta: etaText(wsfTimeMs(vessel.Eta)),
    },
  };
}

/**
 * One Entur ferry as a store report, or null when its id is not an MMSI
 * (about a quarter carry an operator's own number instead).
 * @param {object} vehicle An entry of the GraphQL `vehicles` list.
 */
export function enturVesselReport(vehicle) {
  const mmsi = shipMmsi(vehicle?.vehicleId);
  const timeMs = Date.parse(vehicle?.lastUpdated);
  if (mmsi === null || !Number.isFinite(timeMs)) return null;
  return {
    mmsi,
    source: ENTUR_LABEL,
    position: {
      lat: finiteNumber(vehicle.location?.latitude),
      lon: finiteNumber(vehicle.location?.longitude),
      speed: null,
      course: null,
      heading: finiteNumber(vehicle.bearing),
      navStatus: null,
      timeMs,
    },
    static: { type: FERRY_SHIP_TYPE },
  };
}

/** The feeds this source reads: how to ask each and how to read its answer. */
const FERRY_FEEDS = Object.freeze([
  Object.freeze({
    id: 'wsf',
    label: WSF_LABEL,
    url: WSF_URL,
    request: Object.freeze({}),
    reports: (body) => (Array.isArray(body) ? body : []).map(wsfVesselReport),
  }),
  Object.freeze({
    id: 'entur',
    label: ENTUR_LABEL,
    url: ENTUR_URL,
    request: Object.freeze({
      method: 'POST',
      headers: Object.freeze({
        'Content-Type': 'application/json',
        'ET-Client-Name': ENTUR_CLIENT_NAME,
      }),
      body: JSON.stringify({ query: ENTUR_QUERY }),
    }),
    reports: (body) => {
      const vehicles = body?.data?.vehicles;
      // A GraphQL server answers a bad query with 200 and an `errors` list.
      if (!Array.isArray(vehicles))
        throw new Error(body?.errors?.[0]?.message || 'no vehicles in answer');
      return vehicles.map(enturVesselReport);
    },
  }),
]);

/**
 * The ferries source.
 * @param {{fetchImpl?: Function, now?: () => number, timers?: typeof systemTimers,
 *   ingest?: (report: object) => boolean}} [options]
 */
export function createFerriesSource({
  fetchImpl = undefined,
  now = () => Date.now(),
  timers = systemTimers,
  ingest = ingestVesselReport,
} = {}) {
  const source = {
    id: 'ferries',
    label: FERRIES_LABEL,
    attribution: `${WSF_LABEL} (WSDOT); ${ENTUR_LABEL}`,
  };
  const feeds = FERRY_FEEDS.map((feed) => ({
    ...feed,
    health: createSourceHealth(FERRY_STALE_MS),
    dueAt: 0,
  }));
  let started = false;
  let abort = new AbortController();

  /**
   * Ask one feed. A vessel without a usable MMSI is counted in `skipped`. One
   * whose last position is older than the store shows is counted in
   * `outdated`: an operator's list keeps a laid-up ferry for weeks, and it
   * must not be counted among the vessels this feed puts on the map.
   * @param {string} id 'wsf' or 'entur'.
   * @returns {Promise<{ok: boolean, vessels?: number, skipped?: number,
   *   outdated?: number, error?: string}>}
   */
  async function pollFeed(id) {
    const feed = feeds.find((entry) => entry.id === id);
    if (!feed) return { ok: false, error: `unknown ferry feed: ${id}` };
    const { signal } = abort;
    try {
      const body = await fetchVesselUpstream(feed.url, {
        ...(fetchImpl ? { fetchImpl } : {}),
        ...feed.request,
        maxBytes: FERRY_MAX_BYTES,
        signal,
        now,
      });
      const receivedAt = now();
      let vessels = 0;
      let skipped = 0;
      let outdated = 0;
      for (const report of feed.reports(body)) {
        if (!report || !ingest(report)) skipped += 1;
        else if (receivedAt - report.position.timeMs > AISSTREAM_STALE_MS)
          outdated += 1;
        else vessels += 1;
      }
      feed.dueAt = receivedAt + FERRY_INTERVAL_MS;
      noteSourceSuccess(feed.health, receivedAt, vessels);
      return { ok: true, vessels, skipped, outdated };
    } catch (error) {
      if (signal.aborted) return { ok: false, error: 'stopped' };
      const waitMs = retryDelayMs(
        error,
        feed.health.failures + 1,
        FAILURE_LADDER,
      );
      feed.dueAt = now() + waitMs;
      noteSourceFailure(feed.health, failureText(error), feed.dueAt);
      return { ok: false, error: feed.health.error };
    }
  }

  /** One turn of the loop: every feed that is due, then wait for the next. */
  async function step() {
    for (const feed of feeds) if (now() >= feed.dueAt) await pollFeed(feed.id);
    const nextDueAt = Math.min(...feeds.map((feed) => feed.dueAt));
    return Math.max(1_000, nextDueAt - now());
  }

  /** The source's line: delivering when any feed is, with each feed listed. */
  function status() {
    const nowMs = now();
    const lines = feeds.map((feed) =>
      sourceStatus(
        { id: feed.id, label: feed.label, attribution: '' },
        { ...feed.health, started },
        nowMs,
      ),
    );
    const ok = lines.some((line) => line.ok);
    const pending = lines.some((line) => line.state === 'connecting');
    const lastAts = lines.map((line) => line.lastAt).filter(Boolean);
    const retryAts = lines.map((line) => line.nextAttemptAt).filter(Boolean);
    let state = 'failing';
    if (!started) state = 'idle';
    else if (ok) state = 'live';
    else if (pending) state = 'connecting';
    return {
      ...source,
      ok,
      state,
      count: lines.reduce((sum, line) => sum + line.count, 0),
      error:
        lines
          .filter((line) => line.error)
          .map((line) => `${line.label}: ${line.error}`)
          .join('; ') || null,
      lastAt: lastAts.length ? Math.max(...lastAts) : null,
      failures: Math.max(...lines.map((line) => line.failures)),
      nextAttemptAt: retryAts.length ? Math.min(...retryAts) : null,
      feeds: lines.map(({ id, label, ok: delivering, count, error }) => ({
        id,
        label,
        ok: delivering,
        count,
        error,
      })),
    };
  }

  const loop = createSourceLoop({ step, timers });

  return {
    ...source,
    start() {
      if (started) return;
      started = true;
      for (const feed of feeds) {
        noteSourceStart(feed.health);
        feed.dueAt = 0;
      }
      abort = new AbortController();
      loop.start();
    },
    stop() {
      started = false;
      loop.stop();
      abort.abort();
    },
    status,
    pollFeed,
    step,
  };
}
