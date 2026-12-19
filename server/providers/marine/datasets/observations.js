/**
 * In-water observations: NOAA NDBC buoys and coastal stations, and NOAA
 * CO-OPS tide and water level stations. All keyless public feeds.
 */
import { queryError } from '../store.js';
import { cleanText, finite, marineFeature, sourceId } from '../common.js';

const NDBC_LATEST = 'https://www.ndbc.noaa.gov/data/latest_obs/latest_obs.txt';
const NDBC_STATIONS = 'https://www.ndbc.noaa.gov/activestations.xml';
const COOPS_META =
  'https://api.tidesandcurrents.noaa.gov/mdapi/prod/webapi/stations.json';
const COOPS_DATA = 'https://api.tidesandcurrents.noaa.gov/api/prod/datagetter';

const XML_ENTITIES = Object.freeze({
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
});

export function decodeXml(text) {
  return String(text ?? '').replace(
    /&(#x[0-9a-f]+|#\d+|[a-z]+);/gi,
    (match, code) => {
      if (code[0] === '#') {
        const point =
          code[1].toLowerCase() === 'x'
            ? Number.parseInt(code.slice(2), 16)
            : Number.parseInt(code.slice(1), 10);
        return Number.isFinite(point) && point > 0 && point < 0x110000
          ? String.fromCodePoint(point)
          : '';
      }
      return XML_ENTITIES[code.toLowerCase()] ?? match;
    },
  );
}

/** Attributes of every `<tag .../>` element, as plain objects. */
export function xmlElements(xml, tag) {
  const elements = [];
  const pattern = new RegExp(`<${tag}\\b([^>]*?)/?>`, 'gi');
  for (const match of String(xml ?? '').matchAll(pattern)) {
    const attributes = {};
    for (const pair of match[1].matchAll(/([\w:-]+)\s*=\s*"([^"]*)"/g))
      attributes[pair[1]] = decodeXml(pair[2]);
    elements.push(attributes);
  }
  return elements;
}

const NDBC_COLUMNS = Object.freeze({
  WDIR: 'windDir',
  WSPD: 'windSpeed',
  GST: 'windGust',
  WVHT: 'waveHeight',
  DPD: 'wavePeriod',
  APD: 'avgWavePeriod',
  MWD: 'waveDir',
  PRES: 'pressure',
  PTDY: 'pressureTrend',
  ATMP: 'airTemp',
  WTMP: 'waterTemp',
  DEWP: 'dewPoint',
  VIS: 'visibility',
  TIDE: 'tide',
});

/** Columns whose zero is a blank: no wave takes no time to pass. */
const NDBC_NEVER_ZERO = new Set(['DPD', 'APD']);

/**
 * NDBC's latest-observation table: whitespace columns, `MM` for missing.
 * @returns {Map<string, object>} station id -> `{lat, lon, time, ...readings}`
 */
export function parseNdbcLatest(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  const header = lines
    .find((line) => line.startsWith('#STN'))
    ?.replace(/^#/, '')
    .trim()
    .split(/\s+/);
  const byStation = new Map();
  if (!header) return byStation;
  for (const line of lines) {
    if (!line || line.startsWith('#')) continue;
    const cells = line.trim().split(/\s+/);
    if (cells.length < header.length) continue;
    const row = Object.fromEntries(
      header.map((name, index) => [name, cells[index]]),
    );
    const lat = finite(row.LAT);
    const lon = finite(row.LON);
    if (lat === null || lon === null) continue;
    const time = Date.UTC(
      Number(row.YYYY),
      Number(row.MM) - 1,
      Number(row.DD),
      Number(row.hh),
      Number(row.mm),
    );
    const readings = {};
    for (const [column, key] of Object.entries(NDBC_COLUMNS)) {
      const value = row[column] === 'MM' ? null : finite(row[column]);
      if (value === null || (value === 0 && NDBC_NEVER_ZERO.has(column)))
        continue;
      readings[key] = value;
    }
    byStation.set(row.STN, {
      lat,
      lon,
      time: Number.isFinite(time) ? time : null,
      readings,
    });
  }
  return byStation;
}

function ndbcKind(station, hasReadings) {
  if (station?.dart === 'y' || station?.type === 'dart') return 'dart';
  if (station?.type === 'buoy') return 'buoy';
  if (station?.type === 'fixed') return 'fixed';
  if (station?.type === 'oilrig') return 'oilrig';
  if (station?.type === 'usv') return 'usv';
  return hasReadings ? 'buoy' : 'other';
}

export function createNdbcBuoys() {
  /** The station list read last: it stands in for one that does not come. */
  let stations = null;
  return {
    id: 'ndbc-buoys',
    label: 'NOAA NDBC',
    attribution: 'NOAA National Data Buoy Center',
    refreshMs: 10 * 60_000,
    staleMaxMs: 6 * 60 * 60_000,
    async load({ fetchUpstream, signal }) {
      const [latest, stationsXml] = await Promise.all([
        fetchUpstream(NDBC_LATEST, { json: false, signal }),
        // The list only adds names and types: a miss costs labels, and must
        // not hold the readings back.
        fetchUpstream(NDBC_STATIONS, { json: false, signal }).catch(() => null),
      ]);
      const observed = parseNdbcLatest(latest);
      if (!observed.size) throw new Error('NDBC answered without its readings');
      const listed = xmlElements(stationsXml ?? '', 'station');
      if (listed.length)
        stations = new Map(
          listed.map((station) => [
            String(station.id || '').toUpperCase(),
            station,
          ]),
        );
      const ids = new Set([...observed.keys(), ...(stations?.keys() ?? [])]);
      const features = [];
      for (const id of ids) {
        const station = stations?.get(id.toUpperCase());
        const obs = observed.get(id);
        const readings = obs?.readings ?? {};
        features.push(
          marineFeature({
            id: sourceId('ndbc', id),
            kind: ndbcKind(station, Boolean(obs)),
            name: station?.name ? `${id} · ${station.name}` : id,
            lat: obs?.lat ?? station?.lat,
            lon: obs?.lon ?? station?.lon,
            time: obs?.time ?? null,
            url: `https://www.ndbc.noaa.gov/station_page.php?station=${encodeURIComponent(id)}`,
            props: {
              station: id,
              owner: station?.owner,
              program: station?.pgm,
              ...readings,
            },
          }),
        );
      }
      return {
        features: features.filter(Boolean),
        partial: stations === null,
      };
    },
  };
}

export const ndbcBuoys = createNdbcBuoys();

function coopsStation(station, kind) {
  return marineFeature({
    id: sourceId('coops', station.id),
    kind,
    name: [station.name, station.state].filter(Boolean).join(', '),
    lat: station.lat,
    lon: station.lng,
    url: `https://tidesandcurrents.noaa.gov/stationhome.html?id=${encodeURIComponent(station.id)}`,
    props: {
      station: String(station.id),
      state: station.state,
      timezone: station.timezone,
      reference: station.reference_id,
      tideType:
        station.type === 'S'
          ? 'Subordinate'
          : station.type === 'R'
            ? 'Harmonic'
            : null,
    },
  });
}

export const coopsStations = {
  id: 'coops-stations',
  label: 'NOAA CO-OPS',
  attribution:
    'NOAA Center for Operational Oceanographic Products and Services',
  refreshMs: 24 * 60 * 60_000,
  persist: true,
  async load({ fetchUpstream, signal }) {
    const [levels, predictions] = await Promise.all([
      fetchUpstream(`${COOPS_META}?type=waterlevels`, { signal }),
      fetchUpstream(`${COOPS_META}?type=tidepredictions`, { signal }).catch(
        () => null,
      ),
    ]);
    if (!Array.isArray(levels?.stations))
      throw new Error('CO-OPS answered without a station list');
    const predicted = Array.isArray(predictions?.stations)
      ? predictions.stations
      : null;
    const features = [];
    const seen = new Set();
    for (const station of levels.stations) {
      const feature = coopsStation(
        station,
        station.greatlakes ? 'lake' : 'waterlevel',
      );
      if (!feature) continue;
      seen.add(feature.id);
      features.push(feature);
    }
    for (const station of predicted ?? []) {
      const feature = coopsStation(station, 'prediction');
      if (!feature || seen.has(feature.id)) continue;
      seen.add(feature.id);
      features.push(feature);
    }
    return { features, partial: predicted === null };
  },
};

const compactDate = (ms) =>
  new Date(ms).toISOString().slice(0, 10).replaceAll('-', '');

function coopsUrl(station, product, extra = {}) {
  const params = new URLSearchParams({
    station,
    product,
    units: 'metric',
    time_zone: 'gmt',
    format: 'json',
    application: 'poseidon',
    ...extra,
  });
  return `${COOPS_DATA}?${params}`;
}

const latestReading = (payload) => {
  const row = Array.isArray(payload?.data) ? payload.data.at(-1) : null;
  if (!row) return null;
  const time = Date.parse(`${String(row.t).replace(' ', 'T')}Z`);
  return { row, time: Number.isFinite(time) ? time : null };
};

/**
 * One station's live readings and its next tides: asked for when a station is
 * selected, never for the whole network.
 */
export const coopsStation_ = {
  id: 'coops-station',
  label: 'NOAA CO-OPS',
  attribution:
    'NOAA Center for Operational Oceanographic Products and Services',
  refreshMs: 6 * 60_000,
  staleMaxMs: 3 * 60 * 60_000,
  maxEntries: 200,
  query(params) {
    const id = String(params.get('id') || '')
      .trim()
      .toUpperCase();
    if (!/^[0-9A-Z]{5,9}$/.test(id)) throw queryError('invalid_station');
    return { key: id, id };
  },
  async load({ args, fetchUpstream, now, signal }) {
    const station = args.id;
    // A station without a sensor answers `{error}` with a 200, and that product
    // is skipped. One that could not be read is missing.
    const failures = [];
    const ask = (product, extra) =>
      fetchUpstream(coopsUrl(station, product, extra), { signal }).catch(
        (error) => {
          failures.push(error);
          return null;
        },
      );
    const [level, tides, water, air, wind, pressure] = await Promise.all([
      ask('water_level', { date: 'latest', datum: 'MLLW' }),
      ask('predictions', {
        begin_date: compactDate(now()),
        range: '48',
        interval: 'hilo',
        datum: 'MLLW',
      }),
      ask('water_temperature', { date: 'latest' }),
      ask('air_temperature', { date: 'latest' }),
      ask('wind', { date: 'latest' }),
      ask('air_pressure', { date: 'latest' }),
    ]);
    const props = { station };
    // Keep a product's latest values; a sensor that is down sends them blank.
    const read = (payload, columns) => {
      const latest = latestReading(payload);
      let kept = 0;
      for (const [key, column] of Object.entries(columns)) {
        const value = finite(latest?.row[column]);
        if (value === null) continue;
        props[key] = value;
        kept += 1;
      }
      return kept ? latest.time : null;
    };
    const time = read(level, { waterLevel: 'v' });
    const upcoming = (tides?.predictions || [])
      .map((row) => ({
        time: Date.parse(`${String(row.t).replace(' ', 'T')}Z`),
        height: finite(row.v),
        high: row.type === 'H',
      }))
      .filter((row) => Number.isFinite(row.time) && row.time >= now())
      .slice(0, 4);
    upcoming.forEach((tide, index) => {
      props[`tide${index + 1}`] =
        `${tide.high ? 'High' : 'Low'} ${tide.height?.toFixed(2) ?? '--'} m · ${new Date(
          tide.time,
        )
          .toISOString()
          .slice(5, 16)
          .replace('T', ' ')}Z`;
    });
    read(water, { waterTemp: 'v' });
    read(air, { airTemp: 'v' });
    read(wind, { windSpeed: 's', windDir: 'd', windGust: 'g' });
    read(pressure, { pressure: 'v' });
    const meta = level?.metadata || water?.metadata || null;
    const lat = finite(meta?.lat);
    const lon = finite(meta?.lon);
    if (Object.keys(props).length === 1)
      throw failures[0] ?? new Error('Station has no live readings');
    return {
      features: [
        {
          id: `coops:${station}`,
          kind: 'waterlevel',
          name: cleanText(meta?.name) || station,
          // A detail answer is merged into a station already on the map, so a
          // missing position here is not an error.
          lat: lat ?? 0,
          lon: lon ?? 0,
          ...(time ? { time } : {}),
          props,
        },
      ],
      partial: failures.length > 0,
    };
  },
};
