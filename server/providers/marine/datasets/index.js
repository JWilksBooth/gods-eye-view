/**
 * Every sea dataset `/api/marine/<id>` serves. A dataset is a plain object
 * (see ../store.js); adding a feed is writing one and listing it here.
 */
import {
  emodnetHeritageWrecks,
  emodnetMarinas,
  emodnetMilitaryAreas,
  emodnetMunitions,
  emodnetPipelines,
  emodnetPlatforms,
  emodnetPowerCables,
  emodnetTelecomCables,
  emodnetWindFarms,
  ukhoWrecks,
} from './emodnet.js';
import { navWarnings, spillIncidents, tsunamiBulletins } from './hazards.js';
import {
  rnliStations,
  usAidsToNavigation,
  usAnchorages,
  usDangerZones,
  usPilotBoarding,
  usRoutingMeasures,
} from './navigation.js';
import { iocSeaLevel, osmcPlatforms, usnicIcebergs } from './network.js';
import {
  coopsStation_ as coopsStationDetail,
  coopsStations,
  ndbcBuoys,
} from './observations.js';
import {
  boemPipelines,
  boemPlatforms,
  ngaModu,
  nstaPipelines,
  nstaSurface,
  sodirFacilities,
  sodirPipelines,
  usWindLeases,
  usWindTurbines,
} from './offshore.js';
import {
  portwatchChokepoints,
  portwatchDisruptions,
  portwatchPorts,
  worldPortIndex,
} from './ports.js';
import {
  shippingLanes,
  wikidataLighthouses,
  wikidataWrecks,
} from './reference.js';
import { seafloorNames } from './seafloor.js';
import { ukmtoIncidents } from './security.js';
import { gdacsCyclones } from './storms.js';
import {
  nwsAlert,
  nwsMarineHazards,
  uscgLocalNotices,
  whaleListening,
  whaleSeasonalAreas,
  whaleSlowZones,
} from './usmarine.js';
import { seaPoint, seaStateGrid } from './seastate.js';

export function marineDatasets() {
  return [
    // Ports and trade
    worldPortIndex,
    portwatchPorts,
    portwatchChokepoints,
    portwatchDisruptions,
    emodnetMarinas,
    shippingLanes,
    // Navigation
    wikidataLighthouses,
    usAidsToNavigation,
    usRoutingMeasures,
    usAnchorages,
    usPilotBoarding,
    rnliStations,
    // Offshore structures
    emodnetPlatforms,
    boemPlatforms,
    nstaSurface,
    sodirFacilities,
    ngaModu,
    emodnetWindFarms,
    usWindTurbines,
    usWindLeases,
    // Seabed lines
    emodnetPipelines,
    boemPipelines,
    nstaPipelines,
    sodirPipelines,
    emodnetTelecomCables,
    emodnetPowerCables,
    // Wrecks and seabed hazards
    ukhoWrecks,
    emodnetHeritageWrecks,
    emodnetMunitions,
    wikidataWrecks,
    emodnetMilitaryAreas,
    usDangerZones,
    // Seafloor
    seafloorNames,
    // Observations
    ndbcBuoys,
    coopsStations,
    coopsStationDetail,
    iocSeaLevel,
    osmcPlatforms,
    usnicIcebergs,
    seaStateGrid,
    seaPoint,
    // Hazards
    nwsMarineHazards,
    nwsAlert,
    uscgLocalNotices,
    whaleSlowZones,
    whaleSeasonalAreas,
    whaleListening,
    gdacsCyclones,
    tsunamiBulletins,
    navWarnings,
    spillIncidents,
    ukmtoIncidents,
  ];
}
