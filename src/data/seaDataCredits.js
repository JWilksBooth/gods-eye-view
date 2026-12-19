/**
 * Data attribution for the sea edition's own layers (src/layers/marine).
 *
 * Same contract as DATA_CREDITS in dataCredits.js: `{key, html}` entries that
 * are registered once as static credits and live in the "Data attribution"
 * popover. The strings follow DATA_SOURCES.md; a source added there is added
 * here too. Several of these feeds are free for non-commercial use only, and
 * the popover says so where it applies.
 *
 * This file is data only (no renderer import), so the edition's credit list
 * can be checked without a viewer.
 */

const link = (href, text) =>
  `<a href="${href}" target="_blank" rel="noopener">${text}</a>`;
const CC_BY_4 = link(
  'https://creativecommons.org/licenses/by/4.0/',
  'CC BY 4.0',
);
const OGL_3 = link(
  'https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/',
  'Open Government Licence v3.0',
);

/** @type {{ key: string, html: string }[]} */
export const SEA_DATA_CREDITS = [
  // ── Vessels ─────────────────────────────────────────────────────
  {
    key: 'sea-ais-sources',
    html:
      'Live vessels (AIS): ' +
      `${link('https://openwaters.io/ais/', 'Open Waters AIS')} (non-commercial use), ` +
      `which also relays ${link('https://www.aishub.net', 'AISHub')}, aisstream.io and BarentsWatch. ` +
      'Data delivered by BarentsWatch: contains data under the Norwegian licence for ' +
      'Open Government data (NLOD) distributed by the Norwegian Coastal Administration. ' +
      `Source: Fintraffic / ${link('https://www.digitraffic.fi/en/marine-traffic/', 'digitraffic.fi')}, license CC 4.0 BY. ` +
      'Ferries: Washington State Ferries (WSDOT) and ' +
      `${link('https://developer.entur.org/', 'Entur')}`,
  },
  // ── Ports, routes and navigation ────────────────────────────────
  {
    key: 'sea-nga-msi',
    html:
      'World Port Index, mobile drilling units and broadcast navigational warnings: ' +
      `${link('https://msi.nga.mil/', 'NGA Maritime Safety Information')} ` +
      '(U.S. Government work)',
  },
  {
    key: 'sea-imf-portwatch',
    html:
      'Port activity, chokepoint transits and disruptions: ' +
      `${link('https://portwatch.imf.org/', 'IMF PortWatch')} ` +
      '(IMF and University of Oxford; derived from AIS through the UN Global Platform), ' +
      `with ${link('https://www.gdacs.org/', 'GDACS')} events`,
  },
  {
    key: 'sea-shipping-lanes',
    html:
      'Shipping lanes: Benden, P. (2022) ' +
      `${link('https://github.com/newzealandpaul/Shipping-Lanes', 'Global Shipping Lanes')} ` +
      `(${CC_BY_4})`,
  },
  {
    key: 'sea-wikidata',
    html:
      'Lighthouses and notable shipwrecks: ' +
      `${link('https://www.wikidata.org/', 'Wikidata')} ` +
      `(${link('https://creativecommons.org/publicdomain/zero/1.0/', 'CC0')})`,
  },
  {
    key: 'sea-marine-cadastre',
    html:
      'U.S. aids to navigation (U.S. Coast Guard Light List), routing measures, anchorages, ' +
      'pilot boarding areas, danger zones, wind turbines and vessel transit counts: ' +
      `${link('https://marinecadastre.gov/', 'Marine Cadastre')} ` +
      '(NOAA Office for Coastal Management and BOEM)',
  },
  {
    key: 'sea-noaa-enc',
    html:
      'Nautical charts: ' +
      `${link('https://nauticalcharts.noaa.gov/', 'NOAA Office of Coast Survey')} ` +
      'ENC display service. Not for navigation.',
  },
  {
    key: 'sea-openseamap',
    html:
      'Sea marks: ' +
      `${link('https://www.openseamap.org/', 'OpenSeaMap')} contributors ` +
      `(${link('https://creativecommons.org/licenses/by-sa/2.0/', 'CC BY-SA 2.0')})`,
  },
  {
    key: 'sea-rnli',
    html:
      'Lifeboat stations: ' +
      `${link('https://data-rnli.opendata.arcgis.com/', 'RNLI Open Data')}`,
  },
  // ── Undersea and offshore ───────────────────────────────────────
  {
    key: 'sea-emodnet-human-activities',
    html:
      'Marinas, platforms, wind farms, pipelines, seabed cables, wrecks, dumped munitions, ' +
      'military areas and vessel density (from EMSA AIS): ' +
      `${link('https://emodnet.ec.europa.eu/en/human-activities', 'EMODnet Human Activities')} ` +
      `(${CC_BY_4})`,
  },
  {
    key: 'sea-boem-bsee',
    html:
      'U.S. offshore platforms, pipelines and wind lease areas: ' +
      `${link('https://www.data.boem.gov/', 'BOEM / BSEE')} ` +
      '(U.S. Government work)',
  },
  {
    key: 'sea-nsta',
    html:
      'UK offshore infrastructure and pipelines: contains information provided by the ' +
      `${link('https://www.nstauthority.co.uk/data-and-insights/', 'North Sea Transition Authority')} ` +
      `(${OGL_3})`,
  },
  {
    key: 'sea-sodir',
    html:
      'Norwegian offshore facilities and pipelines: ' +
      `${link('https://www.sodir.no/en/', 'Norwegian Offshore Directorate')} ` +
      `(${link('https://data.norge.no/nlod/en/2.0', 'NLOD 2.0')})`,
  },
  // ── Seafloor ────────────────────────────────────────────────────
  {
    key: 'sea-gebco',
    html:
      'Bathymetry, depth contours and undersea feature names: ' +
      `${link('https://www.gebco.net/', 'GEBCO')} grid and Gazetteer (IHO-IOC), ` +
      `served by ${link('https://www.ncei.noaa.gov/', 'NOAA NCEI')}`,
  },
  {
    key: 'sea-esri-ocean',
    html:
      'Ocean and seafloor names: Esri World Ocean Reference ' +
      '(Esri, GEBCO, NOAA, Garmin and other contributors)',
  },
  // ── Ocean state and observations ────────────────────────────────
  {
    key: 'sea-open-meteo-marine',
    html:
      'Sea state and conditions at a point: ' +
      `${link('https://open-meteo.com/en/docs/marine-weather-api', 'Open-Meteo Marine')} ` +
      `(${CC_BY_4}; free API for non-commercial use), depth from NOAA NCEI global relief`,
  },
  {
    key: 'sea-copernicus-marine',
    html:
      'Currents, waves, salinity and sea level: generated using E.U. ' +
      `${link('https://marine.copernicus.eu/', 'Copernicus Marine Service')} information`,
  },
  {
    key: 'sea-nasa-ocean',
    html:
      'Sea surface temperature, its anomaly, sea ice and chlorophyll: NASA ' +
      `${link('https://gibs.earthdata.nasa.gov', 'GIBS')} ` +
      '(JPL MUR and PACE OCI)',
  },
  {
    key: 'sea-noaa-observations',
    html:
      'Buoys, tides and water levels: NOAA ' +
      `${link('https://www.ndbc.noaa.gov/', 'National Data Buoy Center')} and ` +
      `${link('https://tidesandcurrents.noaa.gov/', 'CO-OPS')} ` +
      '(U.S. Government work)',
  },
  {
    key: 'sea-ioc-sea-level',
    html:
      'Sea level gauges: ' +
      `${link('https://www.ioc-sealevelmonitoring.org/', 'IOC Sea Level Station Monitoring Facility')} ` +
      '(UNESCO-IOC and VLIZ; non-commercial use)',
  },
  {
    key: 'sea-osmc',
    html:
      'Drifters, floats and ships of opportunity: ' +
      `${link('https://www.osmc.noaa.gov/', 'NOAA Observing System Monitoring Center')}`,
  },
  {
    key: 'sea-usnic',
    html:
      'Antarctic icebergs: ' +
      `${link('https://usicecenter.gov/', 'U.S. National Ice Center')}`,
  },
  {
    key: 'sea-gbif',
    html:
      'Marine life observations: ' +
      `${link('https://www.gbif.org/', 'GBIF.org')} occurrence density ` +
      '(records under CC0, CC BY and CC BY-NC)',
  },
  // ── Hazards and safety ──────────────────────────────────────────
  {
    key: 'sea-nws-marine',
    html:
      'Marine weather warnings: ' +
      `${link('https://www.weather.gov/marine/', 'NOAA National Weather Service')}`,
  },
  {
    key: 'sea-uscg-notices',
    html:
      'Local notices to mariners and aid discrepancies: ' +
      `${link('https://www.navcen.uscg.gov/msi', 'US Coast Guard Navigation Center')}`,
  },
  {
    key: 'sea-noaa-fisheries',
    html:
      'Right whale speed zones and listening stations: ' +
      `${link('https://www.fisheries.noaa.gov/', 'NOAA Fisheries')} and ` +
      `${link('https://www.whoi.edu/', 'Woods Hole Oceanographic Institution')} ` +
      '(not for navigational purposes)',
  },
  {
    key: 'sea-gdacs',
    html:
      'Tropical cyclones worldwide: ' +
      `${link('https://www.gdacs.org/', 'GDACS')}, the Global Disaster Alert and Coordination System ` +
      '(United Nations and European Commission)',
  },
  {
    key: 'sea-tsunami',
    html:
      'Tsunami bulletins: ' +
      `${link('https://www.tsunami.gov/', 'NOAA / NWS tsunami warning centers')}`,
  },
  {
    key: 'sea-ukmto',
    html:
      'Maritime security incidents: contains public sector information from ' +
      `${link('https://www.ukmto.org/', 'UKMTO')}, licensed under the ${OGL_3}`,
  },
  {
    key: 'sea-noaa-orr',
    html:
      'Spill incidents: ' +
      `${link('https://incidentnews.noaa.gov/', 'NOAA Office of Response and Restoration')}`,
  },
  {
    key: 'sea-eccc-storm-surge',
    html:
      'Storm surge forecast: ' +
      `${link('https://eccc-msc.github.io/open-data/', 'Environment and Climate Change Canada')} MSC GeoMet ` +
      `(${link('https://eccc-msc.github.io/open-data/licence/readme_en/', 'ECCC Data Servers End-use Licence')})`,
  },
  // ── Boundaries ──────────────────────────────────────────────────
  {
    key: 'sea-marine-regions',
    html:
      'Maritime boundaries: Flanders Marine Institute (VLIZ), ' +
      `${link('https://www.marineregions.org/', 'Marine Regions')} Maritime Boundaries Geodatabase ` +
      `(${CC_BY_4})`,
  },
  {
    key: 'sea-wdpa',
    html:
      'Marine protected areas: UNEP-WCMC and IUCN, ' +
      `${link('https://www.protectedplanet.net/', 'Protected Planet')}: ` +
      'the World Database on Protected Areas (non-commercial use; not for redistribution)',
  },
];

/**
 * The shared credits that still apply when only sea layers exist: the layers
 * the sea panel borrows (vessels, cables, weather, wind, earthquakes, GNSS
 * integrity, recent imagery) and what every edition shows (place search,
 * terrain, the sky).
 */
export const SEA_SHARED_CREDIT_KEYS = Object.freeze([
  'adsblol',
  'aisstream',
  'usgs',
  'nasa-gibs',
  'photon-geocoder',
  'open-meteo',
  'reearth-terrain',
  'weather-noaa',
  'weather-cyclones',
  'weather-lightning',
  'wind-gfs',
  'ecmwf-ifs',
  'sky-background',
  'telegeography',
]);

/**
 * The sea edition's whole credit list: its own sources after the shared ones
 * it still uses, in the order the shared list gives them.
 * @param {{ key: string, html: string }[]} sharedCredits DATA_CREDITS
 * @param {readonly string[]} [sharedKeys]
 */
export function seaEditionCredits(
  sharedCredits = [],
  sharedKeys = SEA_SHARED_CREDIT_KEYS,
) {
  const kept = new Set(sharedKeys);
  return [
    ...sharedCredits.filter((credit) => kept.has(credit.key)),
    ...SEA_DATA_CREDITS,
  ];
}
