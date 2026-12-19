/**
 * BarentsWatch Live AIS: the Norwegian Coastal Administration's network
 * (shore stations, offshore stations and satellites over the Norwegian
 * economic zone), for an operator who has registered an AIS client there.
 *
 * It runs only with `BARENTSWATCH_CLIENT_ID` and `BARENTSWATCH_CLIENT_SECRET`
 * set. A token comes from the OAuth2 client-credentials grant and is reused
 * until shortly before it expires; the latest position and static data of
 * every vessel heard in the last five minutes is then read once a minute.
 *
 * The secret is sent only to the token endpoint and never logged, and no
 * error text this module builds includes it.
 */
import { ingestVesselReport } from '../ais-store.js';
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

const BARENTSWATCH_LABEL = 'BarentsWatch';
/**
 * "Data delivered by BarentsWatch" is the credit its terms ask for; the rest
 * is the form the Norwegian licence for open government data prescribes.
 */
export const BARENTSWATCH_ATTRIBUTION =
  'Data delivered by BarentsWatch. Contains data under the Norwegian licence for Open Government data (NLOD) distributed by the Norwegian Coastal Administration.';
const TOKEN_URL = 'https://id.barentswatch.no/connect/token';
const LATEST_URL = 'https://live.ais.barentswatch.no/live/v1/latest/combined';
const POLL_INTERVAL_MS = 60_000;
const POLL_WINDOW_MS = 5 * 60_000;
/** A token is replaced this long before it expires, never used to the last second. */
const TOKEN_MARGIN_MS = 5 * 60_000;
const TOKEN_MAX_BYTES = 64 * 1024;
const BARENTSWATCH_MAX_BYTES = 16 * 1024 * 1024;
const BARENTSWATCH_STALE_MS = 200_000;
const FAILURE_LADDER = Object.freeze({
  baseMs: POLL_INTERVAL_MS,
  maxMs: 15 * 60_000,
});
/** Asking again cannot fix a rejected credential; this only notices a new one. */
const CREDENTIALS_REJECTED_WAIT_MS = 60 * 60_000;

/**
 * BarentsWatch's arrival time as the store's 'MM-DD HH:MM' UTC, or ''. It is
 * sent as the eight digits `MMDDHHmm` ('00002460' when unset); an ISO
 * date-time is read too, since the published schema calls it only a string.
 * @param {unknown} value
 */
export function barentsWatchEta(value) {
  const text = String(value ?? '').trim();
  let parts = /^(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(text)?.slice(1).map(Number);
  if (!parts && /^\d{4}-\d{2}-\d{2}T/.test(text)) {
    const date = new Date(text);
    if (!Number.isNaN(date.getTime()))
      parts = [
        date.getUTCMonth() + 1,
        date.getUTCDate(),
        date.getUTCHours(),
        date.getUTCMinutes(),
      ];
  }
  if (!parts) return '';
  const [month, day, hour, minute] = parts;
  if (month < 1 || month > 12 || day < 1 || day > 31) return '';
  if (hour > 23 || minute > 59) return '';
  const two = (number) => String(number).padStart(2, '0');
  return `${two(month)}-${two(day)} ${two(hour)}:${two(minute)}`;
}

/** The sum of two dimension fields, or null when neither is known. */
function span(a, b) {
  const total =
    Math.max(0, finiteNumber(a) ?? 0) + Math.max(0, finiteNumber(b) ?? 0);
  return total > 0 ? total : null;
}

/**
 * One `latest/combined` record (the `Full` model) as a store report, or null
 * when it has no time to date its fix by.
 * @param {object} record
 */
export function barentsWatchVesselReport(record) {
  const timeMs = Date.parse(record?.msgtime);
  if (!Number.isFinite(timeMs)) return null;
  const draught = finiteNumber(record.draught);
  return {
    mmsi: record.mmsi,
    source: BARENTSWATCH_LABEL,
    position: {
      lat: finiteNumber(record.latitude),
      lon: finiteNumber(record.longitude),
      speed: finiteNumber(record.speedOverGround),
      course: finiteNumber(record.courseOverGround),
      heading: finiteNumber(record.trueHeading),
      navStatus: finiteNumber(record.navigationalStatus),
      timeMs,
      aisClass: record.reportClass ?? record.aisClass,
    },
    static: {
      name: record.name,
      callsign: record.callSign,
      imo: record.imoNumber,
      type: record.shipType,
      destination: record.destination,
      length:
        finiteNumber(record.shipLength) ||
        span(record.dimensionA, record.dimensionB),
      beam:
        finiteNumber(record.shipWidth) ||
        span(record.dimensionC, record.dimensionD),
      // Sent in tenths of a metre.
      draught: draught !== null && draught > 0 ? draught / 10 : null,
      eta: barentsWatchEta(record.eta),
    },
  };
}

/** The start of the window asked for: five minutes back, on the whole minute. */
function sinceText(nowMs) {
  const since = Math.floor((nowMs - POLL_WINDOW_MS) / 60_000) * 60_000;
  return new Date(since).toISOString();
}

/**
 * The BarentsWatch source.
 * @param {{clientId: string, clientSecret: string, fetchImpl?: Function,
 *   now?: () => number, timers?: typeof systemTimers,
 *   ingest?: (report: object) => boolean}} options
 */
export function createBarentsWatchSource({
  clientId,
  clientSecret,
  fetchImpl = undefined,
  now = () => Date.now(),
  timers = systemTimers,
  ingest = ingestVesselReport,
} = {}) {
  const source = {
    id: 'barentswatch',
    label: BARENTSWATCH_LABEL,
    attribution: BARENTSWATCH_ATTRIBUTION,
  };
  const health = createSourceHealth(BARENTSWATCH_STALE_MS);
  /** @type {{value: string, expiresAt: number}|null} */
  let token = null;
  let abort = new AbortController();

  const read = (url, signal, options) =>
    fetchVesselUpstream(url, {
      ...(fetchImpl ? { fetchImpl } : {}),
      signal,
      now,
      ...options,
    });

  /** A bearer token, fetched only when the held one is missing or near its end. */
  async function accessToken(signal) {
    if (token && now() < token.expiresAt) return token.value;
    token = null;
    let answer;
    try {
      answer = await read(TOKEN_URL, signal, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          scope: 'ais',
          grant_type: 'client_credentials',
        }).toString(),
        maxBytes: TOKEN_MAX_BYTES,
      });
    } catch (error) {
      // The identity server answers a bad client id or secret with 400 or 401.
      if (error?.status === 400 || error?.status === 401)
        throw Object.assign(
          new Error(
            `BarentsWatch rejected the client id or secret (HTTP ${error.status})`,
          ),
          { credentialsRejected: true },
        );
      throw error;
    }
    const value =
      typeof answer?.access_token === 'string' ? answer.access_token : '';
    if (!value)
      throw new Error('BarentsWatch token answer had no access_token');
    const lifetimeMs = (finiteNumber(answer.expires_in) ?? 0) * 1000;
    token = {
      value,
      expiresAt: now() + Math.max(30_000, lifetimeMs - TOKEN_MARGIN_MS),
    };
    return value;
  }

  /**
   * Read the vessels heard in the last five minutes.
   * @returns {Promise<{ok: boolean, waitMs: number, vessels?: number, error?: string}>}
   */
  async function poll() {
    const { signal } = abort;
    try {
      const bearer = await accessToken(signal);
      const query = new URLSearchParams({
        modelType: 'Full',
        modelFormat: 'Json',
        since: sinceText(now()),
      });
      const records = await read(`${LATEST_URL}?${query}`, signal, {
        headers: { Authorization: `Bearer ${bearer}` },
        maxBytes: BARENTSWATCH_MAX_BYTES,
      });
      let vessels = 0;
      for (const record of Array.isArray(records) ? records : []) {
        const report = barentsWatchVesselReport(record);
        if (report && ingest(report)) vessels += 1;
      }
      noteSourceSuccess(health, now(), vessels);
      return { ok: true, waitMs: POLL_INTERVAL_MS, vessels };
    } catch (error) {
      if (signal.aborted)
        return { ok: false, waitMs: POLL_INTERVAL_MS, error: 'stopped' };
      // The data endpoint refusing the token means it is no longer good; the
      // next turn asks for a new one instead of presenting this one again.
      if (error?.status === 401 || error?.status === 403) token = null;
      const waitMs = error?.credentialsRejected
        ? CREDENTIALS_REJECTED_WAIT_MS
        : retryDelayMs(error, health.failures + 1, FAILURE_LADDER);
      noteSourceFailure(health, failureText(error), now() + waitMs);
      return { ok: false, waitMs, error: health.error };
    }
  }

  const step = async () => (await poll()).waitMs;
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
    status: () => sourceStatus(source, health, now()),
    poll,
    step,
  };
}
