/**
 * Hazards to people and ships at sea: tsunami bulletins from the US tsunami
 * warning centres, NGA's in-force navigational warnings, and NOAA's record of
 * oil and chemical spill responses.
 */
import {
  cleanText,
  csvObjects,
  expectText,
  finite,
  joinSources,
  marineFeature,
  meanPosition,
  sourceId,
  unwrappedLons,
} from '../common.js';
import { decodeXml } from './observations.js';

const DAY_MS = 24 * 60 * 60_000;

// ── Tsunami bulletins ─────────────────────────────────────────────────────

const TSUNAMI_FEEDS = Object.freeze([
  {
    url: 'https://www.tsunami.gov/events/xml/PAAQAtom.xml',
    center: 'National Tsunami Warning Center',
  },
  {
    url: 'https://www.tsunami.gov/events/xml/PHEBAtom.xml',
    center: 'Pacific Tsunami Warning Center',
  },
]);

const tag = (xml, name) => {
  const match = new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, 'i').exec(
    xml,
  );
  return match ? decodeXml(match[1].replace(/<[^>]+>/g, ' ')).trim() : null;
};

const tsunamiKind = (category) => {
  const value = String(category || '').toLowerCase();
  if (value.includes('warning')) return 'warning';
  if (value.includes('advisory')) return 'advisory';
  if (value.includes('watch')) return 'watch';
  return 'information';
};

/** Entries of one tsunami centre's Atom feed. */
export function parseTsunamiFeed(xml, center) {
  const features = [];
  for (const [, entry] of String(xml ?? '').matchAll(
    /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi,
  )) {
    const lat = finite(tag(entry, 'geo:lat'));
    const lon = finite(tag(entry, 'geo:long'));
    const summary = tag(entry, 'summary') || '';
    const field = (label) => {
      const match = new RegExp(`${label}:\\s*([^\\n]*?)\\s{2,}`, 'i').exec(
        `${summary}  `,
      );
      return match ? cleanText(match[1], 120) : null;
    };
    const category =
      /Category:\s*(\w+)/i.exec(summary)?.[1] ||
      /\b(Warning|Advisory|Watch|Information)\b/i.exec(summary)?.[1];
    const magnitude = /Magnitude:\s*([\d.]+)\s*(\(\w+\))?/i.exec(summary);
    const note = /Note:\s*([\s\S]*?)(?:Definition:|$)/i.exec(summary);
    const link =
      /<link[^>]*rel="alternate"[^>]*href="([^"]+)"/i.exec(entry)?.[1] ||
      /href="(https:\/\/www\.tsunami\.gov\/events\/[^"]+\.txt)"/i.exec(
        entry,
      )?.[1];
    const updated = Date.parse(tag(entry, 'updated') || '');
    features.push(
      marineFeature({
        id: `tsunami:${tag(entry, 'id') || `${center}:${updated}`}`,
        kind: tsunamiKind(category),
        name: tag(entry, 'title'),
        lat,
        lon,
        time: Number.isFinite(updated) ? updated : null,
        url: link ? decodeXml(link).trim() : 'https://www.tsunami.gov/',
        props: {
          category: cleanText(category, 40),
          magnitude: magnitude ? finite(magnitude[1]) : null,
          region: field('Affected Region'),
          note: note
            ? cleanText(note[1].replace(/\s*\*\s*/g, ' · '), 320)
            : null,
          center,
        },
      }),
    );
  }
  return features.filter(Boolean);
}

export const tsunamiBulletins = {
  id: 'tsunami-bulletins',
  label: 'US tsunami warning centers',
  attribution: 'NOAA / NWS tsunami warning centers',
  refreshMs: 5 * 60_000,
  staleMaxMs: 6 * 60 * 60_000,
  async load({ fetchUpstream, signal }) {
    const answers = await Promise.allSettled(
      TSUNAMI_FEEDS.map(async ({ url, center }) =>
        parseTsunamiFeed(
          expectText(
            await fetchUpstream(url, { json: false, signal }),
            /<feed\b/i,
            center,
          ),
          center,
        ),
      ),
    );
    return joinSources(
      answers,
      ({ props }, index) => props.center === TSUNAMI_FEEDS[index].center,
    );
  },
};

// ── Navigational warnings ─────────────────────────────────────────────────

// NGA publishes its in-force broadcast warnings as these text files beside
// its maintenance notice, so they answer while its API does not.
const NAV_WARNING_FILES = Object.freeze([
  ['NAVAREA IV', 'https://msi.nga.mil/apology_objects/DailyMemIV.txt'],
  ['NAVAREA XII', 'https://msi.nga.mil/apology_objects/DailyMemXII.txt'],
  ['HYDROLANT', 'https://msi.nga.mil/apology_objects/DailyMemLAN.txt'],
  ['HYDROPAC', 'https://msi.nga.mil/apology_objects/DailyMemPAC.txt'],
  ['HYDROARC', 'https://msi.nga.mil/apology_objects/DailyMemARC.txt'],
]);

const COORDINATE =
  /(\d{1,2})-(\d{2}(?:\.\d+)?)(?:-(\d{2}(?:\.\d+)?))?\s*([NS])\s*[,/]?\s*(\d{1,3})-(\d{2}(?:\.\d+)?)(?:-(\d{2}(?:\.\d+)?))?\s*([EW])/g;
const MONTHS = Object.freeze({
  JAN: 0,
  FEB: 1,
  MAR: 2,
  APR: 3,
  MAY: 4,
  JUN: 5,
  JUL: 6,
  AUG: 7,
  SEP: 8,
  OCT: 9,
  NOV: 10,
  DEC: 11,
});

/**
 * A paragraph label: "1. ", "A. ", past Z "AA. " and past AZ "AAA. ", which
 * the drilling unit lists reach. "ST. ", "PT. " and "MT. " open a place name,
 * not a paragraph.
 */
const PARAGRAPH_LABEL =
  '(?!(?:ST|PT|MT)\\.)(\\d{1,2}|[A-Z]{1,2}|A{2,3}[A-Z])\\.[ \\t]';
const LABELLED = new RegExp(`^[ \\t]*${PARAGRAPH_LABEL}`);
const LABELLED_LINE = new RegExp(`^[ \\t]*${PARAGRAPH_LABEL}`, 'gm');
/** No place is outlined from more positions than this. */
const MAX_PLACE_POSITIONS = 60;

/** A warning's text cut before each line that opens with a paragraph label. */
function warningParagraphs(text) {
  const cuts = [...text.matchAll(LABELLED_LINE)].map((match) => match.index);
  if (cuts[0] !== 0) cuts.unshift(0);
  return cuts.map((start, index) => text.slice(start, cuts[index + 1]));
}

/**
 * The places a warning names, in its order. Each is one paragraph's positions:
 * an area, a track or a mark.
 *
 * - `points`: the positions as [lon, lat];
 * - `track`: the wording makes them a trackline and not an area's corners.
 *   Said once above lettered paragraphs ("TRACKLINES JOINING:") it covers all;
 * - `label`: the paragraph's own letter or number, or null;
 * - `own`: the paragraph by itself;
 * - `text`: the paragraph, after the line that introduces it.
 */
export function warningPlaces(text) {
  const places = [];
  let heading = '';
  let track = false;
  for (const paragraph of warningParagraphs(String(text ?? ''))) {
    const points = [];
    let lead = paragraph;
    for (const match of paragraph.matchAll(COORDINATE)) {
      if (lead === paragraph) lead = paragraph.slice(0, match.index);
      let lat = Number(match[1]) + Number(match[2]) / 60;
      if (match[3]) lat += Number(match[3]) / 3600;
      let lon = Number(match[5]) + Number(match[6]) / 60;
      if (match[7]) lon += Number(match[7]) / 3600;
      if (match[4] === 'S') lat = -lat;
      if (match[8] === 'W') lon = -lon;
      if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180)
        points.push([Number(lon.toFixed(5)), Number(lat.toFixed(5))]);
    }
    const wording = lead.match(/\bTRACKLINES?\b|\bAREAS?\b|\bBOUND\b/g)?.at(-1);
    if (wording) track = wording.startsWith('TRACK');
    if (!points.length) {
      heading = paragraph;
      continue;
    }
    places.push({
      points,
      track,
      label: LABELLED.exec(paragraph)?.[1] ?? null,
      own: paragraph,
      text: `${heading} ${paragraph}`,
    });
  }
  return places;
}

/** Every `DD-MM.mN DDD-MM.mE` position in a warning's text, as [lon, lat]. */
export const warningCoordinates = (text) =>
  warningPlaces(text).flatMap((place) => place.points);

/**
 * The shape a warning's areas and tracks draw, as GeoJSON, or null for none.
 * Three or more positions bound an area unless the wording makes them a track;
 * two are a line. A warning with both is drawn as lines, its areas closed,
 * because one feature has one kind of shape.
 */
function placesGeometry(places) {
  const shapes = places
    .filter(({ points }) => {
      // Positions this far apart bound nothing that can be drawn sensibly.
      const lons = unwrappedLons(points);
      return Math.max(...lons) - Math.min(...lons) < 170;
    })
    .map(({ points, track }) => ({
      points: points.slice(0, MAX_PLACE_POSITIONS),
      area: points.length > 2 && !track,
    }));
  if (!shapes.length) return null;
  if (shapes.every((shape) => shape.area))
    return {
      type: 'MultiPolygon',
      coordinates: shapes.map(({ points }) => [points]),
    };
  return {
    type: 'MultiLineString',
    coordinates: shapes.map(({ points, area }) =>
      area ? [...points, points[0]] : points,
    ),
  };
}

/** A date-time group such as `181545Z DEC 26` as epoch ms, or null. */
export function parseDtg(text) {
  const match = /(?<!\d)(\d{2})(\d{2})(\d{2})Z ([A-Z]{3}) (\d{2})/.exec(
    String(text ?? ''),
  );
  if (!match || !(match[4] in MONTHS)) return null;
  const ms = Date.UTC(
    2000 + Number(match[5]),
    MONTHS[match[4]],
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
  );
  return Number.isFinite(ms) ? ms : null;
}

export function warningKind(text) {
  if (
    /ROCKET|MISSILE|GUNNERY|FIRING|HAZARDOUS OPERATIONS|SPACE DEBRIS/.test(text)
  )
    return 'operations';
  if (/PIRA|ATTACK|ARMED|SUSPICIOUS|HIJACK|BOARDED/.test(text))
    return 'security';
  if (
    /DERELICT|ADRIFT|AFLOAT|CAPSIZED|SUNK|\bSANK\b|WRECK|OVERDUE|MISSING/.test(
      text,
    )
  )
    return 'drifting';
  if (/ICEBERG|\bICE\b/.test(text)) return 'ice';
  if (
    /CABLE|PIPELINE|SURVEY|SEISMIC|DRILLING|UNDERWATER OPERATIONS|DREDG|MOORING/.test(
      text,
    )
  )
    return 'works';
  if (
    /UNLIT|OFF STATION|INOPERATIVE|UNRELIABLE|LIGHT|BUOY|RACON|DGPS|GPS/.test(
      text,
    )
  )
    return 'navaid';
  return 'other';
}

/**
 * Where each warning of a memorandum begins: its date-time group, or the
 * `RMKS/` line of an older one still in message form, with the warning's own
 * number on the next line. A mistyped date-time group (one digit too many)
 * still opens its warning; only the date is lost.
 */
const WARNING_HEADER =
  /^(?:(\d{5,8}Z [A-Z]{3} \d{2})|(?:MSGID\/[^\n]*\n)?RMKS\/)[ \t]*\n((?:NAVAREA [IVX]+|HYDROLANT|HYDROPAC|HYDROARC) \d+\/\d+)(?:\(([^)]*)\))?\.?[ \t]*\n/gm;
/** Even a quiet memorandum opens with the message that lists its numbers. */
const WARNING_NUMBER =
  /^(?:NAVAREA [IVX]+|HYDROLANT|HYDROPAC|HYDROARC) \d+\/\d+/m;
/** A line that only names a sea or a country: "SOUTH CHINA SEA." */
const REGION_LINE = /^[A-Z][A-Z .,'-]+\.$/;

/** Split one in-force memorandum into its warnings. */
export function parseNavWarnings(raw, series) {
  const text = String(raw ?? '').replace(/\r/g, '');
  const starts = [...text.matchAll(WARNING_HEADER)];
  const features = [];
  starts.forEach((match, index) => {
    const body = text
      .slice(
        match.index + match[0].length,
        index + 1 < starts.length ? starts[index + 1].index : text.length,
      )
      .trim();
    // The first message of each file only lists the numbers in force.
    if (/WARNINGS IN FORCE AS OF|IN-FORCE WARNINGS/.test(body.slice(0, 200)))
      return;
    const lines = body
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    // The warning opens with its sea and countries; the same kind of line
    // further down ("WIDE BERTH REQUESTED.") is part of the message.
    let opening = 0;
    while (
      REGION_LINE.test(lines[opening] ?? '') &&
      warningKind(lines[opening]) === 'other'
    )
      opening += 1;
    const message = lines.slice(opening).join('\n');
    const places = warningPlaces(message);
    if (!places.length) return;
    const cancel = /CANCEL THIS MSG (\d{6}Z [A-Z]{3} \d{2})/.exec(body);
    const issued = parseDtg(match[1]);
    const add = ({
      place = 1,
      label = null,
      own = null,
      points,
      geometry,
      text: wording,
    }) =>
      features.push(
        marineFeature({
          id: sourceId('navwarn', match[2], ...(place > 1 ? [place] : [])),
          kind: warningKind(body),
          name: label ? `${match[2]} ${label}` : match[2],
          ...meanPosition(points),
          geometry,
          time: issued,
          url: 'https://msi.nga.mil/NavWarnings',
          props: {
            series,
            // The same on each of a warning's places, which the id is not.
            number: match[2],
            region: cleanText(
              lines.slice(0, opening).join(' ').replace(/\.$/, ''),
              120,
            ),
            issued,
            cancels: cancel ? parseDtg(cancel[1]) : null,
            charts: cleanText(match[3], 60),
            text: cleanText(wording, 380),
            mark: cleanText(own, 160),
          },
        }),
      );
    // Areas and tracks are drawn together as the warning. A mark on its own
    // paragraph (one shoal of a list, one rig) is a place to itself, with the
    // wording that is about it.
    const shaped = places.filter((place) => place.points.length > 1);
    const marks = places.filter((place) => place.points.length === 1);
    if (shaped.length)
      add({
        points: shaped[0].points,
        geometry: placesGeometry(shaped),
        text: message,
      });
    if (!shaped.length && marks.length === 1)
      add({ points: marks[0].points, text: message });
    else
      marks.forEach((mark, position) =>
        add({ ...mark, place: position + (shaped.length ? 2 : 1) }),
      );
  });
  return features.filter(Boolean);
}

export const navWarnings = {
  id: 'nga-nav-warnings',
  label: 'NGA navigational warnings',
  attribution: 'NGA Maritime Safety Information (in-force broadcast warnings)',
  refreshMs: 60 * 60_000,
  staleMaxMs: 3 * DAY_MS,
  persist: true,
  async load({ fetchUpstream, signal }) {
    const answers = await Promise.allSettled(
      NAV_WARNING_FILES.map(async ([series, url]) =>
        parseNavWarnings(
          expectText(
            await fetchUpstream(url, { json: false, signal }),
            WARNING_NUMBER,
            series,
          ),
          series,
        ),
      ),
    );
    const joined = joinSources(
      answers,
      ({ props }, index) => props.series === NAV_WARNING_FILES[index][0],
    );
    const seen = new Set();
    return {
      ...joined,
      features: joined.features.filter((feature) => {
        if (seen.has(feature.id)) return false;
        seen.add(feature.id);
        return true;
      }),
    };
  },
};

// ── Spill responses ───────────────────────────────────────────────────────

const INCIDENT_NEWS = 'https://incidentnews.noaa.gov/raw/incidents.csv';

const spillKind = (threat) => {
  const value = String(threat || '').toLowerCase();
  if (value.includes('oil')) return 'oil';
  if (value.includes('chemical')) return 'chemical';
  return 'other';
};

/** NOAA's spill response log, newest first, limited to the last few years. */
export function spillIncidentFeatures(csvText, { sinceMs }) {
  const features = [];
  for (const row of csvObjects(csvText)) {
    const opened = Date.parse(`${row.open_date}T00:00:00Z`);
    if (!Number.isFinite(opened) || opened < sinceMs) continue;
    const gallons = finite(row.max_ptl_release_gallons);
    features.push(
      marineFeature({
        id: sourceId('incidentnews', row.id),
        kind: spillKind(row.threat),
        name: row.name,
        lat: row.lat,
        lon: row.lon,
        time: opened,
        url: /^\d+$/.test(String(row.id))
          ? `https://incidentnews.noaa.gov/incident/${row.id}`
          : null,
        props: {
          threat: cleanText(row.threat, 60),
          commodity: cleanText(row.commodity, 120),
          location: cleanText(row.location, 120),
          opened,
          maxReleaseGallons: gallons && gallons > 0 ? gallons : null,
          summary: cleanText(row.description, 360),
        },
      }),
    );
  }
  return features.filter(Boolean);
}

export const spillIncidents = {
  id: 'noaa-spill-incidents',
  label: 'NOAA IncidentNews',
  attribution: 'NOAA Office of Response and Restoration',
  refreshMs: 6 * 60 * 60_000,
  staleMaxMs: 30 * DAY_MS,
  persist: true,
  async load({ fetchUpstream, now, signal }) {
    const csv = await fetchUpstream(INCIDENT_NEWS, {
      json: false,
      signal,
      timeoutMs: 60_000,
    });
    return spillIncidentFeatures(
      expectText(csv, /^[^\n]*\bopen_date\b/, 'IncidentNews'),
      { sinceMs: now() - 3 * 365 * DAY_MS },
    );
  },
};
