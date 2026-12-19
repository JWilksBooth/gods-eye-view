/**
 * The world's ocean observing network beyond US buoys: every platform that
 * reported to the Global Telecommunication System in the last hours (NOAA's
 * Observing System Monitoring Center), the IOC's worldwide tide gauges, and
 * the giant Antarctic icebergs the US National Ice Center tracks by name.
 */
import {
  cleanText,
  csvObjects,
  finite,
  finiteWithin,
  marineFeature,
  parseTime,
} from '../common.js';

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
const KNOTS_PER_MS = 1.943844;

// ── Observing platforms (OSMC) ────────────────────────────────────────────

const OSMC = 'https://osmc.noaa.gov/erddap/tabledap/OSMC_flattened.json';
const OSMC_COLUMNS = Object.freeze([
  'platform_code',
  'platform_type',
  'country',
  'time',
  'latitude',
  'longitude',
  'sst',
  'atmp',
  'slp',
  'windspd',
  'winddir',
  'wvht',
  'waterlevel',
]);
/** One row per platform: its newest report in this window. */
const OSMC_WINDOW_MS = 6 * HOUR_MS;

/**
 * What each reading can be, at sea or on a coast. The network passes reports
 * on as they were decoded: a buoy frozen in sends the temperature of the ice
 * for the sea's, and some stations read a hundred degrees too cold below zero.
 */
const OSMC_LIMITS = Object.freeze({
  sst: [-2.5, 40],
  atmp: [-70, 60],
  slp: [870, 1085],
  windspd: [0, 100],
  wvht: [0, 30],
});

/** An OSMC platform type as one of the layer's kinds. */
export function observingKind(type) {
  const value = String(type || '').toUpperCase();
  if (value.includes('DRIFTING')) return 'drifter';
  if (value.includes('ICE BUOY')) return 'ice';
  if (value.includes('TSUNAMI')) return 'tsunami';
  if (value.includes('FLOAT') || value.includes('GLIDER')) return 'float';
  if (value.includes('UNCREWED') || value.includes('UNMANNED')) return 'usv';
  if (value.includes('SHIP')) return 'ship';
  if (value.includes('BUOY')) return 'moored';
  if (
    value.includes('TIDE') ||
    value.includes('SHORE') ||
    value.includes('C-MAN')
  )
    return 'shore';
  return 'other';
}

const sentenceCase = (value) => {
  const text = cleanText(value, 80);
  if (!text || /^unknown$/i.test(text)) return null;
  return text.charAt(0).toUpperCase() + text.slice(1).toLowerCase();
};

const titleCase = (value) => {
  const text = cleanText(value, 80);
  if (!text || /^unknown$/i.test(text)) return null;
  return text
    .toLowerCase()
    .replace(
      /(^|[\s(-])([a-z])/g,
      (_, lead, letter) => lead + letter.toUpperCase(),
    );
};

/** The ERDDAP request for the newest report of every platform in the window. */
export function osmcUrl(nowMs) {
  const iso = (ms) => new Date(ms).toISOString().slice(0, 19) + 'Z';
  // ERDDAP reads the query as written: constraints are joined with `&` and
  // their operators and quotes percent-encoded.
  return (
    `${OSMC}?${OSMC_COLUMNS.join(',')}` +
    `&time%3E=${iso(nowMs - OSMC_WINDOW_MS)}` +
    // Some platforms stamp their reports in the future.
    `&time%3C=${iso(nowMs)}` +
    `&orderByMax(%22platform_code,time%22)`
  );
}

/** ERDDAP's `{table: {columnNames, rows}}` as observing-platform features. */
export function observingPlatformFeatures(payload) {
  const names = payload?.table?.columnNames;
  const rows = payload?.table?.rows;
  if (!Array.isArray(names) || !Array.isArray(rows)) return [];
  const at = Object.fromEntries(names.map((name, index) => [name, index]));
  const features = [];
  for (const row of rows) {
    if (!Array.isArray(row)) continue;
    const code = cleanText(row[at.platform_code], 40);
    if (!code) continue;
    const type = row[at.platform_type];
    const reading = (column) =>
      finiteWithin(row[at[column]], ...OSMC_LIMITS[column]);
    const wind = reading('windspd');
    const feature = marineFeature({
      id: `osmc:${code}`,
      kind: observingKind(type),
      name: code,
      lat: finite(row[at.latitude]),
      lon: finite(row[at.longitude]),
      time: parseTime(row[at.time]),
      props: {
        platform: code,
        type: sentenceCase(type),
        country: titleCase(row[at.country]),
        seaTemp: reading('sst'),
        airTemp: reading('atmp'),
        pressure: reading('slp'),
        windKn:
          wind === null ? null : Math.round(wind * KNOTS_PER_MS * 10) / 10,
        windDir: finite(row[at.winddir]),
        waveHeight: reading('wvht'),
        waterLevel: finite(row[at.waterlevel]),
      },
    });
    if (feature) features.push(feature);
  }
  return features;
}

export const osmcPlatforms = {
  id: 'osmc-platforms',
  label: 'NOAA OSMC observing platforms',
  attribution: 'NOAA Observing System Monitoring Center (CC0)',
  refreshMs: 20 * 60_000,
  staleMaxMs: 12 * HOUR_MS,
  async load({ fetchUpstream, now, signal }) {
    const payload = await fetchUpstream(osmcUrl(now()), {
      signal,
      timeoutMs: 60_000,
    });
    const features = observingPlatformFeatures(payload);
    if (!features.length) throw new Error('OSMC returned no platforms');
    return features;
  },
};

// ── Tide gauges worldwide (IOC) ───────────────────────────────────────────

const IOC_STATIONS =
  'https://www.ioc-sealevelmonitoring.org/service.php?query=stationlist&showall=all';
const IOC_STATION_PAGE =
  'https://www.ioc-sealevelmonitoring.org/station.php?code=';

const IOC_SENSORS = Object.freeze({
  rad: 'Radar',
  ra2: 'Radar',
  prs: 'Pressure',
  pr1: 'Pressure',
  pr2: 'Pressure',
  pwl: 'Primary water level',
  bwl: 'Backup water level',
  bub: 'Bubbler',
  flt: 'Float',
  enc: 'Encoder',
  aqu: 'Acoustic',
  wls: 'Water level sensor',
  prt: 'Deep-ocean pressure',
  atm: 'Atmospheric pressure',
  bat: 'Battery voltage',
});

/**
 * Sensors the list carries that give no sea level. A DART tsunami buoy's
 * (`prt`) stands on the ocean floor and reports all the water above it: some
 * thousands of metres, which is no reading of the tide.
 */
const IOC_OTHER_SENSORS = new Set(['prt', 'atm', 'bat']);

/**
 * A value this low is a mark, not a level: the list writes -999 for a sensor
 * without a reading. Real levels go some ten metres below a gauge's own zero.
 */
const IOC_NO_READING = -99;

/** A row's last value as a level in metres, or null when it is not one. */
const iocLevel = (sensor, lastvalue) => {
  if (IOC_OTHER_SENSORS.has(sensor)) return null;
  const level = finite(lastvalue);
  return level === null || level <= IOC_NO_READING ? null : level;
};

/** A gauge that has reported within this long counts as live. */
const IOC_LIVE_MS = 3 * HOUR_MS;
/** A gauge silent for longer than this is left off the map. */
const IOC_KEEP_MS = 30 * DAY_MS;

/** IOC stamps are UTC without a zone: `2026-11-12 14:00:00.000`. */
const iocTime = (value) => {
  const text = String(value || '').trim();
  if (!text) return null;
  return parseTime(`${text.replace(' ', 'T').replace(/\.\d+$/, '')}Z`);
};

/**
 * The IOC station list (one row per sensor) as one feature per station, taken
 * from its most recently reporting sensor.
 */
export function seaLevelStationFeatures(rows, { nowMs = Date.now() } = {}) {
  const newest = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const code = cleanText(row?.Code, 20)?.toLowerCase();
    if (!code) continue;
    const time = iocTime(row.lasttime);
    if (!Number.isFinite(time) || time > nowMs + HOUR_MS) continue;
    const held = newest.get(code);
    if (!held || time > held.time) newest.set(code, { row, time });
  }
  const features = [];
  for (const [code, { row, time }] of newest) {
    if (nowMs - time > IOC_KEEP_MS) continue;
    const sensor = String(row.sensor || '').toLowerCase();
    const feature = marineFeature({
      id: `ioc:${code}`,
      kind: nowMs - time <= IOC_LIVE_MS ? 'gauge' : 'gauge-quiet',
      name: cleanText(row.Location, 80) || code.toUpperCase(),
      lat: finite(row.Lat ?? row.lat),
      lon: finite(row.Lon ?? row.lon),
      time,
      url: `${IOC_STATION_PAGE}${encodeURIComponent(code)}`,
      props: {
        station: code,
        country: cleanText(row.countryname, 60),
        // Each gauge measures against its own datum, so the level is only
        // comparable with the same gauge's earlier readings.
        gaugeLevel: iocLevel(sensor, row.lastvalue),
        sensor: IOC_SENSORS[sensor] || cleanText(sensor, 12),
        intervalMin: finite(row.rate),
        source: 'IOC',
      },
    });
    if (feature) features.push(feature);
  }
  return features;
}

export const iocSeaLevel = {
  id: 'ioc-sea-level',
  label: 'IOC sea level stations',
  attribution:
    'IOC Sea Level Station Monitoring Facility, VLIZ (non-commercial use)',
  refreshMs: 15 * 60_000,
  staleMaxMs: 2 * DAY_MS,
  async load({ fetchUpstream, now, signal }) {
    const rows = await fetchUpstream(IOC_STATIONS, {
      signal,
      timeoutMs: 60_000,
    });
    const features = seaLevelStationFeatures(rows, { nowMs: now() });
    if (!features.length) throw new Error('IOC returned no stations');
    return features;
  },
};

// ── Named Antarctic icebergs (US National Ice Center) ─────────────────────

const USNIC_ICEBERGS = 'https://usicecenter.gov/File/DownloadCurrent?pId=134';
const USNIC_PAGE = 'https://usicecenter.gov/Products/AntarcIcebergs';

/** `12/18/2026` as UTC epoch ms. */
const usDate = (value) => {
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(
    String(value || '').trim(),
  );
  if (!match) return null;
  const ms = Date.UTC(Number(match[3]), Number(match[1]) - 1, Number(match[2]));
  return Number.isFinite(ms) ? ms : null;
};

/** An iceberg this large (square kilometres) is drawn as a giant. */
const GIANT_ICEBERG_KM2 = 1000;

/** The National Ice Center's iceberg table as features, largest first. */
export function icebergFeatures(csvText) {
  const features = [];
  for (const row of csvObjects(String(csvText ?? '').replace(/^\uFEFF/, ''))) {
    const name = cleanText(row.Iceberg, 20);
    if (!name) continue;
    const area = finite(row['Area (sqKM)']);
    const feature = marineFeature({
      id: `iceberg:${name}`,
      kind: area !== null && area >= GIANT_ICEBERG_KM2 ? 'giant' : 'iceberg',
      name: `Iceberg ${name}`,
      lat: finite(row.Latitude),
      lon: finite(row.Longitude),
      time: usDate(row['Last Update']),
      url: USNIC_PAGE,
      props: {
        lengthNm: finite(row['Length (NM)']),
        widthNm: finite(row['Width (NM)']),
        areaKm2: area,
      },
    });
    if (feature) features.push(feature);
  }
  return features.sort(
    (a, b) => (b.props.areaKm2 ?? 0) - (a.props.areaKm2 ?? 0),
  );
}

export const usnicIcebergs = {
  id: 'usnic-icebergs',
  label: 'US National Ice Center icebergs',
  attribution: 'U.S. National Ice Center',
  refreshMs: 12 * HOUR_MS,
  staleMaxMs: 30 * DAY_MS,
  persist: true,
  async load({ fetchUpstream, signal }) {
    const csv = await fetchUpstream(USNIC_ICEBERGS, {
      json: false,
      redirect: 'follow',
      signal,
    });
    const features = icebergFeatures(csv);
    if (!features.length) throw new Error('No icebergs in the USNIC table');
    return features;
  },
};
