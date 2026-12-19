/**
 * Ports and the straits trade passes through: the NGA World Port Index
 * joined to IMF PortWatch's ship counts, and PortWatch's chokepoints.
 */

import { defineTool, ToolError } from '../catalog.js';
import { AREA_SCHEMA, areaCenter, distanceKm, resolveArea } from '../area.js';
import { LIMIT_SCHEMA, MAX_LIMIT, capRows, countNoun } from '../results.js';
import {
  capFound,
  featureInArea,
  filterPhrase,
  foundPhrase,
  nearestFirst,
  plainName,
  readSeaDatasets,
  seaFields,
  seaRow,
  seaSources,
  seaView,
  sentenceCase,
  sourceCaveats,
} from './seaData.js';

// Each dataset has its own part in a port's record, so the two are named
// here rather than read off a layer.
const PORT_INDEX = 'nga-wpi';
const PORT_TRAFFIC = 'portwatch-ports';
const PORT_LAYERS = Object.freeze(['sea-ports', 'sea-port-traffic']);

/** World Port Index harbor sizes, smallest first, by the kind the index draws. */
const HARBOR_SIZES = Object.freeze({
  verysmall: 'very_small',
  small: 'small',
  medium: 'medium',
  large: 'large',
});
const SIZE_ORDER = Object.freeze(Object.values(HARBOR_SIZES));

/** What both sources say of a port; the index's word wins. */
const PLACE_FIELDS = Object.freeze([
  ['country', 'country'],
  ['locode', 'locode'],
]);
const INDEX_FIELDS = Object.freeze([
  ['waterBody', 'water_body'],
  ['harborType', 'harbor_type'],
  ['harborUse', 'harbor_use'],
  ['shelter', 'shelter'],
  ['channelDepth', 'channel_depth_m'],
  ['anchorageDepth', 'anchorage_depth_m'],
  ['cargoPierDepth', 'cargo_pier_depth_m'],
  ['oilTerminalDepth', 'oil_terminal_depth_m'],
  ['tidalRange', 'tidal_range_m'],
  ['maxVesselLength', 'max_vessel_length_m'],
  ['maxVesselDraft', 'max_vessel_draft_m'],
  ['facilities', 'facilities'],
  ['pilotage', 'pilotage_compulsory'],
  ['tugs', 'tugs'],
  ['repairs', 'repairs'],
  ['fuel', 'fuel_oil'],
]);
/**
 * PortWatch's yearly calls, by ship type. It counts these five types of cargo
 * ship and no other vessels, so its total is of cargo ships.
 */
const CALL_FIELDS = Object.freeze([
  ['vessels', 'total'],
  ['container', 'container'],
  ['dryBulk', 'dry_bulk'],
  ['generalCargo', 'general_cargo'],
  ['roro', 'roro'],
  ['tanker', 'tanker'],
]);
const TRADE_FIELDS = Object.freeze([
  ['topIndustry', 'top_industry'],
  ['secondIndustry', 'second_industry'],
  ['importShare', 'national_import_share_pct'],
  ['exportShare', 'national_export_share_pct'],
]);

/** Two records of one name this close are one port; farther apart, two. */
const SAME_PORT_KM = 30;

const locodeKey = (feature) =>
  String(feature.props?.locode ?? '')
    .replace(/[^0-9a-z]/gi, '')
    .toUpperCase();

/** Traffic records by UN/LOCODE and by plain name, to join to the index. */
function trafficLookup(traffic) {
  const byCode = new Map();
  const byName = new Map();
  for (const record of traffic) {
    const code = locodeKey(record);
    if (code && !byCode.has(code)) byCode.set(code, record);
    const name = plainName(record.name);
    byName.set(name, [...(byName.get(name) ?? []), record]);
  }
  return { byCode, byName };
}

/**
 * The traffic record for an indexed port: the one with its UN/LOCODE, else
 * one of the same name nearby. `taken` holds the records already joined, as
 * each belongs to one port.
 */
function trafficFor(port, { byCode, byName }, taken) {
  const coded = byCode.get(locodeKey(port));
  if (coded && !taken.has(coded.id)) return coded;
  return (
    (byName.get(plainName(port.name)) ?? []).find(
      (record) =>
        !taken.has(record.id) && distanceKm(record, port) <= SAME_PORT_KM,
    ) ?? null
  );
}

/** One port from its index record, its traffic record, or both. */
function portRow(index, traffic, from) {
  const size = HARBOR_SIZES[index?.kind];
  const calls = traffic ? seaFields(traffic, CALL_FIELDS) : {};
  return {
    // The index places the port; its own fields and links follow below.
    ...seaRow({ ...(index ?? traffic), source: null, url: null }, [], from),
    kind: 'port',
    ...(traffic ? seaFields(traffic, PLACE_FIELDS) : {}),
    ...(index ? seaFields(index, PLACE_FIELDS) : {}),
    ...(size ? { harbor_size: size } : {}),
    ...(index ? seaFields(index, INDEX_FIELDS) : {}),
    ...(traffic ? { traffic: traffic.kind } : {}),
    ...(Object.keys(calls).length ? { cargo_ship_calls_per_year: calls } : {}),
    ...(traffic ? seaFields(traffic, TRADE_FIELDS) : {}),
    source: [index, traffic]
      .filter(Boolean)
      .map((feature) => feature.source)
      .join(' + '),
    ...(index?.url ? { url: index.url } : {}),
    ...(traffic?.url ? { traffic_url: traffic.url } : {}),
  };
}

const callsOf = (row) => row.cargo_ship_calls_per_year?.total ?? -1;
const sizeRank = (row) => SIZE_ORDER.indexOf(row.harbor_size);

export const findPorts = defineTool({
  name: 'find_ports',
  title: 'Ports',
  description:
    'Ports in an area, by name or UN/LOCODE, or the busiest in the world: ' +
    'the NGA World Port Index record (harbor size and type, depths, ' +
    "largest vessel, facilities) joined to IMF PortWatch's yearly cargo " +
    'ship calls by ship type (container, dry bulk, general cargo, ro-ro, ' +
    'tanker). Nearest first in an area, otherwise busiest first.',
  inputSchema: {
    type: 'object',
    properties: {
      area: AREA_SCHEMA,
      name: {
        type: 'string',
        minLength: 2,
        maxLength: 80,
        description:
          'Part of a port name, or a UN/LOCODE such as "NLRTM" or "SG SIN".',
      },
      min_harbor_size: {
        type: 'string',
        enum: [...SIZE_ORDER],
        description:
          'Keep ports the World Port Index sizes at least this large; ports ' +
          'it does not size are left out.',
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
    const { features, answers } = await readSeaDatasets(
      services,
      [PORT_INDEX, PORT_TRAFFIC],
      { area, signal },
    );
    const wanted = plainName(args.name);
    const wantedCode = wanted.replace(/ /g, '').toUpperCase();
    const matched = features.filter(
      (feature) =>
        (!area || featureInArea(feature, area)) &&
        (!wanted ||
          plainName(feature.name).includes(wanted) ||
          locodeKey(feature) === wantedCode),
    );
    const traffic = matched.filter((f) => f.dataset === PORT_TRAFFIC);
    const lookup = trafficLookup(traffic);
    const taken = new Set();
    const rows = matched
      .filter((feature) => feature.dataset === PORT_INDEX)
      .map((port) => {
        const joined = trafficFor(port, lookup, taken);
        if (joined) taken.add(joined.id);
        return portRow(port, joined, from);
      });
    // A port PortWatch counts and the index does not list stands on its own.
    for (const port of traffic)
      if (!taken.has(port.id)) rows.push(portRow(null, port, from));
    const minimum = SIZE_ORDER.indexOf(args.min_harbor_size);
    const kept = rows.filter((row) => sizeRank(row) >= minimum);
    const ordered = from
      ? nearestFirst(kept)
      : kept.sort(
          (a, b) =>
            callsOf(b) - callsOf(a) ||
            sizeRank(b) - sizeRank(a) ||
            String(a.name).localeCompare(String(b.name)),
        );
    const sources = seaSources(answers, matched);
    const busiest = [...ordered].sort((a, b) => callsOf(b) - callsOf(a))[0];
    const where =
      (area ? ` in ${area.label}` : args.name ? '' : ' worldwide') +
      (args.min_harbor_size
        ? ` with a ${args.min_harbor_size.replace('_', ' ')} or larger harbor`
        : '');
    return {
      summary:
        sentenceCase(
          foundPhrase(ordered.length, ['port', 'ports'], {
            answers,
            filters: filterPhrase(args),
            where,
          }),
        ) +
        (busiest && callsOf(busiest) > 0
          ? `; busiest ${busiest.name} (${callsOf(busiest)} cargo ship calls a year).`
          : '.') +
        sourceCaveats(sources),
      data: {
        view: seaView(services, PORT_LAYERS, { area }),
        ...capFound(ordered, args.limit, answers),
        sources,
      },
    };
  },
});

const CHOKEPOINTS = 'portwatch-chokepoints';
const DISRUPTIONS = 'portwatch-disruptions';
const CHOKEPOINT_LAYERS = Object.freeze(['sea-chokepoints']);
/** One chokepoint is framed from about this high: the strait and its approaches. */
const STRAIT_ALTITUDE_M = 1_500_000;
/** Most disruption events one answer lists. */
const MAX_DISRUPTIONS = 12;

const CHOKEPOINT_FIELDS = Object.freeze([
  ['day', 'day'],
  ['transits', 'transits'],
  ['weekAverage', 'week_average'],
  ['change', 'change_pct'],
  ['tanker', 'tanker'],
  ['container', 'container'],
  ['dryBulk', 'dry_bulk'],
  ['yearVessels', 'transits_per_year'],
  ['topIndustry', 'top_industry'],
]);
const DISRUPTION_FIELDS = Object.freeze([
  ['type', 'event'],
  ['alert', 'alert'],
  ['severity', 'severity'],
  ['country', 'country'],
  ['portsAffected', 'ports_affected'],
  ['from', 'from', 'time'],
  ['to', 'to', 'time'],
]);

const transitsOf = (row) => row.transits ?? -1;

/** One chokepoint's latest day against the week before it, as a sentence. */
function chokepointSentence(row) {
  if (row.transits == null) return `${row.name}: no transit count.`;
  const change = !Number.isFinite(row.change_pct)
    ? ''
    : row.change_pct === 0
      ? ', level with the week before'
      : `, ${Math.abs(row.change_pct)}% ${row.change_pct < 0 ? 'below' : 'above'} the week before`;
  return `${row.name}: ${countNoun(row.transits, 'cargo ship')} on ${row.day}${change}.`;
}

function chokepointSummary(rows) {
  if (rows.length === 1) return chokepointSentence(rows[0]);
  const top = rows
    .filter((row) => row.transits != null)
    .slice(0, 3)
    .map((row) => `${row.name} (${row.transits})`);
  return (
    countNoun(rows.length, 'chokepoint') +
    (top.length
      ? `; most cargo ships on the latest day counted: ${top.join(', ')}.`
      : '.')
  );
}

export const getChokepoints = defineTool({
  name: 'get_chokepoints',
  title: 'Maritime chokepoints',
  description:
    'The maritime chokepoints IMF PortWatch counts (Suez, Panama, Hormuz, ' +
    'Malacca, Gibraltar and more), busiest first: cargo ships through on ' +
    "the latest day, the week's average and the change from it, by ship " +
    'type. Also lists recent events that disrupted ports, newest first.',
  inputSchema: {
    type: 'object',
    properties: {
      name: {
        type: 'string',
        minLength: 2,
        maxLength: 80,
        description: 'Part of a chokepoint name, such as "Suez" or "Malacca".',
      },
      limit: {
        type: 'integer',
        minimum: 1,
        maximum: MAX_LIMIT,
        description: 'Most chokepoints to return (default: all of them).',
      },
    },
    additionalProperties: false,
  },
  requires: ['marine'],
  async run(args, { services, signal }) {
    const [counted, disrupted] = await Promise.all([
      readSeaDatasets(services, [CHOKEPOINTS], { signal }),
      // Disruptions only add to an answer about chokepoints.
      readSeaDatasets(services, [DISRUPTIONS], { signal, optional: true }),
    ]);
    const wanted = plainName(args.name);
    const points = counted.features.filter(
      (feature) => !wanted || plainName(feature.name).includes(wanted),
    );
    if (wanted && !points.length)
      throw new ToolError(
        'invalid_arguments',
        `No chokepoint matches "${args.name}"; leave name out to list them all`,
      );
    const events = [...disrupted.features].sort(
      (a, b) => (b.time ?? 0) - (a.time ?? 0),
    );
    const rows = points
      .map((feature) => seaRow(feature, CHOKEPOINT_FIELDS))
      .sort(
        (a, b) =>
          transitsOf(b) - transitsOf(a) ||
          String(a.name).localeCompare(String(b.name)),
      );
    const sources = seaSources(
      [...counted.answers, ...disrupted.answers],
      [...points, ...events],
    );
    return {
      summary:
        chokepointSummary(rows) +
        (events.length
          ? ` ${countNoun(events.length, 'recent port disruption event')} on record.`
          : '') +
        sourceCaveats(sources),
      data: {
        view: seaView(
          services,
          CHOKEPOINT_LAYERS,
          rows.length === 1
            ? { point: rows[0], altitudeM: STRAIT_ALTITUDE_M }
            : {},
        ),
        ...capRows(rows, args.limit ?? MAX_LIMIT),
        disruptions: capFound(
          events.map((feature) => seaRow(feature, DISRUPTION_FIELDS)),
          MAX_DISRUPTIONS,
          disrupted.answers,
        ),
        sources,
      },
    };
  },
});
