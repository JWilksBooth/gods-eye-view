/**
 * The sea tools as one list, and the two tools the layer catalog answers by
 * itself: which sea layers the app can show, and what any of them holds.
 */

import {
  SEA_FEATURE_LAYERS,
  SEA_LAYERS,
  seaLayerById,
} from '../../layers/marine/catalog.js';
import { AREA_SCHEMA, areaCenter, resolveArea } from '../area.js';
import { defineTool, ToolError } from '../catalog.js';
import {
  LIMIT_SCHEMA,
  MAX_LIMIT,
  breakdown,
  breakdownPhrase,
  capRows,
  countNoun,
} from '../results.js';
import {
  capFound,
  featureInArea,
  filterPhrase,
  foundPhrase,
  layerAnswers,
  layerKinds,
  layerRow,
  nearestFirst,
  plainName,
  readSeaLayers,
  seaSources,
  seaView,
  sentenceCase,
  sourceCaveats,
  unknownSentence,
} from './seaData.js';
import { getMarineHazards, getNavigationalWarnings } from './seaHazards.js';
import {
  getBuoyObservations,
  getSeaConditions,
  getTides,
} from './seaObservations.js';
import {
  findOffshoreInfrastructure,
  findUnderseaFeatures,
  findWrecks,
} from './seaOffshore.js';
import { findPorts, getChokepoints } from './seaPorts.js';

const LAYER_GROUPS = Object.freeze([
  ...new Set(SEA_LAYERS.map((layer) => layer.group)),
]);

/** One catalog layer as an assistant needs it: what to ask for, and why. */
function describeLayer(layer) {
  return {
    id: layer.id,
    name: layer.name,
    group: layer.group,
    // A picture of the sea draped on the globe, or things placed on it.
    type: layer.imagery ? 'imagery' : 'features',
    source: layer.source,
    shows: layer.blurb,
    // What find_sea_features can keep a feature layer's answer to.
    ...(layer.imagery ? {} : { kinds: Object.keys(layer.kinds ?? {}) }),
    // A layer that loads what is in view draws nothing from higher than this.
    ...(layer.view?.maxAltitudeM && !layer.view.adaptive
      ? { draws_below_altitude_m: layer.view.maxAltitudeM }
      : {}),
  };
}

export const listSeaLayers = defineTool({
  name: 'list_sea_layers',
  title: 'Sea layers',
  description:
    'The sea layers the app can show, each with its id, name, group, source ' +
    'and what it shows: features such as ports, platforms, wrecks, buoys ' +
    'and warnings, and imagery such as bathymetry, sea surface ' +
    'temperature, currents, sea ice and nautical charts. Pass ids as ' +
    'layers when showing a view, or to find_sea_features with a feature ' +
    "layer's kinds; a layer with draws_below_altitude_m draws only from " +
    'lower than that.',
  inputSchema: {
    type: 'object',
    properties: {
      group: {
        type: 'string',
        enum: [...LAYER_GROUPS],
        description: 'Keep only the layers of one group.',
      },
      limit: {
        type: 'integer',
        minimum: 1,
        maximum: MAX_LIMIT,
        description: 'Most layers to return (default: all of them).',
      },
    },
    additionalProperties: false,
  },
  // The catalog is bundled, but the layers show data only this service has.
  requires: ['marine'],
  async run(args) {
    const rows = SEA_LAYERS.filter(
      (layer) => !args.group || layer.group === args.group,
    ).map(describeLayer);
    const imagery = rows.filter((row) => row.type === 'imagery').length;
    return {
      summary:
        `${countNoun(rows.length, 'sea layer')}` +
        (args.group ? ` in the ${args.group} group` : '') +
        `: ${rows.length - imagery} of features and ${imagery} of imagery.`,
      data: capRows(rows, args.limit ?? MAX_LIMIT),
    };
  },
});

/** The feature layers a tool can list: those some dataset fills. */
const FINDABLE_LAYERS = Object.freeze(
  SEA_FEATURE_LAYERS.filter((layer) => layer.datasets.length > 0).map(
    (layer) => layer.id,
  ),
);
const MAX_LAYERS = 6;

/**
 * What a record goes by when it is looked up by name. EMODnet's military areas
 * have no names, only what each is used for.
 */
const calledBy = (feature) =>
  plainName(feature.name ?? feature.props?.use ?? '');

/** Refuse kinds that none of the layers has, naming the ones each does. */
function checkKinds(kinds, layers) {
  const offered = layerKinds(layers);
  const unknown = (kinds ?? []).filter((kind) => !offered.includes(kind));
  if (!unknown.length) return;
  throw new ToolError(
    'invalid_arguments',
    `No such kind here: ${unknown.join(', ')}; ` +
      layers.map((id) => `${id} has ${layerKinds([id]).join(', ')}`).join('; '),
  );
}

export const findSeaFeatures = defineTool({
  name: 'find_sea_features',
  title: 'Sea features',
  description:
    'What chosen sea layers hold, in an area (nearest first) or by name: ' +
    'right whale speed zones, routing measures and anchorages, restricted ' +
    'and danger areas, aids to navigation, lighthouses, marinas, lifeboat ' +
    'stations, shipping lanes, icebergs, drifting buoys or any other ' +
    "feature layer. Rows carry what each layer's card shows. " +
    'list_sea_layers describes the layers and their kinds.',
  inputSchema: {
    type: 'object',
    properties: {
      layers: {
        type: 'array',
        items: { type: 'string', enum: [...FINDABLE_LAYERS] },
        minItems: 1,
        maxItems: MAX_LAYERS,
        description: 'The layers to read, by id.',
      },
      area: AREA_SCHEMA,
      kinds: {
        type: 'array',
        items: { type: 'string', minLength: 1, maxLength: 40 },
        minItems: 1,
        maxItems: 20,
        description:
          "Keep only these kinds, as list_sea_layers gives each layer's.",
      },
      name: {
        type: 'string',
        minLength: 2,
        maxLength: 80,
        description:
          'Part of a feature\'s name, or of a military area\'s use ("firing").',
      },
      limit: LIMIT_SCHEMA,
    },
    required: ['layers'],
    additionalProperties: false,
  },
  requires: ['marine'],
  async run(args, { services, signal }) {
    const layers = [...new Set(args.layers)];
    checkKinds(args.kinds, layers);
    const area = args.area
      ? await resolveArea(args.area, { services, signal })
      : null;
    const from = area ? areaCenter(area) : null;
    const { features, answers } = await readSeaLayers(services, layers, {
      area,
      signal,
    });
    const wanted = plainName(args.name);
    const there = area
      ? features.filter((feature) => featureInArea(feature, area))
      : features;
    const matched = there.filter(
      (feature) =>
        (!args.kinds || args.kinds.includes(feature.kind)) &&
        (!wanted || calledBy(feature).includes(wanted)),
    );
    const rows = matched.map((feature) => ({
      layer: feature.layer,
      ...layerRow(feature, seaLayerById(feature.layer), from),
    }));
    const byLayer = breakdown(rows, 'layer');
    const sources = seaSources(answers, matched);
    const unheard = layers.filter((id) =>
      layerAnswers(answers, id).every((answer) => answer.error),
    );
    return {
      summary:
        sentenceCase(
          foundPhrase(rows.length, ['sea feature', 'sea features'], {
            answers,
            filters: filterPhrase(args),
            where: area ? ` in ${area.label}` : ' worldwide',
            read: there.length,
          }),
        ) +
        (rows.length && layers.length > 1
          ? breakdownPhrase(byLayer, 'layer')
          : '') +
        '.' +
        unknownSentence(unheard) +
        sourceCaveats(sources),
      data: {
        view: seaView(services, layers, { area }),
        ...capFound(from ? nearestFirst(rows) : rows, args.limit, answers),
        by_layer: byLayer,
        by_kind: breakdown(rows, 'kind'),
        sources,
      },
    };
  },
});

/** Every sea tool, in a stable order. */
export const seaTools = Object.freeze([
  findPorts,
  getChokepoints,
  findOffshoreInfrastructure,
  findWrecks,
  findUnderseaFeatures,
  getBuoyObservations,
  getTides,
  getSeaConditions,
  getNavigationalWarnings,
  getMarineHazards,
  findSeaFeatures,
  listSeaLayers,
]);
