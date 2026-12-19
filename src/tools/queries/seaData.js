/**
 * What the sea tools share: reading `/api/marine` datasets through the
 * `marine` service, matching their features to an area, and writing rows.
 *
 * A tool names sea layers and the layer catalog
 * (src/layers/marine/catalog.js) says the rest: each layer's datasets, how
 * their repeats merge and which fields a record's card shows. Which areas a
 * dataset answers for is the server's to say, so every dataset is asked and
 * one that refuses is named in the answer. A dataset or a layer added to the
 * catalog therefore reaches the tools that read it with no change here.
 */

import { seaLayerById } from '../../layers/marine/catalog.js';
import {
  areaContains,
  distanceKm,
  lineTouchesArea,
  polygonsTouchArea,
} from '../area.js';
import { ToolError } from '../catalog.js';
import { capRows, countNoun, isoTime } from '../results.js';
import { suggestView } from '../views.js';

const round = (value, digits) => Number(value.toFixed(digits));

/**
 * How long a read waits whose answer only adds to what the tool can say
 * without it, so one slow source does not hold the others back.
 */
const OPTIONAL_READ_MS = 8_000;
/**
 * How long any other read waits. The clients that ask give a tool about a
 * minute, and what the other sources said is worth having without the last.
 */
const READ_MS = 30_000;
/**
 * The app serves a copy it holds while it fetches a newer one. A copy older
 * than this is said to be one.
 */
const OLD_COPY_MS = 3 * 60 * 60_000;

/** The datasets behind sea layers, in catalog order, each once. */
export function layerDatasets(layerIds) {
  return [
    ...new Set(layerIds.flatMap((id) => seaLayerById(id)?.datasets ?? [])),
  ];
}

/** The kinds sea layers draw, in catalog order, each once: a filter's choices. */
export function layerKinds(layerIds) {
  return [
    ...new Set(
      layerIds.flatMap((id) => Object.keys(seaLayerById(id)?.kinds ?? {})),
    ),
  ];
}

/**
 * The layers' kinds with the legend's words for them, for a filter's
 * description: `dangerous (Dangerous wreck), wreck (Wreck)`.
 */
export function kindGlossary(layerIds) {
  const labels = new Map(
    layerIds.flatMap((id) =>
      Object.entries(seaLayerById(id)?.kinds ?? {}).map(([kind, style]) => [
        kind,
        style.label,
      ]),
    ),
  );
  return [...labels].map(([kind, label]) => `${kind} (${label})`).join(', ');
}

/** A name for matching: lower case, unaccented, punctuation as spaces. */
export function plainName(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * A span of degrees with its ends moved outward to hundredths, kept inside
 * `limit`. A span with no extent gets a hundredth either side: the server
 * takes no box without width and height.
 */
function outward(low, high, limit) {
  // 36.2 * 100 is a hair over 3620: settle that before moving the edge.
  const from = Math.max(-limit, Math.floor(round(low * 100, 6)) / 100);
  const to = Math.min(limit, Math.ceil(round(high * 100, 6)) / 100);
  return to > from
    ? [from, to]
    : [
        Math.max(-limit, round(from - 0.01, 2)),
        Math.min(limit, round(to + 0.01, 2)),
      ];
}

/**
 * An area's bounds as the boxes the server accepts, `[west, south, east,
 * north]` with west below east, so an area across the antimeridian is two.
 * Edges move outward to hundredths of a degree, which lets repeated questions
 * about one place share the server's cached answer.
 */
export function areaBoxes(area) {
  const [south, north] = outward(area.south, area.north, 90);
  const spans =
    area.west <= area.east
      ? [[area.west, area.east]]
      : [
          [area.west, 180],
          [-180, area.east],
        ];
  return spans.map(([low, high]) => {
    const [west, east] = outward(low, high, 180);
    return [west, south, east, north];
  });
}

/** The span a view-scoped layer loads when the catalog names none (featureLayer.js). */
const DEFAULT_VIEW_SPAN_DEG = 12;

/**
 * An area, in degrees a side, that every dataset of a layer is sure to
 * answer for, or null when the layer loads the whole world. The catalog
 * gives a layer a `view` when its datasets are too dense to load whole or
 * answer only for a box, and the app then asks for no more than this; the
 * server may take more. An `adaptive` view (the sea state grid) takes any box.
 */
export function layerSpanLimit(layer) {
  if (!layer?.view || layer.view.adaptive) return null;
  return layer.view.maxSpanDeg ?? DEFAULT_VIEW_SPAN_DEG;
}

/** What the app's refusals mean, in place of a bare HTTP status. */
const REFUSALS = Object.freeze({
  400: 'it did not take the question',
  404: 'this app does not serve it',
});
/** What is said of a read that was not waited for any longer. */
const noAnswerWithin = (waitMs) => `no answer within ${waitMs / 1000} seconds`;
const TOO_LATE = new Set([OPTIONAL_READ_MS, READ_MS].map(noAnswerWithin));

/**
 * One request, answered as a snapshot whether or not it worked, and waited
 * for no longer than its time, whether or not the service heeds its signal:
 * OPTIONAL_READ_MS for an `optional` one, which is then given up, and READ_MS
 * for any other, which is left open. The app drops a download made for one
 * area once nobody waits for it, and this one may be asked for again.
 */
async function ask(services, dataset, params, { signal, optional }) {
  const waitMs = optional ? OPTIONAL_READ_MS : READ_MS;
  const patience = new AbortController();
  const timer = setTimeout(
    () => patience.abort(new Error(noAnswerWithin(waitMs))),
    waitMs,
  );
  const left = new Promise((_, reject) => {
    patience.signal.addEventListener('abort', () =>
      reject(patience.signal.reason),
    );
  });
  const heeded = optional
    ? AbortSignal.any([signal, patience.signal].filter(Boolean))
    : signal;
  try {
    return await Promise.race([
      services.marine.getDataset(dataset, {
        signal: heeded,
        ...(params ? { params } : {}),
      }),
      left,
    ]);
  } catch (error) {
    const late = patience.signal.aborted;
    // A cancelled call stops here; anything else is this dataset's failure.
    if (signal?.aborted || (error?.name === 'AbortError' && !late)) throw error;
    return {
      dataset,
      features: [],
      ok: false,
      error: late
        ? noAnswerWithin(waitMs)
        : (REFUSALS[error?.status] ?? String(error?.message || error)),
      status: error?.status ?? null,
      retryAfterMs: error?.retryAfterMs ?? null,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * One dataset's answer to its own query (a point, a station, a grid box) or,
 * with no `params`, its whole-world answer. It never rejects unless the call
 * was cancelled: a dataset that did not answer comes back with `error` set
 * and no features, so the caller decides what that costs. No read is waited
 * for without end, and an `optional` one not for long.
 */
export async function readSeaDataset(
  services,
  dataset,
  { params = null, signal, optional = false } = {},
) {
  return summarize(services, dataset, [
    await ask(services, dataset, params, { signal, optional }),
  ]);
}

/** Several answers for one dataset (an area split in two) as one. */
function summarize(services, dataset, snapshots) {
  const named = snapshots.find((snapshot) => snapshot.label) ?? snapshots[0];
  const label = named.label ?? dataset;
  const seen = new Set();
  const features = [];
  for (const snapshot of snapshots)
    for (const feature of snapshot.features ?? []) {
      if (seen.has(feature.id)) continue;
      seen.add(feature.id);
      features.push({ ...feature, dataset, source: label });
    }
  // A dataset that never loaded answers `ok: false` with nothing to show; one
  // whose refresh failed keeps its last answer and marks it stale.
  const empty = (snapshot) =>
    snapshot.ok === false && !(snapshot.features ?? []).length;
  const failed = snapshots.filter(empty);
  const times = snapshots
    .map((snapshot) => snapshot.fetchedAt)
    .filter(Number.isFinite);
  const fetchedAt = times.length ? Math.min(...times) : null;
  const now = services.clock?.now() ?? Date.now();
  return {
    dataset,
    label,
    attribution: named.attribution ?? null,
    features,
    fetchedAt,
    stale: snapshots.some((snapshot) => snapshot.stale === true),
    // An old copy, while the app fetches a newer one.
    refreshing:
      fetchedAt !== null &&
      now - fetchedAt > OLD_COPY_MS &&
      snapshots.some((snapshot) => snapshot.refreshing === true),
    // Some of the dataset's own sources did not answer; what is here is real.
    partial: snapshots.some((snapshot) => snapshot.partial === true),
    // It has more than one answer holds, at least for an area this wide.
    truncated: snapshots.some((snapshot) => snapshot.meta?.truncated === true),
    // One side of the antimeridian answered and the other did not.
    halved: failed.length > 0 && failed.length < snapshots.length,
    error:
      failed.length === snapshots.length
        ? failed[0].error || 'no answer'
        : null,
    // HTTP 400 is the server turning the question down, not failing at it.
    refused:
      failed.length === snapshots.length &&
      failed.every((snapshot) => snapshot.status === 400),
    status: failed[0]?.status ?? null,
    retryAfterMs: failed[0]?.retryAfterMs ?? null,
  };
}

/** Every dataset asked for the area, whether or not any of them answers. */
async function askDatasets(services, datasets, { area, signal, optional }) {
  const boxes = area ? areaBoxes(area) : [null];
  return Promise.all(
    datasets.map(async (dataset) => {
      const answer = summarize(
        services,
        dataset,
        await Promise.all(
          boxes.map((box) =>
            ask(services, dataset, box ? { bbox: box.join(',') } : null, {
              signal,
              optional,
            }),
          ),
        ),
      );
      return answer.refused
        ? { ...answer, skipped: area ? 'area_too_wide' : 'needs_area' }
        : answer;
    }),
  );
}

/**
 * Read datasets, each on its own: one that fails is named in `sources` and
 * the rest still answer. With an area every dataset is asked for the area's
 * bounding box; the caller still keeps only what lies inside the area.
 *
 * Some datasets answer only for a box, or only for a small one, and the
 * server is what knows which: one that turns the question down comes back
 * `skipped` (`needs_area` or `area_too_wide`) with no features.
 *
 * Rejects when nothing that was asked answered, unless the read is
 * `optional`: one whose answer only adds to what the tool already has, so it
 * is not waited for long either.
 *
 * @returns {Promise<{features: object[], answers: object[]}>} `features`
 *   carry `dataset` (its id) and `source` (its label); `answers` has one
 *   entry per dataset, for seaSources().
 */
export async function readSeaDatasets(
  services,
  datasets,
  { area = null, signal, optional = false } = {},
) {
  const answers = await askDatasets(services, datasets, {
    area,
    signal,
    optional,
  });
  if (!optional && nothingAnswered(answers)) throw seaDataError(answers);
  return {
    features: answers.flatMap((answer) => answer.features),
    answers,
  };
}

const nothingAnswered = (answers) =>
  answers.length > 0 && answers.every((answer) => answer.error);

/** A little under the kilometers in a degree of latitude. */
const KM_PER_DEGREE = 111;

/**
 * Features with a layer's repeats left out, by the rule in its catalog entry:
 * `merge: { radiusKm, drop }` leaves out a point of a `drop` dataset where a
 * dataset listed before it has a point within the radius, since two
 * registers often record one platform or one tide gauge. The layer draws by
 * the same rule, so a tool lists what the globe shows.
 *
 * @param {object[]} features Features carrying `dataset`, as read here.
 * @param {{datasets: string[], merge?: {radiusKm: number, drop: string[]}}} layer
 */
export function withoutRepeats(features, layer) {
  const { merge } = layer;
  if (!(merge?.radiusKm > 0) || !Array.isArray(merge.drop)) return features;
  // Points already taken, in bands of latitude a little taller than the
  // radius: a point's repeat is in its own band or one beside it.
  const bands = new Map();
  const bandOf = (point) =>
    Math.floor((point.lat * KM_PER_DEGREE) / merge.radiusKm);
  const repeated = (point) =>
    [-1, 0, 1].some((step) =>
      (bands.get(bandOf(point) + step) ?? []).some(
        (taken) => distanceKm(point, taken) <= merge.radiusKm,
      ),
    );
  const dropped = new Set();
  for (const dataset of layer.datasets) {
    const points = features.filter(
      (feature) => feature.dataset === dataset && !feature.geometry,
    );
    if (merge.drop.includes(dataset))
      for (const point of points) if (repeated(point)) dropped.add(point);
    // Taken after the pass, so a dataset never thins its own points.
    for (const point of points) {
      if (dropped.has(point)) continue;
      const band = bandOf(point);
      if (!bands.has(band)) bands.set(band, []);
      bands.get(band).push(point);
    }
  }
  return features.filter((feature) => !dropped.has(feature));
}

/**
 * Read sea layers as the app draws them: every dataset the catalog gives
 * each layer, less the repeats the layer's `merge` rule names. A feature
 * also carries `layer`, the id of the layer it belongs to. Otherwise as
 * readSeaDatasets; a dataset that found the area too wide also says how
 * wide an area its layer is sure to be answered for.
 */
export async function readSeaLayers(
  services,
  layerIds,
  { area = null, signal, optional = false } = {},
) {
  const layers = layerIds.map(seaLayerById).filter(Boolean);
  const layerOf = (dataset) =>
    layers.find((layer) => layer.datasets.includes(dataset));
  const asked = await askDatasets(services, layerDatasets(layerIds), {
    area,
    signal,
    optional,
  });
  const answers = asked.map((answer) =>
    answer.skipped === 'area_too_wide'
      ? { ...answer, maxSpanDeg: layerSpanLimit(layerOf(answer.dataset)) }
      : answer,
  );
  if (!optional && nothingAnswered(answers)) throw seaDataError(answers);
  let features = answers.flatMap((answer) =>
    answer.features.map((feature) => ({
      ...feature,
      layer: layerOf(feature.dataset).id,
    })),
  );
  for (const layer of layers) features = withoutRepeats(features, layer);
  return { features, answers };
}

/**
 * The error for a read nothing answered: invalid_arguments when every
 * dataset turned the question down (it needs an area, or a smaller one),
 * retry_later when the app's own rate limit turned the request away or
 * nothing came in time, otherwise unavailable, naming each dataset and what
 * it said.
 */
export function seaDataError(answers) {
  const failed = answers.filter((answer) => !answer.skipped);
  if (!failed.length)
    return new ToolError(
      'invalid_arguments',
      refusalNotes(seaSources(answers)).join(' '),
    );
  const limited = failed.find((answer) => answer.status === 429);
  if (limited)
    return new ToolError(
      'retry_later',
      'Sea data is rate limited right now; try again shortly',
      { retryAfterSeconds: Math.ceil((limited.retryAfterMs ?? 15_000) / 1000) },
    );
  if (failed.every((answer) => TOO_LATE.has(answer.error)))
    return new ToolError(
      'retry_later',
      `Sea data gave ${failed[0].error}; the app is still fetching it, so try again shortly`,
      { retryAfterSeconds: OPTIONAL_READ_MS / 1000 },
    );
  const reasons = failed
    .slice(0, 3)
    .map((answer) => `${answer.label ?? answer.dataset}: ${answer.error}`);
  return new ToolError(
    'unavailable',
    `Sea data is unavailable (${reasons.join('; ')})`,
  );
}

/**
 * The answers as the `sources` a result carries: each dataset's name and
 * credit, how many of the `matched` features it supplied and when it was
 * read, or why it supplied nothing.
 */
export function seaSources(answers, matched = null) {
  const counts = new Map();
  for (const feature of matched ?? answers.flatMap((a) => a.features))
    counts.set(feature.dataset, (counts.get(feature.dataset) ?? 0) + 1);
  return answers.map((answer) => {
    if (answer.skipped)
      return {
        dataset: answer.dataset,
        name: answer.label,
        skipped: answer.skipped,
        ...(answer.maxSpanDeg ? { max_span_deg: answer.maxSpanDeg } : {}),
      };
    return {
      dataset: answer.dataset,
      name: answer.label,
      ...(answer.attribution ? { attribution: answer.attribution } : {}),
      ...(answer.error
        ? { error: answer.error }
        : {
            count: counts.get(answer.dataset) ?? 0,
            fetched_at: isoTime(answer.fetchedAt),
          }),
      ...(answer.stale ? { stale: true } : {}),
      ...(answer.refreshing ? { refreshing: true } : {}),
      ...(answer.partial ? { partial: true } : {}),
      ...(answer.halved ? { part_of_area: true } : {}),
      ...(answer.truncated ? { truncated: true } : {}),
    };
  });
}

/** `2026-12-18 14:05Z`, from an ISO time. */
const minute = (iso) => `${iso.slice(0, 16).replace('T', ' ')}Z`;

const namesOf = (sources) => [
  ...new Set(sources.map((source) => source.name ?? source.dataset)),
];

/** A sentence for each reason sources were left out of an answer. */
function refusalNotes(sources) {
  const notes = [];
  const placeless = sources.filter((source) => source.skipped === 'needs_area');
  if (placeless.length)
    notes.push(`An area is needed for ${namesOf(placeless).join(', ')}.`);
  const wide = sources.filter((source) => source.skipped === 'area_too_wide');
  for (const limit of new Set(wide.map((source) => source.max_span_deg))) {
    const limited = wide.filter((source) => source.max_span_deg === limit);
    notes.push(
      `The area is too wide for ${namesOf(limited).join(', ')}` +
        (limit ? ` (up to ${limit} degrees on a side is sure to work).` : '.'),
    );
  }
  return notes;
}

/**
 * Sentences for the end of a summary about sources that did not answer whole
 * and fresh; empty when all of them did.
 */
export function sourceCaveats(sources) {
  const parts = [];
  // One sentence for the sources a test picks, its verb to suit their number.
  const note = (test, words) => {
    const names = namesOf(sources.filter(test));
    if (names.length) parts.push(words(names.join(', '), names.length > 1));
  };
  const late = (source) => TOO_LATE.has(source.error);
  note(
    (source) => source.error && !late(source),
    (names) => `No answer from ${names}.`,
  );
  note(late, (names) => `${names} did not answer in time: ask again shortly.`);
  note(
    (source) => source.stale,
    (names, many) =>
      `${names} ${many ? 'are' : 'is'} a saved copy: the source did not answer.`,
  );
  for (const source of sources.filter((each) => each.refreshing))
    parts.push(
      `${namesOf([source])} is a copy from ${minute(source.fetched_at)}; ` +
        'a newer one is being fetched.',
    );
  note(
    (source) => source.partial,
    (names, many) =>
      `${names} ${many ? 'are' : 'is'} incomplete: not all of ${many ? 'their' : 'its'} own sources answered.`,
  );
  note(
    (source) => source.part_of_area,
    (names) => `${names} answered for only part of the area.`,
  );
  note(
    (source) => source.truncated,
    (names, many) =>
      `${names} ${many ? 'have' : 'has'} more than one answer holds: ask for a smaller area.`,
  );
  parts.push(...refusalNotes(sources));
  return parts.length ? ` ${parts.join(' ')}` : '';
}

/** The answers of one layer's own datasets. */
export function layerAnswers(answers, layerId) {
  const { datasets } = seaLayerById(layerId);
  return answers.filter((answer) => datasets.includes(answer.dataset));
}

/** Whether every source behind a list answered, and gave all it has there. */
const isWhole = (answers) =>
  answers.every(
    (answer) => !answer.error && !answer.truncated && !answer.halved,
  );
const isCut = (answers) => answers.some((answer) => answer.truncated);

/**
 * How many of something were found, as a summary says it, with the filters
 * that kept them and where they were looked for. Only sources that all gave
 * everything they have make a count exact. Short of that, what was found is
 * "at least" that many, and having found none says what was looked through:
 * the `read` records of a source that held others back, or the sources that
 * answered. With no answer at all the number is unknown, never zero.
 */
export function foundPhrase(
  count,
  [singular, plural],
  { answers, filters = '', where = '', read = 0 },
) {
  const whole = isWhole(answers);
  if (whole || count)
    return `${whole ? '' : 'at least '}${countNoun(count, singular, plural)}${filters}${where}`;
  if (answers.every((answer) => answer.error))
    return `${plural}${filters}${where} unknown`;
  return isCut(answers) && read
    ? `0 ${plural}${filters} among the ${read} read${where}`
    : `0 ${plural}${filters}${where} from the sources that answered`;
}

/** The same count as a number: null when none were found and some may exist. */
export const foundCount = (count, answers) =>
  count || (isWhole(answers) ? 0 : null);

/** A closing sentence for lists no source answered for; empty with none. */
export const unknownSentence = (names) =>
  names.length ? ` Unknown: ${andList(names)}.` : '';

/** `a`, `a and b`, or `a, b and c`. */
export const andList = (items) =>
  items.length > 1
    ? `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`
    : (items[0] ?? '');

/** A sentence's first letter as a capital: an area's label may start one. */
export const sentenceCase = (text) =>
  text.charAt(0).toUpperCase() + text.slice(1);

/**
 * Rows as capRows gives them, for a list whose sources may not have given it
 * whole: the total is then the least there is, and null rather than zero when
 * nothing was found.
 */
export function capFound(rows, limit, answers) {
  const list = capRows(rows, limit);
  if (isWhole(answers)) return list;
  return {
    ...list,
    total: foundCount(rows.length, answers),
    ...(rows.length ? { total_is_minimum: true } : {}),
    truncated: list.truncated || isCut(answers) || (rows.length ? false : null),
  };
}

/**
 * The filters a question named, as its summary repeats them, so that none of
 * one kind is not read as none at all: ` matching "Alpha" of kind ice or wreck`.
 */
export const filterPhrase = ({ name, kinds }) =>
  (name ? ` matching "${name}"` : '') +
  (kinds?.length ? ` of kind ${kinds.join(' or ')}` : '');

/** A feature's outlines as the polygons polygonsTouchArea reads. */
const outlines = (feature) => feature.geometry.rings.map((ring) => [ring]);

/** Whether a feature's point, line or outline lies in a resolved area. */
export function featureInArea(feature, area) {
  if (feature.geometry?.type === 'lines')
    return feature.geometry.paths.some((path) => lineTouchesArea(path, area));
  if (feature.geometry?.type === 'areas')
    return polygonsTouchArea(outlines(feature), area);
  return areaContains(area, feature);
}

/** Degrees of longitude the short way round, in -180 to 180. */
const turn = (degrees) => ((((degrees + 180) % 360) + 360) % 360) - 180;

/**
 * Kilometers from a point to the nearest point of the straight line between
 * two `[lon, lat]` vertices. The nearest point is found on a flat map scaled
 * at the point's latitude, which is exact enough for a line a row is sorted
 * by; its distance is then measured on the globe.
 */
function segmentDistanceKm(from, [lonA, latA], [lonB, latB]) {
  const scale = Math.cos((from.lat * Math.PI) / 180);
  const ax = turn(lonA - from.lon) * scale;
  const ay = latA - from.lat;
  const dLon = turn(lonB - lonA);
  const dx = dLon * scale;
  const dy = latB - latA;
  const length = dx * dx + dy * dy;
  const along = length
    ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / length))
    : 0;
  return distanceKm(from, {
    lat: latA + along * dy,
    lon: lonA + along * dLon,
  });
}

/**
 * Kilometers from a point to a feature: to the nearest point of a line or of
 * an outline's edge, and zero inside an outline. A pipeline passing under
 * the point is at no distance, wherever its vertices fall.
 */
export function featureDistanceKm(from, feature) {
  if (!feature.geometry) return distanceKm(from, feature);
  const outlined = feature.geometry.type === 'areas';
  if (outlined) {
    const here = {
      west: from.lon,
      east: from.lon,
      south: from.lat,
      north: from.lat,
    };
    if (polygonsTouchArea(outlines(feature), here)) return 0;
  }
  let nearest = Infinity;
  for (const part of outlined
    ? feature.geometry.rings
    : feature.geometry.paths) {
    // An outline's last vertex joins its first.
    const vertices = outlined ? [...part, part[0]] : part;
    for (let index = 1; index < vertices.length; index += 1)
      nearest = Math.min(
        nearest,
        segmentDistanceKm(from, vertices[index - 1], vertices[index]),
      );
  }
  return Number.isFinite(nearest) ? nearest : distanceKm(from, feature);
}

/** A prop as a row writes it, or null when the feature does not have it. */
function fieldValue(value, format) {
  if (value === null || value === undefined || value === '') return null;
  // A time some source wrote out in words is passed on as it is.
  if (format === 'time' && typeof value === 'number') return isoTime(value);
  return typeof value === 'number' ? round(value, 2) : value;
}

/**
 * The listed fields a feature has, under their output names. A field is
 * `[prop, name]`, or `[prop, name, 'time']` for epoch milliseconds written as
 * ISO 8601; the prop `@time` is the feature's own time. A field the feature
 * lacks is left out rather than sent as null, which keeps rows short.
 */
export function seaFields(feature, fields) {
  const written = {};
  for (const [prop, name, format] of fields) {
    const value = fieldValue(
      prop === '@time' ? feature.time : feature.props?.[prop],
      format,
    );
    if (value !== null) written[name] = value;
  }
  return written;
}

/**
 * One feature as a compact row: what and where it is, how far from `from`
 * when there is one, its listed fields, then the source it came from.
 */
export function seaRow(feature, fields, from = null) {
  return {
    id: feature.id,
    name: feature.name ?? null,
    kind: feature.kind,
    lat: feature.lat,
    lon: feature.lon,
    ...(from
      ? { distance_km: round(featureDistanceKm(from, feature), 1) }
      : {}),
    ...(feature.geometry
      ? { shape: feature.geometry.type === 'lines' ? 'line' : 'area' }
      : {}),
    ...seaFields(feature, fields),
    ...(feature.source ? { source: feature.source } : {}),
    ...(feature.url ? { url: feature.url } : {}),
  };
}

/** The unit a card format gives a number, as a row's field name ends. */
const FORMAT_UNITS = Object.freeze({
  m: 'm',
  km: 'km',
  nm: 'nm',
  ft: 'ft',
  in: 'in',
  km2: 'km2',
  kn: 'kn',
  kmh: 'kmh',
  // Shown in knots on the card; the record holds meters a second.
  knFromMps: 'mps',
  degC: 'c',
  hPa: 'hpa',
  pct: 'pct',
  mw: 'mw',
  kv: 'kv',
  s: 's',
  bearing: 'deg',
});
/** Card formats of a moment in time, which a record holds as epoch milliseconds. */
const TIME_FORMATS = Object.freeze(['date', 'ago']);
/** What a row says of every record; a prop of the same name gives way to it. */
const ROW_KEYS = Object.freeze([
  'id',
  'name',
  'kind',
  'lat',
  'lon',
  'distance_km',
  'shape',
  'layer',
  'time',
  'source',
  'url',
]);

/** A prop's name in a row: snake case, kept clear of the row's own keys. */
function propName(prop) {
  const name = prop
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .toLowerCase();
  return ROW_KEYS.includes(name) ? `record_${name}` : name;
}

/**
 * A layer's card fields as seaFields() reads them. The catalog names a
 * record's props, their units and which of them hold a time, so a tool can
 * write rows for a layer it has no table for. A unit is added to a name that
 * does not end with it already: `waveHeight` in meters is `wave_height_m`,
 * `rangeNm` stays `range_nm`. The record's own time is `time`.
 */
export function layerFields(layer) {
  return (layer.fields ?? [])
    .flatMap((field) => [field, ...(field.also ?? [])])
    .map(({ key, format }) => {
      if (key === '@time') return ['@time', 'time', 'time'];
      const name = propName(key);
      const unit = FORMAT_UNITS[format];
      return [
        key,
        unit && !name.endsWith(`_${unit}`) ? `${name}_${unit}` : name,
        ...(TIME_FORMATS.includes(format) ? ['time'] : []),
      ];
    });
}

/**
 * The fields to write for one record of a layer: those the layer's card
 * shows, then any other plain value the record carries under its own name
 * (an id to ask more with, a category the card leaves out).
 */
function recordFields(feature, layer) {
  const listed = layerFields(layer);
  const shown = new Set(listed.map(([prop]) => prop));
  const others = Object.entries(feature.props ?? {})
    .filter(
      ([prop, value]) =>
        !shown.has(prop) &&
        ['string', 'number', 'boolean'].includes(typeof value),
    )
    .map(([prop]) => [prop, propName(prop)]);
  return [...listed, ...others];
}

/** One feature as a row with the fields its layer gives it (recordFields). */
export function layerRow(feature, layer, from = null) {
  return seaRow(feature, recordFields(feature, layer), from);
}

/**
 * The query the layer catalog sends for one record's detail (a station's
 * next tides, a warning's own words), or null for a record that has none.
 */
export function detailParams(layer, feature) {
  const params = layer.detail?.params?.(feature);
  return params && Object.values(params).every((value) => value != null)
    ? params
    : null;
}

/**
 * What a record's detail adds to its row: the layer's fields of the detail
 * answer, or nothing when the record has no detail or it did not answer.
 * The row keeps its own time, since the detail's is when it was fetched or
 * sent.
 */
export async function recordDetail(services, layer, feature, signal) {
  const params = detailParams(layer, feature);
  if (!params) return {};
  const { features } = await readSeaDataset(services, layer.detail.dataset, {
    params,
    signal,
    optional: true,
  });
  const [detail] = features;
  if (!detail) return {};
  return seaFields(
    detail,
    recordFields(detail, layer).filter(([prop]) => prop !== '@time'),
  );
}

/** Rows nearest first; rows the same distance away keep their order. */
export function nearestFirst(rows) {
  return [...rows].sort((a, b) => a.distance_km - b.distance_km);
}

const WORLD = Object.freeze({ lat: 20, lon: 0 });
const WORLD_ALTITUDE_M = 15_000_000;

/**
 * The view that shows an answer with these sea layers on: its area framed
 * from above, one point seen from `altitudeM`, or the whole globe.
 */
export function seaView(
  services,
  layers,
  { area = null, point = null, altitudeM } = {},
) {
  if (area) return suggestView(services, { area, layers });
  if (point)
    return suggestView(services, {
      point,
      layers,
      ...(altitudeM ? { altitudeM } : {}),
    });
  return suggestView(services, {
    point: WORLD,
    altitudeM: WORLD_ALTITUDE_M,
    layers,
  });
}
