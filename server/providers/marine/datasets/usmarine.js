/**
 * What US agencies publish for the mariner, live: the National Weather
 * Service's marine watches, warnings and advisories; NOAA Fisheries' right
 * whale speed zones and listening buoys; and the Coast Guard's Local Notices
 * to Mariners with the aids to navigation it reports as faulty.
 */
import { queryError } from '../store.js';
import {
  cleanText,
  fetchArcgisFeatures,
  finite,
  joinSources,
  marineFeature,
  parseTime,
  sourceId,
  validLatLon,
  wrapLon,
} from '../common.js';
import { decodeXml } from './observations.js';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

// ── Marine weather hazards (National Weather Service) ─────────────────────

const WWA =
  'https://mapservices.weather.noaa.gov/eventdriven/rest/services/WWA/watch_warn_adv/MapServer';
const NWS_ALERT = 'https://api.weather.gov/alerts/';
const NWS_ATTRIBUTION = 'NOAA National Weather Service';

/** VTEC phenomenon codes that concern a vessel, grouped as the layer draws them. */
const HAZARD_KINDS = Object.freeze({
  HF: 'hurricane-wind',
  SR: 'storm',
  GL: 'gale',
  SC: 'small-craft',
  SW: 'small-craft',
  RB: 'small-craft',
  SI: 'small-craft',
  BW: 'small-craft',
  SE: 'seas',
  SU: 'seas',
  RP: 'seas',
  BH: 'seas',
  TR: 'tropical',
  HU: 'tropical',
  TY: 'tropical',
  SS: 'tropical',
  TS: 'tsunami',
  CF: 'coastal-flood',
  LS: 'coastal-flood',
  LO: 'coastal-flood',
  UP: 'visibility',
  MF: 'visibility',
  MS: 'visibility',
  MH: 'visibility',
  MA: 'special',
});
const MARINE_PHENOMENA = Object.keys(HAZARD_KINDS);
const HAZARD_LEVELS = Object.freeze({
  W: 'Warning',
  A: 'Watch',
  Y: 'Advisory',
  S: 'Statement',
});
const HAZARD_FIELDS =
  'prod_type,phenom,sig,wfo,onset,ends,expiration,issuance,url,cap_id';
const ALERT_ID = /^urn:oid:[0-9a-z.-]{8,110}$/i;

/** A VTEC phenomenon code as one of the layer's kinds. */
export function marineHazardKind(phenomenon) {
  return (
    HAZARD_KINDS[
      String(phenomenon ?? '')
        .trim()
        .toUpperCase()
    ] ?? 'other'
  );
}

/**
 * The service draws one alert as a feature per forecast zone. They are
 * gathered here into one feature per alert and hazard, with every zone's
 * outline.
 */
export function marineHazardFeatures(collections) {
  const alerts = new Map();
  for (const feature of collections.flat()) {
    const p = feature?.properties;
    const alertId = String(p?.cap_id ?? '').trim();
    const phenomenon = String(p?.phenom ?? '')
      .trim()
      .toUpperCase();
    if (!ALERT_ID.test(alertId) || !Object.hasOwn(HAZARD_KINDS, phenomenon))
      continue;
    const type = feature.geometry?.type;
    const polygons =
      type === 'Polygon'
        ? [feature.geometry.coordinates]
        : type === 'MultiPolygon'
          ? feature.geometry.coordinates
          : [];
    if (!polygons.length) continue;
    const key = `${alertId}|${phenomenon}|${p.sig}`;
    let alert = alerts.get(key);
    if (!alert) {
      alert = { properties: p, alertId, phenomenon, polygons: [], zones: 0 };
      alerts.set(key, alert);
    }
    alert.polygons.push(...polygons);
    alert.zones += 1;
  }
  const features = [];
  for (const alert of alerts.values()) {
    const p = alert.properties;
    const level = HAZARD_LEVELS[String(p.sig ?? '').trim()] ?? null;
    const link = String(p.url ?? '');
    features.push(
      marineFeature({
        id: `nws:${alert.alertId}:${alert.phenomenon}${String(p.sig ?? '').trim()}`,
        kind: marineHazardKind(alert.phenomenon),
        name: cleanText(p.prod_type, 80),
        geometry: { type: 'MultiPolygon', coordinates: alert.polygons },
        geometryOptions: { maxVertices: 3000 },
        time: parseTime(p.issuance),
        url: link.startsWith(NWS_ALERT) ? link : null,
        props: {
          level,
          onset: parseTime(p.onset),
          // `expiration` is when the bulletin lapses, often hours before the
          // hazard does: `ends` is the hazard's own end.
          ends:
            parseTime(String(p.ends ?? '').trim()) ?? parseTime(p.expiration),
          office: cleanText(p.wfo, 8),
          alertId: alert.alertId,
          zones: alert.zones,
        },
      }),
    );
  }
  return features.filter(Boolean);
}

export const nwsMarineHazards = {
  id: 'nws-marine-hazards',
  label: 'NWS marine hazards',
  attribution: NWS_ATTRIBUTION,
  refreshMs: 5 * MINUTE_MS,
  staleMaxMs: 2 * HOUR_MS,
  async load({ fetchUpstream, signal }) {
    const where = `phenom IN (${MARINE_PHENOMENA.map((code) => `'${code}'`).join(',')})`;
    const ask = (layer, options) =>
      fetchArcgisFeatures(`${WWA}/${layer}`, {
        where,
        outFields: HAZARD_FIELDS,
        geometryPrecision: 3,
        extra: { orderByFields: 'objectid', ...options },
        maxFeatures: 8000,
        fetchUpstream,
        signal,
      });
    // Layer 1 is drawn on forecast zones, whose coastlines are far finer
    // than a map of warnings needs; layer 0 holds the short-fuse warnings
    // (special marine warnings), drawn as their own small polygons.
    const answers = await Promise.allSettled([
      ask(0, {}),
      ask(1, { maxAllowableOffset: '0.02' }),
    ]);
    const { features, ...rest } = joinSources(
      answers,
      ({ kind }, layer) => (kind === 'special') === (layer === 0),
    );
    return { features: marineHazardFeatures([features]), ...rest };
  },
};

/**
 * What a bulletin says is coming, in its own words: its `* WHAT...`
 * paragraph; failing that the first two periods of a marine forecast
 * (`.TONIGHT...NW wind 40 kt. Seas 18 ft.`); failing that its opening words.
 */
export function alertSummary(description) {
  const text = String(description ?? '');
  const what = text.match(/\*\s*WHAT\.\.\.([\s\S]*?)(?=\n\s*\n|\n\s*\*|$)/i);
  if (what) return cleanText(what[1], 220);
  const periods = [];
  let open = null;
  for (const line of text.split(/\r?\n/)) {
    const start = line.match(/^\.([A-Z][A-Z ]{1,24}?)\.\.\.(.*)$/);
    if (start) {
      if (periods.length === 2) break;
      open = { when: start[1], words: start[2] };
      periods.push(open);
    } else if (open && line.trim()) open.words += ` ${line.trim()}`;
    else open = null;
  }
  if (periods.length)
    return cleanText(
      periods
        .map(
          ({ when, words }) =>
            `${when.charAt(0)}${when.slice(1).toLowerCase()}: ${words.trim()}`,
        )
        .join(' '),
      220,
    );
  return cleanText(text, 220);
}

/** One alert's wording: asked for when a hazard is selected. */
export const nwsAlert = {
  id: 'nws-alert',
  label: 'NWS alert text',
  attribution: NWS_ATTRIBUTION,
  refreshMs: 5 * MINUTE_MS,
  staleMaxMs: HOUR_MS,
  maxEntries: 120,
  query(params) {
    const id = String(params.get('id') || '').trim();
    if (!ALERT_ID.test(id)) throw queryError('invalid_alert');
    // Where the selected hazard sits: the alert itself often has no shape.
    const lat = finite(params.get('lat'));
    const lon = finite(params.get('lon'));
    if (!validLatLon(lat, wrapLon(lon ?? Number.NaN)))
      throw queryError('invalid_position');
    return { key: id, id, lat, lon };
  },
  async load({ args, fetchUpstream, signal }) {
    const alert = await fetchUpstream(
      `${NWS_ALERT}${encodeURIComponent(args.id)}`,
      { signal, headers: { Accept: 'application/geo+json' } },
    );
    const p = alert?.properties;
    if (!p) return { features: [] };
    return {
      features: [
        marineFeature({
          id: `nws-alert:${args.id}`,
          kind: 'other',
          name: cleanText(p.event, 80),
          lat: args.lat,
          lon: args.lon,
          time: parseTime(p.sent),
          props: {
            summary: alertSummary(p.description),
            areas: cleanText(
              String(p.areaDesc ?? '').replace(/;\s*/g, '; '),
              200,
            ),
            severity: cleanText(p.severity, 20),
            sender: cleanText(p.senderName, 60),
          },
        }),
      ].filter(Boolean),
    };
  },
};

// ── Right whale speed zones (NOAA Fisheries) ──────────────────────────────

const FISHERIES =
  'https://services2.arcgis.com/C8EMgrsFcRFL6LrL/arcgis/rest/services';
const FISHERIES_ATTRIBUTION = 'NOAA Fisheries (not for navigational purposes)';
const WHALE_PAGE =
  'https://www.fisheries.noaa.gov/national/endangered-species-conservation/reducing-vessel-strikes-north-atlantic-right-whales';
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

/** `19-DEC-2026 00:00:01` as UTC epoch ms (the feed gives no time zone). */
export function whaleZoneExpiry(text) {
  const match = String(text ?? '').match(
    /^(\d{1,2})-([A-Z]{3})-(\d{4})(?:\s+(\d{2}):(\d{2}):(\d{2}))?/i,
  );
  if (!match) return null;
  const month = MONTHS[match[2].toUpperCase()];
  if (month === undefined) return null;
  return Date.UTC(
    Number(match[3]),
    month,
    Number(match[1]),
    Number(match[4] ?? 0),
    Number(match[5] ?? 0),
    Number(match[6] ?? 0),
  );
}

/** `20261218221030` (UTC) as epoch ms. */
export function listeningTime(text) {
  const match = String(text ?? '').match(
    /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/,
  );
  if (!match) return null;
  const [, y, mo, d, h, mi, s] = match.map(Number);
  return Date.UTC(y, mo - 1, d, h, mi, s);
}

/** Voluntary 10-knot zones declared where right whales were seen or heard. */
export const whaleSlowZones = {
  id: 'noaa-whale-slow-zones',
  label: 'Right whale Slow Zones',
  attribution: FISHERIES_ATTRIBUTION,
  refreshMs: 30 * MINUTE_MS,
  staleMaxMs: DAY_MS,
  async load({ fetchUpstream, signal }) {
    // No zone in force is an ordinary answer out of season.
    const rows = await fetchArcgisFeatures(
      `${FISHERIES}/NEFSC_Dynamic_Management_Areas/FeatureServer/0`,
      {
        outFields: 'ID,NAME,EXPDATE,TRIGGERTYPE,CANCELLED',
        maxFeatures: 400,
        fetchUpstream,
        signal,
      },
    );
    const features = rows.map((row) => {
      const p = row.properties || {};
      const heard = String(p.TRIGGERTYPE ?? '').toLowerCase() === 'a';
      return marineFeature({
        id: sourceId('whale-zone', p.ID),
        kind: heard ? 'slow-zone' : 'sighting-zone',
        name: cleanText(p.NAME, 80),
        geometry: row.geometry,
        url: WHALE_PAGE,
        props: {
          expires: whaleZoneExpiry(p.EXPDATE),
          speed: 10,
        },
      });
    });
    return { features: features.filter(Boolean) };
  },
};

/** Seasonal areas where 10 knots is the law for most vessels of 65 ft or more. */
export const whaleSeasonalAreas = {
  id: 'noaa-whale-seasonal-areas',
  label: 'Right whale Seasonal Management Areas in effect',
  attribution: FISHERIES_ATTRIBUTION,
  refreshMs: 12 * HOUR_MS,
  staleMaxMs: 3 * DAY_MS,
  persist: true,
  async load({ fetchUpstream, signal }) {
    const rows = await fetchArcgisFeatures(
      `${FISHERIES}/NEFSC_Seasonal_Management_Areas/FeatureServer/0`,
      {
        outFields: 'zone_name,zone_abbr,zone_comme',
        geometryPrecision: 3,
        maxFeatures: 100,
        fetchUpstream,
        signal,
        timeoutMs: 60_000,
      },
    );
    const features = rows.map((row, index) => {
      const p = row.properties || {};
      return marineFeature({
        id: `whale-sma:${cleanText(p.zone_abbr, 20) || index}`,
        kind: 'seasonal',
        name: cleanText(p.zone_name, 80),
        geometry: row.geometry,
        geometryOptions: { maxVertices: 1500, tolerance: 0.002 },
        url: WHALE_PAGE,
        props: {
          note: cleanText(p.zone_comme, 200),
          speed: 10,
        },
      });
    });
    return { features: features.filter(Boolean) };
  },
};

/** Buoys and gliders listening for right whale calls, with their last result. */
export const whaleListening = {
  id: 'noaa-whale-listening',
  label: 'Right whale listening stations',
  attribution: 'NOAA Fisheries · Woods Hole Oceanographic Institution',
  refreshMs: 15 * MINUTE_MS,
  staleMaxMs: 6 * HOUR_MS,
  async load({ fetchUpstream, signal }) {
    const rows = await fetchArcgisFeatures(
      `${FISHERIES}/NEFSC_RightWhaleListeningPoints/FeatureServer/0`,
      {
        outFields: 'OBJECTID,STATUS,LAT,LON,DATETIMESTRING',
        maxFeatures: 200,
        fetchUpstream,
        signal,
      },
    );
    const features = rows.map((row) => {
      const p = row.properties || {};
      const status = String(p.STATUS ?? '').toLowerCase();
      const [lon, lat] = row.geometry?.coordinates || [p.LON, p.LAT];
      return marineFeature({
        id: sourceId('whale-listening', p.OBJECTID),
        kind: status.startsWith('possibly')
          ? 'possible'
          : status === 'detected'
            ? 'detected'
            : 'quiet',
        lat,
        lon,
        time: listeningTime(p.DATETIMESTRING),
        url: WHALE_PAGE,
        props: { result: cleanText(p.STATUS, 40) },
      });
    });
    return { features: features.filter(Boolean) };
  },
};

// ── Local Notices to Mariners (US Coast Guard) ────────────────────────────

const NAVCEN = 'https://navcen.uscg.gov/sites/default/files/msi/';
const NAVCEN_PAGE = 'https://www.navcen.uscg.gov/msi';
const USCG_ATTRIBUTION = 'US Coast Guard Navigation Center';
/** Notice file families, by the kind the layer draws them as. */
const NOTICE_FAMILIES = Object.freeze([
  [/^hazNav(Line|Poly)?_$/, 'hazard'],
  [/^marCon(Line|Poly)?_$/, 'construction'],
  [/^safeZone(Line|Poly)?_$/, 'safety-zone'],
  [/^spaceOps(Line|Poly)?_$/, 'space'],
  [/^navalAct(Line|Poly)?_$/, 'naval'],
  [/^marEvent(Line|Poly)?_$/, 'event'],
  [/^bridge(Line|Poly)?_$/, 'bridge'],
  [/^(misc|msib|tessAdv)(Line|Poly)?_$/, 'other'],
  [/^autoVessel(Point|Line|Poly)_$/, 'other'],
  [/^discFedAid_$/, 'aid'],
]);
const NOTICE_MAX_FILES = 60;
const NOTICE_FILES_AT_ONCE = 4;

/**
 * What a Local Notice discrepancy code says about an aid, in words: the worst
 * of the faults it lists. A code names the part first (`DAYMK DMGD`), and a
 * lost daymark is not a lost aid.
 */
const AID_FAULTS = Object.freeze([
  [/STRUCT DEST/, 'Structure destroyed'],
  [/(?:^|\/)\s*MISSING/, 'Missing'],
  [/STRUCT MISSING/, 'Structure missing'],
  [/OFF STA/, 'Off station'],
  [/ADRIFT/, 'Adrift'],
  [/SINKING|SUNK/, 'Sinking'],
  [/\bEXT\b/, 'Light extinguished'],
  [/STRUCT DMGD/, 'Structure damaged'],
  [/BUOY DMGD/, 'Buoy damaged'],
  [/DAYMK MISSING/, 'Daymark missing'],
  [/DAYMK DEST/, 'Daymark destroyed'],
  [/DAYMK DMGD/, 'Daymark damaged'],
  [/DBD MISSING/, 'Dayboard missing'],
  [/DBD DEST/, 'Dayboard destroyed'],
  [/DBD DMGD/, 'Dayboard damaged'],
  [/TMK MISSING/, 'Topmark missing'],
  [/DEST/, 'Destroyed'],
  [/DMGD/, 'Damaged'],
  [/INOP/, 'Not working'],
  [/REDUCED INT/, 'Light dimmed'],
  [/LT IMCH/, 'Light showing the wrong characteristic'],
  [/DAYMK/, 'Daymark faulty'],
  [/MSLD SIG/, 'Misleading signal'],
  [/VEGETATION/, 'Hidden by vegetation'],
  [/TRLB|TRUB/, 'Temporarily replaced by a buoy'],
]);

/** `STRUCT DMGD/TRLB` → `Structure damaged (STRUCT DMGD/TRLB)`. */
export function aidFault(code) {
  const text = cleanText(code, 60);
  if (!text) return null;
  const found = AID_FAULTS.find(([pattern]) =>
    pattern.test(text.toUpperCase()),
  );
  return found ? `${found[1]} (${text})` : text;
}

/** The words that stand in a line of positions: "STA 4: 44-25.5N 081-30.1W". */
const POSITION_WORD =
  /^(?:[A-Z]|NE|NW|SE|SW|TO|FROM|THENCE|BEGINNING|STA|LAT|LON|LONG|LATITUDE|LONGITUDE)$/i;

/** Whether a line says only where: coordinates in any of the feed's styles. */
const isPositionLine = (line) =>
  (line.match(/[A-Za-z]+/g) || []).every((word) => POSITION_WORD.test(word));

/**
 * Whether a notice's first line is its category path, such as
 * `Halifax River/General/Bridges`, and not a sentence with a slash in it.
 */
const isCategoryPath = (line) =>
  line.length <= 200 &&
  /^[A-Z][^/]*(?:\/[A-Z][^/]*)+$/.test(line) &&
  !/[.!?]$/.test(line);

/**
 * A notice's own words, without the heading, dates and coordinate list the
 * Coast Guard prints above them.
 */
export function noticeText(description) {
  const lines = decodeXml(description)
    .split(/\r?\n|\s+---\s+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter(
      (line, index) =>
        !/^(From|On|To|Location|Bridge Name)\s*:/i.test(line) &&
        !isPositionLine(line) &&
        // First, or under a line such as "*****REVISED*****".
        !(
          isCategoryPath(line) &&
          (index === 0 || /(?:^|\/)General\//.test(line))
        ),
    );
  return cleanText(
    lines
      .join(' ')
      .replace(/\*{2,}/g, ' ')
      .replace(/\s+/g, ' ')
      .replace(/^[ -]+/, ''),
    240,
  );
}

/** The notice files to read, from the Coast Guard's own index of them. */
export function noticeFiles(index) {
  const files = [];
  for (const [prefix, entry] of Object.entries(index || {})) {
    const family = NOTICE_FAMILIES.find(([pattern]) => pattern.test(prefix));
    const count = Math.min(Math.trunc(finite(entry?.counter) ?? 0), 12);
    if (!family || count < 1) continue;
    for (let part = 1; part <= count; part += 1)
      files.push({ name: `${prefix}${part}.geojson`, kind: family[1] });
  }
  return files.slice(0, NOTICE_MAX_FILES);
}

/** One notice file's features as the layer's records. */
export function noticeFeatures(collection, kind) {
  const features = [];
  for (const row of collection?.features || []) {
    const p = row?.properties || {};
    const shape = row.geometry;
    const point = shape?.type === 'Point' ? shape.coordinates : null;
    const place = point
      ? { lon: point[0], lat: point[1] }
      : { geometry: shape, geometryOptions: { maxVertices: 600 } };
    if (kind === 'aid') {
      features.push(
        marineFeature({
          id: sourceId('uscg-aid', p.LNM_UID ?? p.ESRI_OID),
          kind,
          name: cleanText(p.NAME, 100),
          ...place,
          time: parseTime(p.CREATE_DATE),
          url: NAVCEN_PAGE,
          props: {
            fault: aidFault(p.DISCREP_STATUS),
            waterway: cleanText(p.WATERWAY_NAME, 80),
            lightList: finite(p.LLNR),
            broadcast: cleanText(p.BNM_NUM, 30),
            district: finite(p.ATU),
          },
        }),
      );
      continue;
    }
    features.push(
      marineFeature({
        id: sourceId('uscg-lnm', p.MSI_UID ?? p.ESRI_OID),
        kind,
        name: cleanText(p.TYPE, 80) || cleanText(p.SUB_CATEGORY, 80),
        ...place,
        time: parseTime(p.MODIFIED_DATE) ?? parseTime(p.CREATE_DATE),
        url: NAVCEN_PAGE,
        props: {
          category: cleanText(p.SUB_CATEGORY, 60),
          waterway: cleanText(p.WATERWAY_NAME, 80),
          begins: parseTime(p.BEGIN_DATE),
          until: parseTime(p.END_DATE),
          note: noticeText(p.DESCRIPTION),
          district: finite(p.ATU),
        },
      }),
    );
  }
  return features.filter(Boolean);
}

export const uscgLocalNotices = {
  id: 'uscg-local-notices',
  label: 'USCG Local Notices to Mariners',
  attribution: USCG_ATTRIBUTION,
  refreshMs: 30 * MINUTE_MS,
  staleMaxMs: 2 * DAY_MS,
  persist: true,
  async load({ fetchUpstream, signal }) {
    const index = await fetchUpstream(`${NAVCEN}fileIndexNew.json`, {
      signal,
    });
    const files = noticeFiles(index);
    if (!files.length) throw new Error('USCG notice index lists no files');
    const features = [];
    /** Kinds of notice of which a file could not be read. */
    const silent = new Set();
    let read = 0;
    for (let at = 0; at < files.length; at += NOTICE_FILES_AT_ONCE) {
      const batch = files.slice(at, at + NOTICE_FILES_AT_ONCE);
      const collections = await Promise.all(
        batch.map((file) =>
          fetchUpstream(`${NAVCEN}${file.name}`, { signal }).catch((error) => {
            // The index can name a file that is no longer served: nothing is
            // missing then. Any other failure leaves a gap.
            if (error?.status !== 404) silent.add(file.kind);
            return null;
          }),
        ),
      );
      collections.forEach((collection, slot) => {
        if (!collection) return;
        read += 1;
        features.push(...noticeFeatures(collection, batch[slot].kind));
      });
    }
    if (!read) throw new Error('No USCG notice file could be read');
    return {
      features,
      partial: silent.size > 0,
      ...(silent.size ? { keep: ({ kind }) => silent.has(kind) } : {}),
    };
  },
};
