/**
 * What a mariner is warned about: weather warnings, local notices and
 * navigational warnings in force, tropical cyclones, tsunami bulletins,
 * security incidents and spill responses.
 */

import { seaLayerById } from '../../layers/marine/catalog.js';
import { defineTool } from '../catalog.js';
import { AREA_SCHEMA, areaCenter, resolveArea } from '../area.js';
import {
  LIMIT_SCHEMA,
  MAX_LIMIT,
  breakdown,
  breakdownPhrase,
  isoTime,
} from '../results.js';
import { getCyclones } from './environment.js';
import {
  andList,
  capFound,
  featureInArea,
  filterPhrase,
  foundPhrase,
  kindGlossary,
  layerAnswers,
  layerDatasets,
  layerKinds,
  layerRow,
  nearestFirst,
  readSeaLayers,
  recordDetail,
  seaDataError,
  seaRow,
  seaSources,
  seaView,
  sentenceCase,
  sourceCaveats,
  unknownSentence,
} from './seaData.js';

const DAY_MS = 24 * 60 * 60_000;
const newestFirst = (features) =>
  [...features].sort((a, b) => (b.time ?? 0) - (a.time ?? 0));

// ── Navigational warnings ─────────────────────────────────────────────────

const WARNING_LAYERS = Object.freeze(['sea-nav-warnings']);
const WARNING_KINDS = Object.freeze(layerKinds(WARNING_LAYERS));

const WARNING_FIELDS = Object.freeze([
  ['series', 'series'],
  ['region', 'region'],
  ['issued', 'issued', 'time'],
  ['cancels', 'cancels', 'time'],
  ['charts', 'charts'],
  ['text', 'text'],
]);

/** How many of one warning's places its row lists. */
const MAX_PLACES = 12;

/**
 * Warnings, each as the list of features drawn for it. The app draws every
 * mark a warning names (a rig on station, a shoal of a survey) as a feature
 * of its own; they all carry the warning's number.
 */
function groupWarnings(features) {
  const warnings = new Map();
  for (const feature of features) {
    const number = feature.props?.number ?? feature.id;
    const places = warnings.get(number);
    if (places) places.push(feature);
    else warnings.set(number, [feature]);
  }
  return [...warnings.values()];
}

/**
 * One warning as a row, whatever it names: the row is the nearest of its
 * places to `from`, or its first. A warning with several lists them too,
 * each with the wording that is about it alone.
 */
function warningRow(features, from) {
  const places = features.map((feature) => ({
    feature,
    row: seaRow(feature, WARNING_FIELDS, from),
  }));
  if (from) places.sort((a, b) => a.row.distance_km - b.row.distance_km);
  const [{ feature: lead, row }] = places;
  return {
    ...row,
    name: lead.props?.number ?? row.name,
    ...(places.length > 1
      ? {
          places_total: places.length,
          places: places
            .slice(0, MAX_PLACES)
            .map(({ feature, row: place }) => ({
              lat: place.lat,
              lon: place.lon,
              ...(from ? { distance_km: place.distance_km } : {}),
              ...(place.shape ? { shape: place.shape } : {}),
              text: feature.props?.mark ?? place.text ?? null,
            })),
        }
      : {}),
  };
}

export const getNavigationalWarnings = defineTool({
  name: 'get_navigational_warnings',
  title: 'Navigational warnings',
  description:
    'NGA broadcast warnings to mariners now in force (NAVAREA IV and XII, ' +
    'HYDROLANT, HYDROPAC, HYDROARC), each with its number, when it was ' +
    'issued and when it cancels, its text, and the places it names when ' +
    'there are several. In an area (nearest first) or everywhere (newest ' +
    'first), optionally by kind.',
  inputSchema: {
    type: 'object',
    properties: {
      area: AREA_SCHEMA,
      kinds: {
        type: 'array',
        items: { type: 'string', enum: [...WARNING_KINDS] },
        minItems: 1,
        maxItems: WARNING_KINDS.length,
        description: `Keep only warnings of these kinds: ${kindGlossary(WARNING_LAYERS)}.`,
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
      WARNING_LAYERS,
      { area, signal },
    );
    const matched = newestFirst(
      features.filter(
        (feature) =>
          (!area || featureInArea(feature, area)) &&
          (!args.kinds || args.kinds.includes(feature.kind)),
      ),
    );
    const warnings = groupWarnings(matched);
    const rows = warnings.map((places) => warningRow(places, from));
    const byKind = breakdown(rows, 'kind');
    const sources = seaSources(
      answers,
      warnings.map(([first]) => first),
    );
    return {
      summary:
        sentenceCase(
          foundPhrase(rows.length, HAZARD_TYPES.navigational_warnings.noun, {
            answers,
            filters: filterPhrase(args),
            where: ` in force ${area ? `in ${area.label}` : 'worldwide'}`,
          }),
        ) +
        (rows.length ? breakdownPhrase(byKind, 'kind') : '') +
        '.' +
        sourceCaveats(sources),
      data: {
        view: seaView(services, WARNING_LAYERS, { area }),
        ...capFound(from ? nearestFirst(rows) : rows, args.limit, answers),
        by_kind: byKind,
        sources,
      },
    };
  },
});

// ── Everything a vessel is warned about, by type ──────────────────────────

/**
 * What `types` chooses between: each is one sea layer, answered as its own
 * list under the same name with the fields the layer's card shows. A new
 * kind of hazard is one line here once the layer catalog has its layer.
 *
 * - `logDays`: a log of what has happened, kept to the `days` asked for, and
 *   this many at most, as its source list holds no more. The other lists hold
 *   what is in force or under way now, whenever issued, and each tsunami
 *   warning center's latest bulletin, however long ago that was.
 * - `reach`: how a record meets an area when its own point does not say.
 *   `shapes` also counts the track, forecast cone and wind areas a storm's
 *   dataset draws for it; `ocean` lists every record, since a tsunami
 *   reaches coasts an ocean away from its earthquake. Either is read whole.
 * - `places`: one record can name many places, each a feature of its own
 *   (groupWarnings); the list has one row for it.
 */
const HAZARD_TYPES = Object.freeze({
  weather_warnings: {
    layer: 'sea-marine-warnings',
    noun: ['marine weather warning', 'marine weather warnings'],
  },
  local_notices: {
    layer: 'sea-local-notices',
    noun: ['local notice to mariners', 'local notices to mariners'],
  },
  navigational_warnings: {
    layer: 'sea-nav-warnings',
    noun: ['navigational warning', 'navigational warnings'],
    places: true,
  },
  tropical_cyclones: {
    layer: 'sea-cyclones',
    noun: ['tropical cyclone', 'tropical cyclones'],
    reach: 'shapes',
  },
  tsunami_bulletins: {
    layer: 'sea-tsunami',
    noun: ['latest tsunami bulletin', 'latest tsunami bulletins'],
    reach: 'ocean',
  },
  security_incidents: {
    layer: 'sea-security',
    noun: ['security incident', 'security incidents'],
    logDays: 365,
  },
  spill_responses: {
    layer: 'sea-spills',
    noun: ['spill response', 'spill responses'],
    logDays: 1095,
  },
});
const HAZARD_NAMES = Object.freeze(Object.keys(HAZARD_TYPES));
const DEFAULT_DAYS = 90;
const MAX_DAYS = Math.max(
  ...Object.values(HAZARD_TYPES).map((type) => type.logDays ?? 0),
);
/** Seven lists make one answer, so each is short unless `limit` says. */
const DEFAULT_ROWS = 5;
/** A list's first records also get their detail: a warning's own words. */
const DETAILED_ROWS = 3;
/** Tsunami bulletin kinds that tell people to act, most urgent first. */
const TSUNAMI_ALERTS = Object.freeze(['warning', 'advisory', 'watch']);
/**
 * A center renews an alert within the hour and ends it with a message of its
 * own, so a bulletin older than this is about a tsunami that has passed.
 */
const TSUNAMI_ALERT_MS = DAY_MS;

/** How far back a log goes for a question about the last `days`. */
const daysBack = (type, days) => Math.min(days, HAZARD_TYPES[type].logDays);

/**
 * A layer's records, each with the shapes its dataset draws for it. A storm
 * comes as its center plus a track, a forecast cone and wind areas, each a
 * feature whose id is the storm's and a suffix: they say where the storm
 * reaches and are not hazards of their own.
 */
function recordsWithShapes(features) {
  const records = new Map(
    features.map((feature) => [feature.id, { feature, shapes: [] }]),
  );
  for (const feature of features) {
    const cut = feature.id.lastIndexOf(':');
    const owner = cut > 0 ? records.get(feature.id.slice(0, cut)) : null;
    if (!owner || !feature.geometry) continue;
    owner.shapes.push(feature);
    records.delete(feature.id);
  }
  return [...records.values()];
}

/**
 * One type's records that meet the area and the window, newest first. Each
 * is the features that stand for it: one, or a warning's places.
 */
function hazardsOfType(type, features, { area, days, now }) {
  const { layer, reach, logDays, places } = HAZARD_TYPES[type];
  const since = logDays ? now - daysBack(type, days) * DAY_MS : -Infinity;
  const mine = features.filter((feature) => feature.layer === layer);
  const records =
    reach === 'shapes'
      ? recordsWithShapes(mine)
      : mine.map((feature) => ({ feature, shapes: [] }));
  const found = newestFirst(
    records
      .filter(
        ({ feature, shapes }) =>
          (feature.time == null || feature.time >= since) &&
          (!area ||
            reach === 'ocean' ||
            [feature, ...shapes].some((part) => featureInArea(part, area))),
      )
      .map(({ feature }) => feature),
  );
  return places ? groupWarnings(found) : found.map((feature) => [feature]);
}

/** One type's list: its records as rows, the first few with their detail. */
async function hazardRows(services, type, records, { from, signal }) {
  const { layer: layerId, reach, places } = HAZARD_TYPES[type];
  const layer = seaLayerById(layerId);
  const listed = records.map((features) => ({
    feature: features[0],
    row: places
      ? warningRow(features, from)
      : layerRow(features[0], layer, from),
  }));
  // A tsunami bulletin's distance says nothing about who it is for.
  if (from && reach !== 'ocean')
    listed.sort((a, b) => a.row.distance_km - b.row.distance_km);
  return Promise.all(
    listed.map(async ({ feature, row }, index) =>
      index < DETAILED_ROWS
        ? { ...row, ...(await recordDetail(services, layer, feature, signal)) }
        : row,
    ),
  );
}

/**
 * How many of each type there are: what is in force now, then the logs, each
 * with how far back it was looked through. A list whose source did not answer
 * is named as unknown rather than counted.
 */
function hazardSentence(wanted, { counts, answersOf, days, where }) {
  const known = wanted.filter((type) =>
    answersOf(type).some((answer) => !answer.error),
  );
  const phrase = (type) =>
    foundPhrase(counts[wanted.indexOf(type)], HAZARD_TYPES[type].noun, {
      answers: answersOf(type),
    });
  const current = known.filter((type) => !HAZARD_TYPES[type].logDays);
  const logs = known.filter((type) => HAZARD_TYPES[type].logDays);
  const clauses = current.length ? [andList(current.map(phrase))] : [];
  for (const back of new Set(logs.map((type) => daysBack(type, days))))
    clauses.push(
      `in the last ${back === 1 ? 'day' : `${back} days`}, ` +
        andList(
          logs.filter((type) => daysBack(type, days) === back).map(phrase),
        ),
    );
  const [first, ...others] = clauses;
  const unknown = wanted.filter((type) => !known.includes(type));
  return (
    sentenceCase([`${first}${where}`, ...others].join('; ')) +
    '.' +
    unknownSentence(unknown.map((type) => HAZARD_TYPES[type].noun[1]))
  );
}

export const getMarineHazards = defineTool({
  name: 'get_marine_hazards',
  title: 'Marine hazards',
  description:
    'What a vessel is warned about, each type as its own list: marine ' +
    'weather warnings (NWS) and Coast Guard local notices in force in US ' +
    'waters, NGA navigational warnings, tropical cyclones (GDACS, listed ' +
    "where the track or forecast cone reaches), each US tsunami center's " +
    'latest bulletin (whatever the area), and the security incidents (UKMTO) ' +
    'and spill responses (NOAA) of the last days. In an area (nearest ' +
    'first) or worldwide (newest first).',
  inputSchema: {
    type: 'object',
    properties: {
      area: AREA_SCHEMA,
      types: {
        type: 'array',
        items: { type: 'string', enum: [...HAZARD_NAMES] },
        minItems: 1,
        maxItems: HAZARD_NAMES.length,
        description: 'Which lists to report (default: all of them).',
      },
      days: {
        type: 'integer',
        minimum: 1,
        maximum: MAX_DAYS,
        description:
          `How many days back the security and spill lists look (default ${DEFAULT_DAYS}); ` +
          `the security log holds ${HAZARD_TYPES.security_incidents.logDays}. ` +
          'The other lists are as of now.',
      },
      limit: {
        ...LIMIT_SCHEMA,
        description: `Most rows in each list (default ${DEFAULT_ROWS}, at most ${MAX_LIMIT}).`,
      },
    },
    additionalProperties: false,
  },
  requires: ['marine'],
  async run(args, { services, signal }) {
    const area = args.area
      ? await resolveArea(args.area, { services, signal })
      : null;
    const from = area ? areaCenter(area) : null;
    const days = args.days ?? DEFAULT_DAYS;
    const now = services.clock?.now() ?? Date.now();
    const wanted = HAZARD_NAMES.filter(
      (type) => !args.types || args.types.includes(type),
    );
    const layersOf = (types) => types.map((type) => HAZARD_TYPES[type].layer);
    const layers = layersOf(wanted);
    // One list failing, or slow, must not cost the others.
    const optional = wanted.length > 1;
    const [local, whole] = await Promise.all([
      readSeaLayers(
        services,
        layersOf(wanted.filter((type) => !HAZARD_TYPES[type].reach)),
        { area, signal, optional },
      ),
      readSeaLayers(
        services,
        layersOf(wanted.filter((type) => HAZARD_TYPES[type].reach)),
        { signal, optional },
      ),
    ]);
    const order = layerDatasets(layers);
    const answers = [...local.answers, ...whole.answers].sort(
      (a, b) => order.indexOf(a.dataset) - order.indexOf(b.dataset),
    );
    if (answers.every((answer) => answer.error)) throw seaDataError(answers);
    const features = [...local.features, ...whole.features];
    const found = wanted.map((type) =>
      hazardsOfType(type, features, { area, days, now }),
    );
    const rowsOf = Object.fromEntries(
      await Promise.all(
        wanted.map(async (type, index) => [
          type,
          await hazardRows(services, type, found[index], { from, signal }),
        ]),
      ),
    );
    const answersOf = (type) => layerAnswers(answers, HAZARD_TYPES[type].layer);
    const alert = TSUNAMI_ALERTS.flatMap((kind) =>
      (rowsOf.tsunami_bulletins ?? []).filter(
        (row) =>
          row.kind === kind &&
          (!row.time || now - Date.parse(row.time) < TSUNAMI_ALERT_MS),
      ),
    )[0];
    const sources = seaSources(
      answers,
      found.flat().map(([first]) => first),
    );
    return {
      summary:
        hazardSentence(wanted, {
          counts: wanted.map((type) => rowsOf[type].length),
          answersOf,
          days,
          where: area ? ` for ${area.label}` : ' worldwide',
        }) +
        (alert ? ` Tsunami ${alert.kind} in effect: ${alert.name}.` : '') +
        sourceCaveats(sources),
      data: {
        view: seaView(services, layers, { area }),
        ...Object.fromEntries(
          wanted.map((type) => [
            type,
            {
              ...(HAZARD_TYPES[type].logDays
                ? { since: isoTime(now - daysBack(type, days) * DAY_MS) }
                : {}),
              ...capFound(
                rowsOf[type],
                args.limit ?? DEFAULT_ROWS,
                answersOf(type),
              ),
            },
          ]),
        ),
        sources,
      },
    };
  },
});

// ── Cyclones in the US centers' basins ────────────────────────────────────

/**
 * Core's cyclone tool as the sea edition offers it. Its centers watch three
 * basins, so an assistant asked about any other water has to be told that
 * none there is not none at all, and which tool covers it.
 */
export const getUsCyclones = defineTool({
  ...getCyclones,
  description:
    'Active tropical cyclones of the Atlantic and of the eastern and central ' +
    'North Pacific, with the latest advisory of the NOAA National Hurricane ' +
    'Center and Central Pacific Hurricane Center, optionally limited to an ' +
    'area. For any other basin, or all of them at once, use ' +
    'get_marine_hazards with types ["tropical_cyclones"].',
  async run(args, context) {
    const answer = await getCyclones.run(args, context);
    return {
      ...answer,
      summary:
        `${answer.summary} This covers only the Atlantic and the eastern and ` +
        'central North Pacific; get_marine_hazards covers every basin.',
    };
  },
});
