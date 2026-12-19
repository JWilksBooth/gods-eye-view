/**
 * The sea as measured and modelled: buoy and coastal station readings, tide
 * stations, and wave, current, temperature and wind conditions anywhere.
 */

import { seaLayerById } from '../../layers/marine/catalog.js';
import { defineTool, ToolError } from '../catalog.js';
import {
  AREA_SCHEMA,
  POINT_SCHEMA,
  areaCenter,
  areaContains,
  distanceKm,
  resolveArea,
  resolvePoint,
} from '../area.js';
import {
  LIMIT_SCHEMA,
  breakdown,
  countNoun,
  isoTime,
  numericSummary,
} from '../results.js';
import {
  areaBoxes,
  capFound,
  detailParams,
  featureInArea,
  foundPhrase,
  nearestFirst,
  readSeaDataset,
  readSeaLayers,
  seaDataError,
  seaFields,
  seaRow,
  seaSources,
  seaView,
  sentenceCase,
  sourceCaveats,
} from './seaData.js';

const round = (value, digits) => Number(value.toFixed(digits));

// ── Buoys and coastal stations ────────────────────────────────────────────

const BUOY_LAYERS = Object.freeze(['sea-buoys']);

/** What a station measures. A station with none of these is not reporting. */
const READING_FIELDS = Object.freeze([
  ['waveHeight', 'wave_height_m'],
  ['wavePeriod', 'dominant_wave_period_s'],
  ['avgWavePeriod', 'average_wave_period_s'],
  ['waveDir', 'waves_from_deg'],
  ['windSpeed', 'wind_speed_mps'],
  ['windGust', 'wind_gust_mps'],
  ['windDir', 'wind_from_deg'],
  ['pressure', 'pressure_hpa'],
  ['pressureTrend', 'pressure_change_hpa'],
  ['airTemp', 'air_temp_c'],
  ['waterTemp', 'water_temp_c'],
  ['dewPoint', 'dew_point_c'],
  ['visibility', 'visibility_nmi'],
  ['tide', 'tide_ft'],
]);
const BUOY_FIELDS = Object.freeze([
  ['station', 'station'],
  ['@time', 'observed_at', 'time'],
  ...READING_FIELDS,
  ['owner', 'owner'],
  ['program', 'program'],
]);

/** The readings worth a sentence, in the order a mariner asks for them. */
function readingPhrase(row) {
  const parts = [];
  if (row.wave_height_m != null) parts.push(`waves ${row.wave_height_m} m`);
  if (row.wind_speed_mps != null) parts.push(`wind ${row.wind_speed_mps} m/s`);
  if (row.water_temp_c != null) parts.push(`water ${row.water_temp_c} °C`);
  if (row.pressure_hpa != null) parts.push(`${row.pressure_hpa} hPa`);
  return parts.join(', ');
}

export const getBuoyObservations = defineTool({
  name: 'get_buoy_observations',
  title: 'Buoy observations',
  description:
    'Live readings from NOAA NDBC buoys and coastal stations in an area, ' +
    'nearest first: waves, wind, pressure, air and water temperature, each ' +
    'with the time observed. Densest around North America; for the ' +
    'modelled sea anywhere use get_sea_conditions.',
  inputSchema: {
    type: 'object',
    properties: { area: AREA_SCHEMA, limit: LIMIT_SCHEMA },
    required: ['area'],
    additionalProperties: false,
  },
  requires: ['marine'],
  async run(args, { services, signal }) {
    const area = await resolveArea(args.area, { services, signal });
    const from = areaCenter(area);
    const { features, answers } = await readSeaLayers(services, BUOY_LAYERS, {
      area,
      signal,
    });
    const stations = features.filter((feature) => featureInArea(feature, area));
    const reporting = stations.filter(
      (feature) => Object.keys(seaFields(feature, READING_FIELDS)).length > 0,
    );
    const rows = nearestFirst(
      reporting.map((feature) => seaRow(feature, BUOY_FIELDS, from)),
    );
    const silent = stations.length - reporting.length;
    const sources = seaSources(answers, reporting);
    const [nearest] = rows;
    return {
      summary:
        sentenceCase(
          foundPhrase(rows.length, ['station', 'stations'], {
            answers,
            where: ` reporting in ${area.label}`,
          }),
        ) +
        (nearest
          ? `; nearest ${nearest.name}, ${nearest.distance_km} km from its ` +
            `center: ${readingPhrase(nearest) || 'no wave, wind or temperature reading'}.`
          : '.') +
        (silent
          ? ` ${countNoun(silent, 'more station')} there ${silent === 1 ? 'is' : 'are'} not reporting.`
          : '') +
        sourceCaveats(sources),
      data: {
        view: seaView(services, BUOY_LAYERS, { area }),
        ...capFound(rows, args.limit, answers),
        silent_stations: silent,
        sources,
      },
    };
  },
});

// ── Tides ─────────────────────────────────────────────────────────────────

const TIDE_LAYER = 'sea-tides';
/** A station is framed from this high: its harbor and the coast beside it. */
const STATION_ALTITUDE_M = 120_000;
/**
 * A station with tide predictions this close to the point is chosen over a
 * nearer gauge that has none.
 */
const PREDICTION_REACH_KM = 100;
/** Farther than this, a station says nothing about the tide at the point. */
const MAX_STATION_KM = 300;
const MAX_NEARBY = 5;

const STATION_FIELDS = Object.freeze([
  ['station', 'station'],
  ['state', 'state'],
  ['country', 'country'],
  ['tideType', 'station_type'],
  ['timezone', 'timezone'],
]);
/** A station's live readings: NOAA's against MLLW, an IOC gauge's against its own zero. */
const LEVEL_FIELDS = Object.freeze([
  ['waterLevel', 'water_level_m'],
  ['gaugeLevel', 'gauge_level_m'],
  ['sensor', 'sensor'],
  ['waterTemp', 'water_temp_c'],
  ['airTemp', 'air_temp_c'],
  ['windSpeed', 'wind_speed_mps'],
  ['windDir', 'wind_from_deg'],
  ['windGust', 'wind_gust_mps'],
  ['pressure', 'pressure_hpa'],
]);
/** The detail answer names its next tides `tide1`, `tide2` and so on. */
const TIDE_PROPS = Object.freeze(['tide1', 'tide2', 'tide3', 'tide4']);

const DAY_MS = 24 * 60 * 60_000;

/**
 * A next tide as the station's card words it, `High 1.83 m · 12-18 14:05Z`,
 * read back into numbers. The card has no year: predictions run two days on
 * from `readAtMs`, when the answer was read, so the year is that moment's
 * unless that would put the tide in the past, as for a January tide read on
 * New Year's Eve.
 */
export function parseTideLine(text, readAtMs) {
  const match =
    /^(High|Low) (-?\d+(?:\.\d+)?|--) m · (\d\d)-(\d\d) (\d\d):(\d\d)Z$/.exec(
      String(text ?? ''),
    );
  if (!match) return null;
  const [, type, height, month, day, hour, minute] = match;
  const at = (year) =>
    Date.UTC(
      year,
      Number(month) - 1,
      Number(day),
      Number(hour),
      Number(minute),
    );
  const year = new Date(readAtMs).getUTCFullYear();
  const time = at(year) < readAtMs - 2 * DAY_MS ? at(year + 1) : at(year);
  return {
    type: type.toLowerCase(),
    height_m: height === '--' ? null : Number(height),
    time: isoTime(time),
  };
}

/** An ISO time as a summary says it: `12-18 14:05Z`. */
const stamp = (iso) => `${iso.slice(5, 16).replace('T', ' ')}Z`;

function tideSummary(station, readings, tides, observedAt, predicted) {
  // A station the register does not name goes by its id.
  const name = station.name ?? station.station;
  const where =
    station.distance_km == null
      ? `${name}`
      : `${name}, ${station.distance_km} km away`;
  const level =
    readings.water_level_m != null
      ? `water level ${readings.water_level_m} m above MLLW` +
        (observedAt ? ` at ${stamp(observedAt)}` : '')
      : readings.gauge_level_m != null
        ? `the gauge reads ${readings.gauge_level_m} m against its own zero` +
          (observedAt ? ` at ${stamp(observedAt)}` : '')
        : 'no live water level';
  const next = tides
    .slice(0, 2)
    .map((tide) =>
      tide.height_m == null
        ? `${tide.type} at ${stamp(tide.time)}`
        : `${tide.type} ${tide.height_m} m at ${stamp(tide.time)}`,
    );
  return (
    `${where}: ${level}` +
    (next.length
      ? `; next ${next.join(', then ')}.`
      : predicted
        ? '; no tide predictions came back.'
        : '; this gauge has no tide predictions.')
  );
}

export const getTides = defineTool({
  name: 'get_tides',
  title: 'Tides',
  description:
    'A tide station by id, or the one nearest a place: at a NOAA CO-OPS ' +
    'station (US waters) the live water level above MLLW and the next high ' +
    'and low waters in UTC, with water temperature, wind and pressure ' +
    'where measured; at an IOC gauge elsewhere, its latest level against ' +
    'its own zero. Also lists the stations nearby.',
  inputSchema: {
    type: 'object',
    properties: {
      station: {
        type: 'string',
        pattern: '^[0-9A-Za-z]{3,9}$',
        description:
          'A station id: a NOAA CO-OPS number such as "9414290", or an IOC ' +
          'gauge code.',
      },
      location: POINT_SCHEMA,
    },
    additionalProperties: false,
  },
  requires: ['marine'],
  async run(args, { services, signal }) {
    if ((args.station == null) === (args.location == null))
      throw new ToolError(
        'invalid_arguments',
        'Give either station (an id) or location (a place, or lat and lon)',
      );
    const layer = seaLayerById(TIDE_LAYER);
    const point = args.location
      ? await resolvePoint(args.location, { services, signal })
      : null;
    const listed = await readSeaLayers(services, [TIDE_LAYER], { signal });
    const failed = listed.answers.filter((answer) => answer.error);
    const unheard = failed.length
      ? ` (no answer from ${failed.map((answer) => answer.label).join(', ')})`
      : '';
    const stations = listed.features.map((feature) => ({
      feature,
      query: detailParams(layer, feature),
      km: point ? distanceKm(point, feature) : null,
    }));
    let chosen;
    if (point) {
      stations.sort((a, b) => a.km - b.km);
      const [nearest] = stations;
      if (!nearest || nearest.km > MAX_STATION_KM)
        throw new ToolError(
          'unsupported',
          `No tide station within ${MAX_STATION_KM} km of ${point.label}` +
            (nearest
              ? `; the nearest is ${nearest.feature.name ?? 'station'} ` +
                `(${nearest.feature.props.station}), ${Math.round(nearest.km)} km away`
              : '') +
            unheard,
        );
      chosen =
        stations.find(
          (station) => station.query && station.km <= PREDICTION_REACH_KM,
        ) ?? nearest;
    } else {
      const id = args.station.toLowerCase();
      const named = stations.filter(
        (station) => String(station.feature.props.station).toLowerCase() === id,
      );
      chosen = named.find((station) => station.query) ?? named[0];
      if (!chosen)
        throw new ToolError(
          'invalid_arguments',
          `No tide station has the id "${args.station}"; give a location to find the nearest` +
            unheard,
        );
    }
    const from = point ?? chosen.feature;
    const detail = chosen.query
      ? await readSeaDataset(services, layer.detail.dataset, {
          params: chosen.query,
          signal,
        })
      : null;
    // Rate limiting is worth a retry; a station with nothing live is not.
    if (detail?.status === 429) throw seaDataError([detail]);
    const live = detail?.features[0] ?? null;
    const readings = {
      ...seaFields(chosen.feature, LEVEL_FIELDS),
      ...(live ? seaFields(live, LEVEL_FIELDS) : {}),
    };
    const observedAt = isoTime(live?.time ?? chosen.feature.time);
    const readAt = detail?.fetchedAt ?? services.clock?.now() ?? Date.now();
    const tides = live
      ? TIDE_PROPS.map((prop) =>
          parseTideLine(live.props[prop], readAt),
        ).filter(Boolean)
      : [];
    const station = seaRow(chosen.feature, STATION_FIELDS, point);
    const nearby = stations
      .filter((other) => other !== chosen)
      .map((other) => ({
        ...other,
        km: other.km ?? distanceKm(from, other.feature),
      }))
      .sort((a, b) => a.km - b.km)
      .slice(0, MAX_NEARBY)
      .map((other) => seaRow(other.feature, STATION_FIELDS, from));
    const sources = [
      ...seaSources(listed.answers, [chosen.feature]),
      ...(detail ? seaSources([detail]) : []),
    ];
    return {
      summary:
        tideSummary(station, readings, tides, observedAt, Boolean(detail)) +
        (detail?.error ? ` ${detail.label}: ${detail.error}.` : '') +
        sourceCaveats(seaSources(listed.answers)),
      data: {
        view: seaView(services, [TIDE_LAYER], {
          point: chosen.feature,
          altitudeM: STATION_ALTITUDE_M,
        }),
        station,
        observed_at: observedAt,
        ...readings,
        // NOAA measures the level and predicts the tides from one datum.
        ...(readings.water_level_m != null || tides.length
          ? { datum: 'MLLW' }
          : {}),
        next_tides: tides,
        nearby,
        sources,
      },
    };
  },
});

// ── Sea conditions ────────────────────────────────────────────────────────

const SEA_POINT = 'sea-point';
const SEA_GRID = 'sea-state';
const CONDITION_LAYERS = Object.freeze(['sea-state']);
/** A point's conditions are shown with the sea around it, from this high. */
const CONDITIONS_ALTITUDE_M = 800_000;
/** What is measured near the point: the model's answer beside a real reading. */
const NEARBY_LAYERS = Object.freeze([...BUOY_LAYERS, TIDE_LAYER]);
/** A buoy or a tide station farther off than this says little about the point. */
const NEARBY_KM = 250;

/** Everything the point answer knows; a row has the ones the models gave. */
const CONDITION_FIELDS = Object.freeze([
  ['@time', 'model_time', 'time'],
  ['waveHeight', 'wave_height_m'],
  ['waveDir', 'waves_from_deg'],
  ['wavePeriod', 'wave_period_s'],
  ['swellHeight', 'swell_height_m'],
  ['swellDir', 'swell_from_deg'],
  ['swellPeriod', 'swell_period_s'],
  ['windWaveHeight', 'wind_wave_height_m'],
  ['waveHeightMax24h', 'wave_height_max_24h_m'],
  ['swellHeightMax24h', 'swell_height_max_24h_m'],
  ['currentKn', 'current_kn'],
  ['currentDir', 'current_toward_deg'],
  ['seaTemp', 'sea_surface_temp_c'],
  ['seaLevel', 'sea_level_m'],
  ['windKn', 'wind_kn'],
  ['windDir', 'wind_from_deg'],
  ['gustKn', 'gust_kn'],
  ['airTemp', 'air_temp_c'],
  ['pressure', 'pressure_hpa'],
  ['visibilityM', 'visibility_m'],
  ['depth', 'water_depth_m'],
  ['elevation', 'land_elevation_m'],
]);
/** What a grid summary gives the range of across an area. */
const GRID_STATS = Object.freeze([
  'wave_height_m',
  'swell_height_m',
  'sea_surface_temp_c',
  'current_kn',
]);

/** The grid dataset takes one box that may run east past 180 degrees. */
function gridBox(area) {
  const boxes = areaBoxes(area);
  if (boxes.length === 1) return boxes[0];
  const [[west, south, , north], [, , east]] = boxes;
  return [west, south, east + 360, north];
}

function conditionsSentence(point, conditions, atSea) {
  if (!atSea)
    return (
      `${point.label} is on land or outside the wave models` +
      (conditions.land_elevation_m != null
        ? ` (${conditions.land_elevation_m} m above sea level)`
        : '') +
      (conditions.wind_kn != null ? `; wind ${conditions.wind_kn} kn.` : '.')
    );
  const parts = [];
  if (conditions.wave_height_m != null)
    parts.push(
      `waves ${conditions.wave_height_m} m` +
        (conditions.wave_period_s != null
          ? ` every ${conditions.wave_period_s} s`
          : ''),
    );
  if (conditions.swell_height_m != null)
    parts.push(`swell ${conditions.swell_height_m} m`);
  if (conditions.wind_kn != null) parts.push(`wind ${conditions.wind_kn} kn`);
  if (conditions.current_kn != null)
    parts.push(`current ${conditions.current_kn} kn`);
  if (conditions.sea_surface_temp_c != null)
    parts.push(`sea ${conditions.sea_surface_temp_c} °C`);
  if (conditions.water_depth_m != null)
    parts.push(`${conditions.water_depth_m} m deep`);
  return `${point.label}: ${parts.join(', ')}.`;
}

/**
 * The nearest reporting buoy and the nearest tide station to a point, each
 * as `{ feature, row }` or null. The station's row carries the `station`
 * that get_tides takes.
 */
function nearestStations(features, around, point) {
  const within = features.filter((feature) => featureInArea(feature, around));
  const nearest = (layer, fields, reporting = () => true) =>
    within
      .filter((feature) => feature.layer === layer && reporting(feature))
      .map((feature) => ({ feature, row: seaRow(feature, fields, point) }))
      .sort((a, b) => a.row.distance_km - b.row.distance_km)[0] ?? null;
  return {
    buoy: nearest(
      BUOY_LAYERS[0],
      BUOY_FIELDS,
      (feature) => Object.keys(seaFields(feature, READING_FIELDS)).length > 0,
    ),
    tideStation: nearest(TIDE_LAYER, [...STATION_FIELDS, ...LEVEL_FIELDS]),
  };
}

/** A sentence on what is measured nearby; empty when nothing is. */
function nearbySentence(buoy, tideStation) {
  const parts = [];
  if (buoy)
    parts.push(
      `Nearest buoy ${buoy.name ?? buoy.station}, ${buoy.distance_km} km away: ` +
        `${readingPhrase(buoy) || 'no wave, wind or temperature reading'}.`,
    );
  if (tideStation)
    parts.push(
      `Nearest tide station ${tideStation.name ?? tideStation.station}` +
        (tideStation.station ? ` (${tideStation.station})` : '') +
        `, ${tideStation.distance_km} km away.`,
    );
  return parts.length ? ` ${parts.join(' ')}` : '';
}

/** The range of the sea across an area, from the cells sampled inside it. */
function gridSummary(cells) {
  const rows = cells.map((cell) => ({
    lat: cell.lat,
    lon: cell.lon,
    sea_state: cell.kind,
    ...seaFields(cell, CONDITION_FIELDS),
  }));
  const [roughest] = [...rows]
    .filter((row) => row.wave_height_m != null)
    .sort((a, b) => b.wave_height_m - a.wave_height_m);
  return {
    cells: rows.length,
    ...Object.fromEntries(
      GRID_STATS.map((field) => [field, numericSummary(rows, field)]),
    ),
    by_sea_state: breakdown(rows, 'sea_state').groups,
    roughest: roughest ?? null,
  };
}

export const getSeaConditions = defineTool({
  name: 'get_sea_conditions',
  title: 'Sea conditions',
  description:
    'The sea at a point now, from ocean and weather models: waves, swell, ' +
    'surface current, sea surface temperature, wind, pressure, visibility ' +
    'and water depth, with the nearest reporting buoy and the nearest tide ' +
    'station. Give location for one point; give area (as well or instead) ' +
    'for the range of waves, swell, temperature and current across it and ' +
    'where the sea is roughest.',
  inputSchema: {
    type: 'object',
    properties: { location: POINT_SCHEMA, area: AREA_SCHEMA },
    additionalProperties: false,
  },
  requires: ['marine'],
  async run(args, { services, signal }) {
    if (!args.location && !args.area)
      throw new ToolError(
        'invalid_arguments',
        'Give a location, an area, or both',
      );
    const area = args.area
      ? await resolveArea(args.area, { services, signal })
      : null;
    const point = args.location
      ? await resolvePoint(args.location, { services, signal })
      : { label: `the center of ${area.label}`, ...areaCenter(area) };
    const around = await resolveArea({
      lat: point.lat,
      lon: point.lon,
      radius_km: NEARBY_KM,
    });
    const [at, grid, nearby] = await Promise.all([
      readSeaDataset(services, SEA_POINT, {
        params: { lat: round(point.lat, 4), lon: round(point.lon, 4) },
        signal,
      }),
      area
        ? readSeaDataset(services, SEA_GRID, {
            params: { bbox: gridBox(area).join(',') },
            signal,
          })
        : null,
      // Stations only add to the model's answer, so their failure costs none of it.
      readSeaLayers(services, NEARBY_LAYERS, {
        area: around,
        signal,
        optional: true,
      }),
    ]);
    const answers = [at, grid].filter(Boolean);
    if (answers.every((answer) => answer.error)) throw seaDataError(answers);
    const [feature] = at.features;
    const conditions = feature ? seaFields(feature, CONDITION_FIELDS) : null;
    const atSea = feature?.props.atSea === true;
    const cells = (grid?.features ?? []).filter((cell) =>
      areaContains(area, cell),
    );
    const across = grid && !grid.error ? gridSummary(cells) : null;
    const stations = nearestStations(nearby.features, around, point);
    const buoy = stations.buoy?.row ?? null;
    const tideStation = stations.tideStation?.row ?? null;
    const sources = seaSources(
      [...answers, ...nearby.answers],
      [
        ...(feature ? [feature] : []),
        ...cells,
        ...Object.values(stations).flatMap((station) => station?.feature ?? []),
      ],
    );
    return {
      summary:
        (conditions
          ? sentenceCase(conditionsSentence(point, conditions, atSea))
          : `No conditions for ${point.label}.`) +
        (across?.wave_height_m
          ? ` Across ${area.label}: waves ${across.wave_height_m.min} to ` +
            `${across.wave_height_m.max} m (median ${across.wave_height_m.median} m) ` +
            `at ${countNoun(across.cells, 'sampled point')}.`
          : across
            ? ` No sea was sampled in ${area.label}.`
            : '') +
        nearbySentence(buoy, tideStation) +
        sourceCaveats(sources),
      data: {
        view: seaView(
          services,
          CONDITION_LAYERS,
          area ? { area } : { point, altitudeM: CONDITIONS_ALTITUDE_M },
        ),
        point: {
          label: point.label,
          lat: round(point.lat, 4),
          lon: round(point.lon, 4),
        },
        // Not known, rather than on land, when the models did not answer.
        at_sea: feature ? atSea : null,
        sea_state: atSea ? feature.kind : null,
        conditions,
        ...(area ? { across_area: across } : {}),
        nearest_buoy: buoy,
        nearest_tide_station: tideStation,
        sources,
      },
    };
  },
});
