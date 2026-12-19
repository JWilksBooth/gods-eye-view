/**
 * The sea layers: every descriptor in the sea catalog becomes one layer, a
 * feature layer for records with positions or an imagery layer for a raster
 * service. The application supplies the dataset source and the page services.
 */
import { msg } from '../../i18n/marker.js';
import { SEA_FEATURE_LAYERS, SEA_IMAGERY_LAYERS } from './catalog.js';
import { createMarineFeatureLayer } from './featureLayer.js';
import { createMarineImageryLayer } from './imageryLayer.js';
import { SEA_PANEL_LAYER_IDS } from './panel.js';

export { SEA_LAYERS, SEA_LAYER_IDS, seaLayerById } from './catalog.js';
export { SEA_PANEL_GROUPS, SEA_PANEL_LAYER_IDS } from './panel.js';

const LISTED_LAYER_IDS = new Set(SEA_PANEL_LAYER_IDS);

/**
 * The layer manager's guard for the sea edition: a layer its panel does not
 * list cannot be switched on, whoever asks. The assistant, scenes and context
 * modes reach every layer the app has registered, and one switched on without
 * a row could not be switched off again.
 * @param {{layerId: string, enabled: boolean}} change
 * @returns {string|null} Why the layer stays off, or null to let it through.
 */
export function refuseUnlistedLayer({ layerId, enabled }) {
  return enabled && !LISTED_LAYER_IDS.has(layerId)
    ? msg('Poseidon does not show this layer')
    : null;
}

/**
 * The sea edition's layers, and with them its guard over all the others.
 * @param {object} options
 * @param {{getDataset: Function}} options.source The marine dataset source.
 * @param {object} options.overlayHost World overlay services for labels and cards.
 * @returns {object[]} One layer module per catalog descriptor.
 */
export function createSeaLayers({ source, overlayHost, ...services } = {}) {
  const layers = [
    ...SEA_FEATURE_LAYERS.map((descriptor) =>
      createMarineFeatureLayer({
        descriptor,
        source,
        overlayHost,
        ...services,
      }),
    ),
    ...SEA_IMAGERY_LAYERS.map((descriptor) =>
      createMarineImageryLayer({ descriptor }),
    ),
  ];
  // The manager is handed to the layers before the page adds guards of its
  // own, and has to ask this one first: the guard of the context modes turns
  // every other layer off before it lets the layer of a mode come on.
  const [first] = layers;
  const { attachDataManager } = first;
  first.attachDataManager = (manager) => {
    manager.addVisibilityGuard(refuseUnlistedLayer);
    attachDataManager(manager);
  };
  return layers;
}
