/**
 * The state of the sea surface anywhere: waves, swell, surface current, sea
 * temperature and sea level from Open-Meteo's marine models, sampled as a
 * grid over the view or at one point, with the depth under that point from
 * NOAA's global relief mosaic.
 */
import { queryError } from '../store.js';
import { finite, marineFeature, wrapLon } from '../common.js';

const MARINE = 'https://marine-api.open-meteo.com/v1/marine';
const FORECAST = 'https://api.open-meteo.com/v1/forecast';
const DEPTH =
  'https://gis.ngdc.noaa.gov/arcgis/rest/services/DEM_mosaics/DEM_global_mosaic/ImageServer/identify';
const ATTRIBUTION = 'Open-Meteo marine models (CC BY 4.0)';

const GRID_VARIABLES = Object.freeze([
  'wave_height',
  'wave_direction',
  'wave_period',
  'swell_wave_height',
  'swell_wave_direction',
  'swell_wave_period',
  'wind_wave_height',
  'sea_surface_temperature',
  'ocean_current_velocity',
  'ocean_current_direction',
]);
const POINT_VARIABLES = Object.freeze([
  ...GRID_VARIABLES,
  'sea_level_height_msl',
]);
/** The grid a view is sampled on: enough to read a basin, cheap to ask for. */
const GRID_COLUMNS = 8;
const GRID_ROWS = 6;
const KMH_TO_KN = 1 / 1.852;

/** Douglas sea-state bands by significant wave height, in metres. */
export function seaStateKind(waveHeight) {
  if (!Number.isFinite(waveHeight)) return 'unknown';
  if (waveHeight < 0.5) return 'calm';
  if (waveHeight < 1.25) return 'slight';
  if (waveHeight < 2.5) return 'moderate';
  if (waveHeight < 4) return 'rough';
  if (waveHeight < 6) return 'veryrough';
  return 'high';
}

function seaProps(current) {
  const currentKmh = finite(current?.ocean_current_velocity);
  return {
    waveHeight: finite(current?.wave_height),
    waveDir: finite(current?.wave_direction),
    wavePeriod: finite(current?.wave_period),
    swellHeight: finite(current?.swell_wave_height),
    swellDir: finite(current?.swell_wave_direction),
    swellPeriod: finite(current?.swell_wave_period),
    windWaveHeight: finite(current?.wind_wave_height),
    seaTemp: finite(current?.sea_surface_temperature),
    currentKn:
      currentKmh === null
        ? null
        : Math.round(currentKmh * KMH_TO_KN * 100) / 100,
    currentDir: finite(current?.ocean_current_direction),
    seaLevel: finite(current?.sea_level_height_msl),
  };
}

/**
 * The box a view asks for. Unlike the other datasets' it may run east past
 * 180°, so a view across the Pacific stays one box.
 */
export function parseGridBox(text) {
  const parts = String(text ?? '')
    .split(',')
    .map((part) => finite(part));
  if (parts.length !== 4 || parts.includes(null)) return null;
  const [west, south, east, north] = parts;
  if (south < -90 || north > 90 || south >= north) return null;
  if (west < -180 || west >= 180 || east <= west || east - west > 360)
    return null;
  return [west, south, east, north];
}

const HOUR_MS = 60 * 60_000;
/**
 * Grids allowed in any hour and in any day. Open-Meteo counts each of a
 * grid's 48 points as a call, of 5,000 an hour and 10,000 a day.
 */
const GRID_BUDGETS = Object.freeze([
  { ms: HOUR_MS, loads: 70 },
  { ms: 24 * HOUR_MS, loads: 150 },
]);
let gridLoads = [];

/** Take one grid from the budget: 0, or how long until there is one. */
function spendGridLoad(nowMs) {
  const within = (ms) => (time) => Math.abs(nowMs - time) <= ms;
  gridLoads = gridLoads.filter(within(GRID_BUDGETS.at(-1).ms));
  const waits = GRID_BUDGETS.map(({ ms, loads }) => {
    const recent = gridLoads.filter(within(ms));
    return recent.length < loads ? 0 : recent.at(-loads) + ms - nowMs;
  });
  const wait = Math.max(...waits);
  if (!wait) gridLoads.push(nowMs);
  return wait;
}

/** Evenly spaced sample points inside a box, as `{lat, lon}`. */
export function gridPoints([west, south, east, north]) {
  const points = [];
  for (let row = 0; row < GRID_ROWS; row += 1)
    for (let column = 0; column < GRID_COLUMNS; column += 1)
      points.push({
        lat:
          Math.round(
            (south + ((row + 0.5) * (north - south)) / GRID_ROWS) * 1000,
          ) / 1000,
        lon:
          Math.round(
            wrapLon(west + ((column + 0.5) * (east - west)) / GRID_COLUMNS) *
              1000,
          ) / 1000,
      });
  return points;
}

export const seaStateGrid = {
  id: 'sea-state',
  label: 'Open-Meteo marine',
  attribution: ATTRIBUTION,
  refreshMs: 30 * 60_000,
  staleMaxMs: 6 * 60 * 60_000,
  maxEntries: 40,
  query(params) {
    const bbox = parseGridBox(params.get('bbox'));
    if (!bbox) throw queryError('bbox_required');
    return { key: bbox.join(','), bbox };
  },
  async load({ args, fetchUpstream, now, signal }) {
    const wait = spendGridLoad(now());
    if (wait)
      throw new Error(
        `Sea state request budget reached; more in ${Math.ceil(wait / 60_000)} min`,
      );
    const points = gridPoints(args.bbox);
    const params = new URLSearchParams({
      latitude: points.map((point) => point.lat).join(','),
      longitude: points.map((point) => point.lon).join(','),
      current: GRID_VARIABLES.join(','),
      cell_selection: 'sea',
    });
    const answer = await fetchUpstream(`${MARINE}?${params}`, { signal });
    const cells = Array.isArray(answer) ? answer : [answer];
    const features = [];
    cells.forEach((cell, index) => {
      const props = seaProps(cell?.current);
      // A sample over land answers with nulls: it is not a calm sea.
      if (props.waveHeight === null && props.seaTemp === null) return;
      const point = points[index];
      if (!point) return;
      const time = Date.parse(`${cell.current?.time}Z`);
      features.push(
        marineFeature({
          id: `sea-state:${point.lat},${point.lon}`,
          kind: seaStateKind(props.waveHeight),
          name:
            props.waveHeight === null
              ? null
              : `${props.waveHeight.toFixed(1)} m`,
          lat: point.lat,
          lon: point.lon,
          time: Number.isFinite(time) ? time : null,
          props,
        }),
      );
    });
    return features.filter(Boolean);
  },
};

function pointQuery(params) {
  const lat = finite(params.get('lat'));
  const lon = finite(params.get('lon'));
  if (lat === null || lon === null || Math.abs(lat) > 90 || Math.abs(lon) > 180)
    throw queryError('invalid_point');
  // Two decimals is about a kilometre: finer than any of these models.
  const rounded = {
    lat: Math.round(lat * 100) / 100,
    lon: Math.round(lon * 100) / 100,
  };
  return { key: `${rounded.lat},${rounded.lon}`, ...rounded };
}

/** Everything known about the sea at one point: surface state, wind, depth. */
export const seaPoint = {
  id: 'sea-point',
  label: 'Sea conditions at a point',
  attribution: `${ATTRIBUTION} · NOAA NCEI global relief`,
  refreshMs: 20 * 60_000,
  staleMaxMs: 6 * 60 * 60_000,
  maxEntries: 200,
  query: pointQuery,
  async load({ args, fetchUpstream, signal }) {
    const { lat, lon } = args;
    const marineParams = new URLSearchParams({
      latitude: String(lat),
      longitude: String(lon),
      current: POINT_VARIABLES.join(','),
      hourly: 'wave_height,swell_wave_height,sea_level_height_msl',
      forecast_hours: '24',
      cell_selection: 'sea',
    });
    const windParams = new URLSearchParams({
      latitude: String(lat),
      longitude: String(lon),
      current:
        'wind_speed_10m,wind_direction_10m,wind_gusts_10m,temperature_2m,pressure_msl,visibility,weather_code',
      wind_speed_unit: 'kn',
    });
    const depthParams = new URLSearchParams({
      geometry: JSON.stringify({
        x: lon,
        y: lat,
        spatialReference: { wkid: 4326 },
      }),
      geometryType: 'esriGeometryPoint',
      returnGeometry: 'false',
      returnCatalogItems: 'false',
      f: 'json',
    });
    const [marine, wind, depth] = await Promise.all([
      fetchUpstream(`${MARINE}?${marineParams}`, { signal }),
      fetchUpstream(`${FORECAST}?${windParams}`, { signal }).catch(() => null),
      fetchUpstream(`${DEPTH}?${depthParams}`, { signal }).catch(() => null),
    ]);
    const props = seaProps(marine?.current);
    const elevation = finite(depth?.value);
    const hourly = marine?.hourly;
    const peak = (values) => {
      const numbers = (values || []).map(finite).filter((v) => v !== null);
      return numbers.length ? Math.max(...numbers) : null;
    };
    const time = Date.parse(`${marine?.current?.time}Z`);
    return {
      features: [
        marineFeature({
          id: `sea-point:${lat},${lon}`,
          kind: seaStateKind(props.waveHeight),
          lat,
          lon,
          time: Number.isFinite(time) ? time : null,
          props: {
            ...props,
            depth: elevation !== null && elevation < 0 ? -elevation : null,
            elevation: elevation !== null && elevation >= 0 ? elevation : null,
            windKn: finite(wind?.current?.wind_speed_10m),
            windDir: finite(wind?.current?.wind_direction_10m),
            gustKn: finite(wind?.current?.wind_gusts_10m),
            airTemp: finite(wind?.current?.temperature_2m),
            pressure: finite(wind?.current?.pressure_msl),
            visibilityM: finite(wind?.current?.visibility),
            waveHeightMax24h: peak(hourly?.wave_height),
            swellHeightMax24h: peak(hourly?.swell_wave_height),
            atSea: props.waveHeight !== null || props.seaTemp !== null,
          },
        }),
      ].filter(Boolean),
      // The relief service reports its own faults with a 200.
      partial: wind === null || depth === null || Boolean(depth.error),
    };
  },
};
