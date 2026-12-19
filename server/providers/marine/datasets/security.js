/**
 * Maritime security: attacks, hijackings, boardings and suspicious approaches
 * reported to UK Maritime Trade Operations (UKMTO), the reporting centre for
 * merchant ships in the Red Sea, Gulf of Aden, Arabian Sea and Gulf.
 *
 * The feed is the one UKMTO's own alerts page reads. It is not a documented
 * API and sends no CORS header, so it is read here, cached, and a failure
 * leaves the last answer standing.
 */
import https from 'node:https';
import zlib from 'node:zlib';
import {
  MARINE_FETCH_TIMEOUT_MS,
  MARINE_USER_AGENT,
  cleanText,
  distinctFeatures,
  finite,
  marineFeature,
  parseTime,
  retryAfterMs,
  sourceId,
} from '../common.js';

const UKMTO_INCIDENTS = 'https://sccd.royalnavy.mod.uk/api/ukmto/all';
const UKMTO_PAGE = 'https://www.ukmto.org/maritime-security-alerts';
const DAY_MS = 24 * 60 * 60_000;

/** How far back an incident still shows. */
const INCIDENT_WINDOW_MS = 365 * DAY_MS;

/** A UKMTO incident type as one of the layer's kinds. */
export function securityKind(type) {
  const value = String(type || '').toLowerCase();
  if (value.includes('hijack')) return 'hijack';
  if (value.includes('attack')) return 'attack';
  if (value.includes('boarding')) return 'boarding';
  if (value.includes('suspicious')) return 'suspicious';
  if (value.includes('advisory')) return 'advisory';
  return 'other';
}

/** UKMTO writes ".", "NONE" or "NA" for a vessel it does not name. */
const named = (value) => {
  const text = cleanText(value, 80);
  return text && /[a-z0-9]/i.test(text) && !/^(?:none|na)$/i.test(text)
    ? text
    : null;
};

/**
 * UKMTO's incident list as features, newest first.
 * @param {unknown} rows The feed's JSON array.
 * @param {{sinceMs?: number}} [options] Drop incidents older than this.
 */
export function securityIncidentFeatures(rows, { sinceMs = 0 } = {}) {
  const features = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const time = parseTime(row?.utcDateOfIncident || row?.utcDateCreated);
    if (!Number.isFinite(time) || time < sinceMs) continue;
    const type = cleanText(row.incidentTypeName, 60);
    const place = cleanText(row.place, 80);
    const pdf = cleanText(row.pdf, 500);
    const feature = marineFeature({
      id:
        sourceId('ukmto', row.sitecoreId) ??
        sourceId('ukmto', row.incidentNumber, time) ??
        sourceId('ukmto', time),
      kind: securityKind(type),
      name: [type, place].filter(Boolean).join(' · ') || 'Incident',
      lat: finite(row.locationLatitude),
      lon: finite(row.locationLongitude),
      time,
      url: pdf && /^https:\/\//i.test(pdf) ? pdf : UKMTO_PAGE,
      props: {
        type,
        place,
        vesselType: named(row.vesselType),
        vessel: named(row.vesselName),
        crewHeld: finite(row.crewHeld) > 0 ? finite(row.crewHeld) : null,
        underPirateControl: row.vesselUnderPirateControl === true ? true : null,
        details: cleanText(
          String(row.otherDetails || '').replace(/\s+/g, ' '),
          400,
        ),
        issuer: cleanText(row.incidentIssuer, 40),
      },
    });
    features.push(feature);
  }
  return distinctFeatures(features).sort((a, b) => b.time - a.time);
}

const MAX_INCIDENT_BYTES = 8 * 1024 * 1024;

/**
 * One plain HTTPS GET for JSON. UKMTO's host answers 403 to the headers
 * Node's `fetch` adds for a browser-style request, and 200 to the same
 * User-Agent sent plainly, so this feed is read with `node:https`. The
 * request names this app exactly as every other sea feed does.
 */
export function plainJsonRequest(
  url,
  {
    signal = null,
    timeoutMs = MARINE_FETCH_TIMEOUT_MS,
    maxBytes = MAX_INCIDENT_BYTES,
    get = https.get,
  } = {},
) {
  // `timeout` below only measures silence: a deadline ends a trickle too.
  const deadline = AbortSignal.timeout(timeoutMs);
  return new Promise((resolve, reject) => {
    const request = get(
      url,
      {
        headers: {
          'User-Agent': MARINE_USER_AGENT,
          Accept: 'application/json',
          'Accept-Encoding': 'gzip',
        },
        timeout: timeoutMs,
        signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      },
      (response) => {
        if (response.statusCode !== 200) {
          response.resume();
          reject(
            Object.assign(new Error(`HTTP ${response.statusCode}`), {
              status: response.statusCode,
              retryAfterMs: retryAfterMs(response.headers?.['retry-after']),
            }),
          );
          return;
        }
        const chunks = [];
        let size = 0;
        response.on('data', (chunk) => {
          size += chunk.length;
          if (size > maxBytes) {
            request.destroy(new Error('Response too large'));
            return;
          }
          chunks.push(chunk);
        });
        response.on('error', reject);
        response.on('end', () => {
          try {
            const body = Buffer.concat(chunks);
            const text = /gzip/i.test(
              String(response.headers['content-encoding'] || ''),
            )
              ? zlib.gunzipSync(body, { maxOutputLength: maxBytes })
              : body;
            resolve(JSON.parse(text.toString('utf8')));
          } catch (error) {
            reject(error);
          }
        });
      },
    );
    request.on('timeout', () => request.destroy(new Error('Timed out')));
    request.on('error', reject);
  });
}

/** `request` is the plain HTTPS reader above; a test passes its own. */
export function createUkmtoIncidents({ request = plainJsonRequest } = {}) {
  return {
    id: 'ukmto-incidents',
    label: 'UKMTO security incidents',
    attribution:
      'Contains public sector information from UKMTO, licensed under the Open Government Licence v3.0',
    refreshMs: 15 * 60_000,
    staleMaxMs: 14 * DAY_MS,
    persist: true,
    async load({ now, signal }) {
      const rows = await request(UKMTO_INCIDENTS, { signal });
      // Anything but a list is an outage, not a quiet year.
      if (!Array.isArray(rows))
        throw new Error('UKMTO: no incident list in the answer');
      return securityIncidentFeatures(rows, {
        sinceMs: now() - INCIDENT_WINDOW_MS,
      });
    },
  };
}

export const ukmtoIncidents = createUkmtoIncidents();
