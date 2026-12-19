/**
 * Tools that answer questions from Osiris data, independent of the
 * surface that exposes them. See docs/TOOLS.md.
 */

import { activeEdition } from '../edition/index.js';
import {
  aircraftInArea,
  findAircraft,
  getAircraftInfo,
  getAircraftTrack,
} from './queries/aviation.js';
import { getWeatherMap, getWind } from './queries/atmosphere.js';
import { findSubmarineCables } from './queries/cables.js';
import {
  getHudCaption,
  militaryAwareness,
  situationBrief,
} from './queries/brief.js';
import {
  findMilitaryInstallations,
  getCyclones,
  getFirePerimeters,
  getMapFeatures,
  getRegionalBrief,
  getTerrainHeight,
  getWeather,
} from './queries/environment.js';
import { getBhoteKoshiFlood } from './queries/events.js';
import { getActiveFires, getEarthquakes } from './queries/hazards.js';
import { getRecentImagery } from './queries/imagery.js';
import { findInfrastructure } from './queries/infrastructure.js';
import { getIncidents, liveOpsRegionTool } from './queries/liveOps.js';
import { getAirportStatus, getAlerts } from './queries/alerts.js';
import { findLiveStreams } from './queries/streams.js';
import {
  findVessel,
  getVesselTrack,
  vesselsInArea,
} from './queries/maritime.js';
import {
  getBikeShare,
  getTrafficFlow,
  getTransitVehicles,
} from './queries/mobility.js';
import { placesNearby, planRoute, searchPlaces } from './queries/places.js';
import { panelRequest } from './queries/panelRequest.js';
import { showToolFor } from './queries/editionShare.js';
import { seaTools } from './queries/sea.js';
import { getUsCyclones } from './queries/seaHazards.js';
import { showInOsiris } from './queries/share.js';
import { findAlprCameras } from './queries/surveillance.js';
import {
  findCctvCameras,
  findRadioStations,
  getCctvSnapshot,
} from './queries/media.js';
import {
  getRecentLaunches,
  nextSatellitePass,
  satellitesOverhead,
} from './queries/space.js';

export {
  defineTool,
  composeCatalog,
  ToolError,
  TOOL_ERROR_CODES,
} from './catalog.js';
export {
  AREA_SCHEMA,
  resolveArea,
  areaCenter,
  areaContains,
  distanceKm,
} from './area.js';
export { LIMIT_SCHEMA, DEFAULT_LIMIT, MAX_LIMIT, capRows } from './results.js';
export { toFunctionOutput, toFunctionTools } from './functions.js';
export {
  SURFACES,
  TOOL_SURFACES,
  catalogForSurface,
  toolsForSurface,
} from './surfaces.js';
export {
  createGeocodePlaceService,
  createPlaceSearchService,
  createRouteService,
  placeFromGeocodeResult,
} from './places.js';

/** Every query Core defines, in a stable order. */
export const coreTools = Object.freeze([
  getEarthquakes,
  getActiveFires,
  getRecentLaunches,
  aircraftInArea,
  findAircraft,
  getAircraftTrack,
  getAircraftInfo,
  vesselsInArea,
  findVessel,
  getVesselTrack,
  nextSatellitePass,
  satellitesOverhead,
  findCctvCameras,
  getCctvSnapshot,
  findAlprCameras,
  findRadioStations,
  searchPlaces,
  placesNearby,
  planRoute,
  getBikeShare,
  getTransitVehicles,
  getTrafficFlow,
  getWeather,
  getWeatherMap,
  getWind,
  getRecentImagery,
  findSubmarineCables,
  findInfrastructure,
  getBhoteKoshiFlood,
  getRegionalBrief,
  getCyclones,
  getFirePerimeters,
  getIncidents,
  liveOpsRegionTool,
  getAlerts,
  getAirportStatus,
  findLiveStreams,
  getTerrainHeight,
  findMilitaryInstallations,
  getMapFeatures,
  situationBrief,
  militaryAwareness,
  getHudCaption,
  showInOsiris,
  panelRequest,
]);

/**
 * The Core tools the sea edition keeps: ships and their tracks, seabed
 * cables, storms, the earthquakes tsunamis come from, weather maps, recent
 * satellite imagery and the height of the ground (0 over the sea, whose depth
 * get_sea_conditions gives).
 */
const SEA_EDITION_CORE_TOOLS = Object.freeze([
  'vessels_in_area',
  'find_vessel',
  'get_vessel_track',
  'find_submarine_cables',
  'get_cyclones',
  'get_earthquakes',
  'get_weather_map',
  'get_recent_imagery',
  'get_terrain_height',
]);

/**
 * The tools an edition offers, for whoever composes a catalog. The default
 * edition offers `coreTools`, the very list. The sea edition offers every
 * sea tool, the Core tools above (the cyclone tool saying which basins it
 * covers), and the show tool under its own name with the panel request its
 * globe panel loads the app through.
 *
 * The edition is an option so one process can describe either; a view's sea
 * layers still need the process itself to run as the sea edition
 * (src/data/layerState.js registers them at import).
 */
export function toolsForEdition({ edition = activeEdition() } = {}) {
  if (!edition.seaOnly) return coreTools;
  return Object.freeze([
    ...seaTools,
    ...coreTools
      .filter((tool) => SEA_EDITION_CORE_TOOLS.includes(tool.name))
      .map((tool) => (tool === getCyclones ? getUsCyclones : tool)),
    showToolFor(edition),
    panelRequest,
  ]);
}
