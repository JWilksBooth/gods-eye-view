/**
 * Tropical cyclones worldwide from GDACS, the Global Disaster Alert and
 * Coordination System (a United Nations and European Commission service).
 *
 * One request returns every current storm in every basin, drawn from the
 * warning centres' own advisories (JTWC, the regional RSMCs, NOAA): its
 * centre, the track so far and ahead, the forecast cone and the areas inside
 * each wind speed. The app's NHC layer covers two basins in more detail; this
 * one is the rest of the world's oceans.
 */

import { cleanText, finite, marineFeature } from '../common.js';

const MAP_URL =
  'https://www.gdacs.org/gdacsapi/api/events/geteventlist/MAP?eventtype=TC';
const REPORT_URL = 'https://www.gdacs.org/report.aspx';
const ATTRIBUTION =
  'GDACS, the Global Disaster Alert and Coordination System (United Nations and European Commission)';
/** The wind-speed areas GDACS draws, by their km/h label. */
const WIND_AREAS = new Set([60, 90, 120]);
const KMH_PER_KNOT = 1.852;
/**
 * How long each try gets. Now and then this service leaves a request hanging
 * while the next one is answered in a few seconds, so one that runs out of
 * time is asked again at once.
 */
const TRY_MS = Object.freeze([12_000, 18_000]);

/** GDACS alert colour as a storm kind: red, orange or green (the default). */
export function cycloneAlertKind(level) {
  const text = String(level ?? '')
    .trim()
    .toLowerCase();
  if (text === 'red') return 'red';
  if (text === 'orange') return 'orange';
  return 'green';
}

/** GDACS stamps are UTC with no zone suffix. */
function utcTime(value) {
  if (typeof value !== 'string' || !value) return null;
  const ms = Date.parse(
    /[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value}Z`,
  );
  return Number.isFinite(ms) ? ms : null;
}

/** `Tropical Storm (maximum wind speed of 157 km/h)` → `Tropical Storm`. */
function stormStatus(text) {
  return cleanText(String(text ?? '').replace(/\s*\(.*$/, ''), 80);
}

/** Only a report on gdacs.org is linked; anything else is rebuilt from ids. */
function reportUrl(properties) {
  const eventId = finite(properties?.eventid);
  if (eventId === null) return null;
  const episode = finite(properties?.episodeid);
  const params = new URLSearchParams({
    eventid: String(eventId),
    ...(episode !== null ? { episodeid: String(episode) } : {}),
    eventtype: 'TC',
  });
  return `${REPORT_URL}?${params}`;
}

/**
 * Normalize the GDACS map response: per storm, a centre point plus its track,
 * cone and wind areas where the response has them. An answer without a list,
 * such as an error object, is a fault and not a quiet ocean, so that the
 * storms already shown are kept.
 */
export function cycloneFeatures(collection) {
  if (!Array.isArray(collection?.features))
    throw new Error('GDACS: no storm list in the answer');
  const storms = new Map();
  for (const feature of collection.features) {
    const properties = feature?.properties;
    if (properties?.eventtype !== 'TC') continue;
    const eventId = finite(properties.eventid);
    if (eventId === null) continue;
    let storm = storms.get(eventId);
    if (!storm) {
      storm = { centre: null, segments: [], cone: null, winds: new Map() };
      storms.set(eventId, storm);
    }
    const part = String(properties.Class ?? '');
    const geometry = feature.geometry;
    if (part === 'Point_Centroid' && geometry?.type === 'Point')
      storm.centre = feature;
    else if (part.startsWith('Line_') && geometry?.type === 'LineString')
      storm.segments.push(geometry.coordinates);
    else if (part === 'Poly_Cones') storm.cone = geometry;
    else if (part.startsWith('Poly_')) {
      const speed = Number.parseInt(properties.polygonlabel, 10);
      if (WIND_AREAS.has(speed)) storm.winds.set(speed, geometry);
    }
  }

  const features = [];
  for (const [eventId, storm] of storms) {
    const properties = storm.centre?.properties;
    const [lon, lat] = storm.centre?.geometry?.coordinates || [];
    // A storm without a centre has nothing to hang its shapes on.
    if (!properties || finite(lat) === null || finite(lon) === null) continue;
    const name =
      cleanText(properties.eventname, 60) ||
      cleanText(properties.name, 60) ||
      null;
    const url = reportUrl(properties);
    const kmh = finite(properties.severitydata?.severity);
    const time = utcTime(properties.todate) ?? utcTime(properties.datemodified);
    const base = `gdacs-tc:${eventId}`;
    features.push(
      marineFeature({
        id: base,
        kind: cycloneAlertKind(properties.alertlevel),
        name,
        lat,
        lon,
        time,
        url,
        props: {
          status: stormStatus(properties.severitydata?.severitytext),
          maxWindKmh: kmh !== null ? Math.round(kmh) : null,
          maxWindKn: kmh !== null ? Math.round(kmh / KMH_PER_KNOT) : null,
          alert: cleanText(properties.alertlevel, 20),
          area: cleanText(properties.country, 120),
          since: utcTime(properties.fromdate),
          agency: cleanText(properties.source, 40),
        },
      }),
    );
    if (storm.segments.length)
      features.push(
        marineFeature({
          id: `${base}:track`,
          kind: 'track',
          name,
          geometry: { type: 'MultiLineString', coordinates: storm.segments },
          time,
          url,
        }),
      );
    if (storm.cone)
      features.push(
        marineFeature({
          id: `${base}:cone`,
          kind: 'cone',
          name,
          geometry: storm.cone,
          geometryOptions: { maxVertices: 400 },
          time,
          url,
        }),
      );
    for (const [speed, geometry] of storm.winds)
      features.push(
        marineFeature({
          id: `${base}:wind-${speed}`,
          kind: `wind-${speed}`,
          name,
          geometry,
          geometryOptions: { maxVertices: 400 },
          time,
          url,
          props: { windKmh: speed },
        }),
      );
  }
  return features.filter(Boolean);
}

/** Every current tropical cyclone, in every basin. */
export const gdacsCyclones = {
  id: 'gdacs-cyclones',
  label: 'Tropical cyclones worldwide',
  attribution: ATTRIBUTION,
  refreshMs: 30 * 60_000,
  staleMaxMs: 12 * 60 * 60_000,
  async load({ fetchUpstream, signal }) {
    // No storm anywhere is an ordinary answer (HTTP 204 with an empty body),
    // so the body is read as text before it is parsed.
    const ask = (timeoutMs) =>
      fetchUpstream(MAP_URL, {
        signal,
        json: false,
        maxBytes: 8_000_000,
        timeoutMs,
      });
    const text = await ask(TRY_MS[0]).catch((error) => {
      if (error?.name !== 'TimeoutError' || signal?.aborted) throw error;
      return ask(TRY_MS[1]);
    });
    const body = String(text ?? '').trim();
    return { features: body ? cycloneFeatures(JSON.parse(body)) : [] };
  },
};
