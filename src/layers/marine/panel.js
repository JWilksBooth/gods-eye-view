/**
 * The sea edition's layer panel: its groups, in order, naming the layers each
 * holds. A layer that is not listed here does not appear in the sea edition,
 * whichever catalog it comes from.
 *
 * Pure data: no Cesium, no DOM.
 */
import { msg } from '../../i18n/marker.js';

export const SEA_PANEL_GROUPS = Object.freeze([
  {
    label: msg('Vessels'),
    ids: ['ais-live-vessels', 'sea-shipping-lanes', 'sea-traffic-density'],
  },
  {
    label: msg('Ports & navigation'),
    ids: [
      'sea-ports',
      'sea-port-traffic',
      'sea-chokepoints',
      'sea-marinas',
      'sea-lighthouses',
      'sea-navaids',
      'sea-routing',
      'sea-seamarks',
      'sea-nautical-charts',
    ],
  },
  {
    label: msg('Undersea & offshore'),
    ids: [
      'telegeography-submarine-cables',
      'sea-seabed-cables',
      'sea-pipelines',
      'sea-platforms',
      'sea-wind-farms',
      'sea-wrecks',
      'sea-famous-wrecks',
    ],
  },
  {
    label: msg('Ocean'),
    ids: [
      'sea-probe',
      'sea-state',
      'sea-buoys',
      'sea-observing',
      'sea-tides',
      'sea-surface-temperature',
      'sea-temperature-anomaly',
      'sea-currents',
      'sea-wave-height',
      'sea-level',
      'sea-salinity',
      'sea-chlorophyll',
      'sea-ice',
      'sea-icebergs',
      'sea-marine-life',
    ],
  },
  {
    label: msg('Seafloor'),
    ids: ['sea-bathymetry', 'sea-depth-contours', 'sea-seafloor'],
  },
  {
    label: msg('Hazards & safety'),
    ids: [
      'sea-nav-warnings',
      'sea-local-notices',
      'sea-marine-warnings',
      'sea-security',
      'weather-cyclones',
      'sea-cyclones',
      'sea-storm-surge',
      'sea-tsunami',
      'earthquakes',
      'sea-spills',
      'sea-restricted-areas',
      'sea-whale-zones',
      'sea-rescue',
      'gnss-integrity',
    ],
  },
  {
    label: msg('Marine weather'),
    ids: ['wind', 'weather-radar', 'weather-satellite', 'weather-lightning'],
  },
  {
    label: msg('Boundaries & names'),
    ids: ['sea-eez', 'sea-protected-areas', 'sea-ocean-names'],
  },
  {
    label: msg('Imagery'),
    ids: ['recent-imagery'],
  },
]);

/** Every layer id the sea edition shows, in panel order. */
export const SEA_PANEL_LAYER_IDS = Object.freeze(
  SEA_PANEL_GROUPS.flatMap((group) => group.ids),
);
