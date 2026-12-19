/**
 * What stands on and lies under the sea: offshore platforms, wind farms,
 * seabed pipelines and cables, wrecks, and the named shapes of the seafloor.
 */

import { seaLayerById } from '../../layers/marine/catalog.js';
import { defineTool } from '../catalog.js';
import { AREA_SCHEMA, areaCenter, resolveArea } from '../area.js';
import { LIMIT_SCHEMA, breakdown, breakdownPhrase } from '../results.js';
import {
  capFound,
  featureInArea,
  filterPhrase,
  foundCount,
  foundPhrase,
  kindGlossary,
  layerAnswers,
  layerKinds,
  layerSpanLimit,
  nearestFirst,
  plainName,
  readSeaLayers,
  seaRow,
  seaSources,
  seaView,
  sentenceCase,
  sourceCaveats,
} from './seaData.js';

/**
 * What `kinds` chooses between: each is one sea layer, read from every
 * dataset the layer catalog gives it. A structure two of a layer's registers
 * record is listed once, by the catalog's merge rule.
 */
const OFFSHORE_KINDS = Object.freeze({
  platforms: {
    layer: 'sea-platforms',
    noun: ['platform or rig', 'platforms and rigs'],
  },
  wind: {
    layer: 'sea-wind-farms',
    noun: ['wind farm, lease or turbine', 'wind farms, leases and turbines'],
  },
  pipelines: { layer: 'sea-pipelines', noun: ['pipeline', 'pipelines'] },
  cables: {
    layer: 'sea-seabed-cables',
    noun: ['power or telecom cable', 'power and telecom cables'],
  },
});

/** Every field the four layers' records carry; a row has the ones it has. */
const OFFSHORE_FIELDS = Object.freeze([
  ['country', 'country'],
  ['status', 'status'],
  ['operator', 'operator'],
  ['structure', 'structure'],
  ['function', 'function'],
  ['product', 'product'],
  ['field', 'field'],
  ['system', 'system'],
  ['medium', 'carries'],
  ['capacityMw', 'capacity_mw'],
  ['turbines', 'turbines'],
  ['foundation', 'foundation'],
  ['voltageKv', 'voltage_kv'],
  ['diameterIn', 'diameter_in'],
  ['lengthKm', 'length_km'],
  ['waterDepth', 'water_depth_m'],
  ['coastKm', 'distance_to_coast_km'],
  ['from', 'from'],
  ['to', 'to'],
  ['lease', 'lease'],
  ['state', 'state'],
  ['since', 'since_year'],
  ['removed', 'removed_year'],
  ['mmsi', 'mmsi'],
  ['reported', 'position_reported', 'time'],
  ['note', 'note'],
]);

export const findOffshoreInfrastructure = defineTool({
  name: 'find_offshore_infrastructure',
  title: 'Offshore infrastructure',
  description:
    'Offshore platforms, drilling rigs and subsea installations, wind farms ' +
    'and turbines, seabed pipelines, and power and telecom cables in an ' +
    'area, nearest first, with the operator, status and country their ' +
    'registers record. group_by counts every match, not just the rows ' +
    'returned. For the world telecom cable systems use find_submarine_cables.',
  inputSchema: {
    type: 'object',
    properties: {
      area: AREA_SCHEMA,
      kinds: {
        type: 'array',
        items: { type: 'string', enum: Object.keys(OFFSHORE_KINDS) },
        minItems: 1,
        maxItems: Object.keys(OFFSHORE_KINDS).length,
        description: 'What to look for (default: all of them).',
      },
      group_by: {
        type: 'string',
        enum: ['operator', 'country', 'status'],
        description: 'Count every match by this field.',
      },
      limit: LIMIT_SCHEMA,
    },
    required: ['area'],
    additionalProperties: false,
  },
  requires: ['marine'],
  async run(args, { services, signal }) {
    const area = await resolveArea(args.area, { services, signal });
    const from = areaCenter(area);
    const wanted = Object.keys(OFFSHORE_KINDS).filter(
      (kind) => !args.kinds || args.kinds.includes(kind),
    );
    const layers = wanted.map((kind) => OFFSHORE_KINDS[kind].layer);
    const { features, answers } = await readSeaLayers(services, layers, {
      area,
      signal,
    });
    const matched = features.filter((feature) => featureInArea(feature, area));
    const rows = nearestFirst(
      matched.map((feature) => ({
        category: wanted[layers.indexOf(feature.layer)],
        ...seaRow(feature, OFFSHORE_FIELDS, from),
      })),
    );
    const lists = wanted.map((kind) => ({
      kind,
      noun: OFFSHORE_KINDS[kind].noun,
      count: rows.filter((row) => row.category === kind).length,
      answers: layerAnswers(answers, OFFSHORE_KINDS[kind].layer),
    }));
    const groups = args.group_by ? breakdown(rows, args.group_by) : null;
    const sources = seaSources(answers, matched);
    return {
      summary:
        // Semicolons, as one of the nouns has commas of its own.
        sentenceCase(
          lists
            .map((list) => foundPhrase(list.count, list.noun, list))
            .join('; '),
        ) +
        ` in ${area.label}` +
        (groups ? breakdownPhrase(groups, args.group_by) : '') +
        '.' +
        sourceCaveats(sources),
      data: {
        view: seaView(services, layers, { area }),
        ...capFound(rows, args.limit, answers),
        counts: Object.fromEntries(
          lists.map((list) => [
            list.kind,
            foundCount(list.count, list.answers),
          ]),
        ),
        ...(groups ? { breakdown: groups } : {}),
        sources,
      },
    };
  },
});

const WRECK_LAYERS = Object.freeze(['sea-wrecks']);
const WRECK_KINDS = Object.freeze(layerKinds(WRECK_LAYERS));
/** An area every wreck source is sure to answer for, which the tool says up front. */
const WRECK_SPAN_DEG = layerSpanLimit(seaLayerById(WRECK_LAYERS[0]));

const WRECK_FIELDS = Object.freeze([
  ['category', 'category'],
  ['what', 'what'],
  ['vessel', 'vessel_type'],
  ['flag', 'flag'],
  ['country', 'country'],
  ['sunk', 'sunk'],
  ['depth', 'depth_over_wreck_m'],
  ['waterDepth', 'water_depth_m'],
  ['lengthM', 'length_m'],
  ['tonnage', 'tonnage'],
  ['cargo', 'cargo'],
  ['state', 'state'],
  ['surveyed', 'survey_status'],
  ['protection', 'protection'],
  ['story', 'history'],
  ['note', 'note'],
  ['reported', 'reported'],
  ['coastKm', 'distance_to_coast_km'],
]);

export const findWrecks = defineTool({
  name: 'find_wrecks',
  title: 'Wrecks and seabed hazards',
  description:
    'Charted wrecks (UK Hydrographic Office, worldwide), protected heritage ' +
    'wrecks and dumped munitions (EMODnet, European seas) in an area, ' +
    'nearest first: vessel type, flag, year sunk, depth, length and cargo ' +
    'where recorded. Where more are charted than one answer holds, the ' +
    'summary says "at least": ask for a smaller area.' +
    (WRECK_SPAN_DEG
      ? ` Charted wrecks are left out of an area much wider than ${WRECK_SPAN_DEG} degrees.`
      : ''),
  inputSchema: {
    type: 'object',
    properties: {
      area: AREA_SCHEMA,
      kinds: {
        type: 'array',
        items: { type: 'string', enum: [...WRECK_KINDS] },
        minItems: 1,
        maxItems: WRECK_KINDS.length,
        description: `Keep only these kinds: ${kindGlossary(WRECK_LAYERS)}.`,
      },
      name: {
        type: 'string',
        minLength: 2,
        maxLength: 80,
        description: "Part of a wreck's name.",
      },
      limit: LIMIT_SCHEMA,
    },
    required: ['area'],
    additionalProperties: false,
  },
  requires: ['marine'],
  async run(args, { services, signal }) {
    const area = await resolveArea(args.area, { services, signal });
    const from = areaCenter(area);
    const { features, answers } = await readSeaLayers(services, WRECK_LAYERS, {
      area,
      signal,
    });
    const wanted = plainName(args.name);
    const there = features.filter((feature) => featureInArea(feature, area));
    const matched = there.filter(
      (feature) =>
        (!args.kinds || args.kinds.includes(feature.kind)) &&
        (!wanted || plainName(feature.name).includes(wanted)),
    );
    const rows = nearestFirst(
      matched.map((feature) => seaRow(feature, WRECK_FIELDS, from)),
    );
    const byKind = breakdown(rows, 'kind');
    const sources = seaSources(answers, matched);
    return {
      summary:
        sentenceCase(
          foundPhrase(
            rows.length,
            ['wreck or seabed hazard', 'wrecks and seabed hazards'],
            {
              answers,
              filters: filterPhrase(args),
              where: ` in ${area.label}`,
              read: there.length,
            },
          ),
        ) +
        (rows.length ? breakdownPhrase(byKind, 'kind') : '') +
        '.' +
        sourceCaveats(sources),
      data: {
        view: seaView(services, WRECK_LAYERS, { area }),
        ...capFound(rows, args.limit, answers),
        by_kind: byKind,
        sources,
      },
    };
  },
});

const SEAFLOOR_LAYERS = Object.freeze(['sea-seafloor']);
const SEAFLOOR_KINDS = Object.freeze(layerKinds(SEAFLOOR_LAYERS));

const SEAFLOOR_FIELDS = Object.freeze([
  ['feature', 'feature_type'],
  ['minDepth', 'min_depth_m'],
  ['maxDepth', 'max_depth_m'],
  ['relief', 'relief_m'],
  ['size', 'size'],
  ['discovered', 'discovered_year'],
  ['named', 'named_year'],
  ['history', 'history'],
]);

const depthOf = (row) => row.max_depth_m ?? row.min_depth_m ?? -1;

export const findUnderseaFeatures = defineTool({
  name: 'find_undersea_features',
  title: 'Undersea features',
  description:
    'Named seafloor features from the GEBCO Gazetteer (seamounts, trenches, ' +
    'ridges, canyons, basins, plateaus) with their shallowest and deepest ' +
    'points where the gazetteer records them: by area (nearest first), by ' +
    'name, by kind, or all of them deepest first.',
  inputSchema: {
    type: 'object',
    properties: {
      area: AREA_SCHEMA,
      name: {
        type: 'string',
        minLength: 2,
        maxLength: 80,
        description:
          'Part of a feature name, such as "Challenger" or "Mariana".',
      },
      kinds: {
        type: 'array',
        items: { type: 'string', enum: [...SEAFLOOR_KINDS] },
        minItems: 1,
        maxItems: SEAFLOOR_KINDS.length,
        description: `Keep only these families: ${kindGlossary(SEAFLOOR_LAYERS)}.`,
      },
      limit: LIMIT_SCHEMA,
    },
    additionalProperties: false,
  },
  requires: ['marine'],
  async run(args, { services, signal }) {
    const area = args.area
      ? await resolveArea(args.area, { services, signal })
      : null;
    const from = area ? areaCenter(area) : null;
    const { features, answers } = await readSeaLayers(
      services,
      SEAFLOOR_LAYERS,
      { area, signal },
    );
    const wanted = plainName(args.name);
    const matched = features.filter(
      (feature) =>
        (!area || featureInArea(feature, area)) &&
        (!args.kinds || args.kinds.includes(feature.kind)) &&
        (!wanted || plainName(feature.name).includes(wanted)),
    );
    const rows = matched.map((feature) =>
      seaRow(feature, SEAFLOOR_FIELDS, from),
    );
    const ordered = from
      ? nearestFirst(rows)
      : rows.sort(
          (a, b) =>
            depthOf(b) - depthOf(a) ||
            String(a.name).localeCompare(String(b.name)),
        );
    const deepest = [...ordered].sort((a, b) => depthOf(b) - depthOf(a))[0];
    const sources = seaSources(answers, matched);
    return {
      summary:
        foundPhrase(
          ordered.length,
          ['named undersea feature', 'named undersea features'],
          {
            answers,
            filters: filterPhrase(args),
            where: area ? ` in ${area.label}` : '',
          },
        ) +
        (deepest && depthOf(deepest) > 0
          ? `; deepest on record ${deepest.name} (${depthOf(deepest)} m).`
          : '.') +
        sourceCaveats(sources),
      data: {
        view: seaView(
          services,
          SEAFLOOR_LAYERS,
          area
            ? { area }
            : ordered.length === 1
              ? { point: ordered[0], altitudeM: 1_000_000 }
              : {},
        ),
        ...capFound(ordered, args.limit, answers),
        sources,
      },
    };
  },
});
