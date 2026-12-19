import {
  feedProvenanceEnvelope,
  layerSnapshots,
} from './data/layerSnapshot.js';
import { activeEdition } from './edition/index.js';

export const HUD_SUMMARY_UNCONFIGURED_CODE = 'OPENAI_NOT_CONFIGURED';

/**
 * Describe the optional HUD summary capability without turning a deliberately
 * keyless boot into an HTTP failure.
 *
 * @param {unknown} apiKey - Candidate server-side OpenAI credential.
 * @returns {{ statusCode: 200, payload: { configured: false, code: string, error: null, summary: null } }|null}
 *   A graceful unconfigured response, or null when the provider is configured.
 */
export function keylessHudSummaryResponse(apiKey) {
  if (String(apiKey ?? '').trim()) return null;
  return {
    statusCode: 200,
    payload: {
      configured: false,
      code: HUD_SUMMARY_UNCONFIGURED_CODE,
      error: null,
      summary: null,
    },
  };
}

/** Return true only for the deliberate, successful no-key capability response. */
export function isHudSummaryUnconfigured(status, data) {
  const keys =
    data !== null && typeof data === 'object' && !Array.isArray(data)
      ? Object.keys(data)
      : [];
  return (
    keys.length === 4 &&
    status === 200 &&
    data?.configured === false &&
    data?.code === HUD_SUMMARY_UNCONFIGURED_CODE &&
    data?.error === null &&
    data?.summary === null
  );
}

/**
 * HUD summary model instructions. The five-word line may only describe
 * supplied labels, and must carry feed-state when any enabled layer is not
 * nominal.
 */
export const HUD_SUMMARY_INSTRUCTIONS = [
  activeEdition().hud.summaryBrief,
  // Plain words: a small model hands a hyphenated field name back as a place.
  'Use only the supplied place, street, nearby place, enabled layer labels, and feedProvenance.',
  'Prefer the clearest named place and include a relevant enabled layer only when useful.',
  'If any enabled layer is not nominal, the five words MUST include that feedState token (STALE, DEGRADED, FALLBACK, LOADING, or UNAVAILABLE) and must not present the view as live.',
  'Do not infer from coordinates or invent a place or feed state.',
  'Output exactly five words with no title, punctuation, markdown, or introductory phrase.',
].join(' ');

/**
 * On, healthy and empty: nothing of this layer is in view. Told about one, the
 * model claims what is not there ("has cyclone" while none is active). A layer
 * that reports no count at all is not empty, only uncounted.
 */
function showsNothing(layer, snapshot) {
  return snapshot.feedState === 'nominal' && layer?.stats?.count === 0;
}

/**
 * Whether the context names a place or a layer. Asked to describe nothing, the
 * model makes something up.
 * @param {object} [context] The summary context.
 * @returns {boolean}
 */
export function hudSummaryHasSubject(context) {
  return [
    context?.placeLabels,
    context?.streetLabels,
    context?.nearbyPlaceLabels,
    context?.enabledLayerLabels,
  ].some((labels) => labels?.length > 0);
}

/**
 * Stamp HUD summary context with the same layer snapshots voice tools use,
 * leaving out the layers that have nothing to show.
 * @param {Array<object>} [layers] `DataLayerManager.getAll()` rows.
 * @param {{ now?: number }} [options]
 * @returns {{
 *   enabledLayerLabels: string[],
 *   enabledLayers: Array<{id: string|null, name: string|null, feedState: string, source: string|null, count: number}>,
 *   feedProvenance: object,
 * }}
 */
export function hudSummaryLayerContext(layers = [], options) {
  const snapshots = layerSnapshots(layers, options).filter(
    (s, index) => s.enabled && !showsNothing(layers[index], s),
  );
  const envelope = feedProvenanceEnvelope(snapshots, options);
  return {
    enabledLayerLabels: snapshots.map((s) => s.name).filter(Boolean),
    enabledLayers: snapshots.map((s) => ({
      id: s.id,
      name: s.name,
      feedState: s.feedState,
      source: s.source,
      count: s.count,
    })),
    feedProvenance: envelope,
  };
}

/**
 * The feed state and up to two layer names for the HUD telemetry suffix when
 * an enabled feed is not nominal. Values stay English (`state` is a feed-state
 * id, `names` are `layer.name`); the HUD translates them for display.
 * @param {Array<object>} [layers]
 * @param {{ now?: number }} [options]
 * @returns {{ state: string, names: string[] }|null}
 */
export function hudTelemetryProvenance(layers = [], options) {
  const snapshots = layerSnapshots(layers, options).filter((s) => s.enabled);
  const envelope = feedProvenanceEnvelope(snapshots, options);
  if (!envelope.overall || envelope.overall === 'nominal') return null;
  const names = envelope.layers
    .filter(
      (s) => s.feedState && s.feedState !== 'nominal' && s.feedState !== 'off',
    )
    .map((s) => String(s.name || s.id || 'LAYER'))
    .slice(0, 2);
  return { state: envelope.overall, names };
}

/** Words that say a feed is in trouble; HUD_SUMMARY_INSTRUCTIONS names them. */
const TROUBLE_WORDS = Object.freeze([
  'STALE',
  'DEGRADED',
  'FALLBACK',
  'LOADING',
  'UNAVAILABLE',
]);

/**
 * Whether an AI summary may be shown beside these feeds: it must carry the
 * supplied non-nominal state, and must not claim one when no feed is in
 * trouble, or none is described at all. Small models copy the word out of
 * their instructions.
 */
export function hudSummaryMatchesProvenance(summary, provenance) {
  const state = provenance?.overall;
  const words = String(summary || '')
    .toUpperCase()
    .split(/\W+/);
  if (!state || state === 'off' || state === 'nominal')
    return !words.some((word) => TROUBLE_WORDS.includes(word));
  return words.includes(String(state).toUpperCase());
}
