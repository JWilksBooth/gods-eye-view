import { readResponseJsonCapped } from '../../sources/httpBody.js';

// A portable export: no i18n here. Failures stay English data; the Layers
// panel shows them translated.
const msg = (text) => text;

const MAX_SNAPSHOT_BYTES = 48 * 1024 * 1024;

const finiteOrNull = (value) => (Number.isFinite(value) ? value : null);

/** A coordinate as a number; null, blank and the rest are not the equator. */
const coordinate = (value) =>
  typeof value === 'number' || (typeof value === 'string' && value.trim())
    ? Number(value)
    : NaN;

/**
 * One feature as the layers and tools read it. Anything without a usable
 * position is dropped; unknown fields are ignored.
 * @param {any} raw
 * @returns {object|null}
 */
export function normalizeMarineFeature(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const lat = coordinate(raw.lat);
  const lon = coordinate(raw.lon);
  if (
    typeof raw.id !== 'string' ||
    !raw.id ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    Math.abs(lat) > 90 ||
    Math.abs(lon) > 180
  )
    return null;
  const geometry =
    raw.geometry?.type === 'lines' && Array.isArray(raw.geometry.paths)
      ? { type: 'lines', paths: raw.geometry.paths }
      : raw.geometry?.type === 'areas' && Array.isArray(raw.geometry.rings)
        ? { type: 'areas', rings: raw.geometry.rings }
        : null;
  return {
    id: raw.id,
    kind: typeof raw.kind === 'string' && raw.kind ? raw.kind : 'other',
    name: typeof raw.name === 'string' && raw.name ? raw.name : null,
    lat,
    lon,
    geometry,
    time: finiteOrNull(raw.time),
    url:
      typeof raw.url === 'string' && /^https:\/\//i.test(raw.url)
        ? raw.url
        : null,
    props: raw.props && typeof raw.props === 'object' ? raw.props : {},
  };
}

/**
 * A dataset answer from `/api/marine/<id>`, validated.
 * @param {any} payload
 * @returns {{dataset: string, label: string, attribution: string|null,
 *   features: object[], fetchedAt: number|null, stale: boolean,
 *   partial: boolean, refreshing: boolean, ok: boolean, error: string|null,
 *   meta: object|null}|null} `partial` when some of the dataset's sources did
 *   not answer, `refreshing` when a newer answer is on its way.
 */
export function normalizeMarineSnapshot(payload) {
  if (!payload || typeof payload !== 'object') return null;
  if (typeof payload.dataset !== 'string' || !Array.isArray(payload.features))
    return null;
  const features = [];
  for (const raw of payload.features) {
    const feature = normalizeMarineFeature(raw);
    if (feature) features.push(feature);
  }
  return {
    dataset: payload.dataset,
    label: typeof payload.label === 'string' ? payload.label : payload.dataset,
    attribution:
      typeof payload.attribution === 'string' ? payload.attribution : null,
    features,
    fetchedAt: finiteOrNull(payload.fetchedAt),
    stale: payload.stale === true,
    partial: payload.partial === true,
    refreshing: payload.refreshing === true,
    ok: payload.ok !== false,
    error: typeof payload.error === 'string' ? payload.error : null,
    meta:
      payload.meta && typeof payload.meta === 'object' ? payload.meta : null,
  };
}

/**
 * Request sea datasets through the same-origin `/api/marine` proxy.
 * `params` are a dataset's own query (an area or a point); whole-world
 * datasets take none.
 */
export function createMarineSource({
  fetchImpl = (...args) => globalThis.fetch(...args),
} = {}) {
  /**
   * @param {string} dataset
   * @param {{signal?: AbortSignal, params?: Record<string, string|number>}} [options]
   */
  async function getDataset(dataset, { signal, params = null } = {}) {
    signal?.throwIfAborted();
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params || {}))
      if (value !== null && value !== undefined) query.set(key, String(value));
    const suffix = query.size ? `?${query}` : '';
    const response = await fetchImpl(
      `/api/marine/${encodeURIComponent(dataset)}${suffix}`,
      { cache: 'no-store', signal },
    );
    if (!response.ok) {
      const limited = response.status === 429;
      throw Object.assign(
        new Error(
          limited
            ? msg('Sea data rate limited (HTTP 429)')
            : `Sea data unavailable (HTTP ${response.status})`,
        ),
        {
          status: response.status,
          retryable: limited || response.status >= 500,
          retryAfterMs: limited ? 15000 : null,
        },
      );
    }
    const payload = await readResponseJsonCapped(
      response,
      MAX_SNAPSHOT_BYTES,
      signal,
    );
    signal?.throwIfAborted();
    const snapshot = normalizeMarineSnapshot(payload);
    if (!snapshot) throw new Error(msg('Malformed sea data snapshot'));
    return snapshot;
  }

  return {
    getDataset,
    /** The features alone, for callers that do not need freshness. */
    async getSnapshot(dataset, options = {}) {
      return (await getDataset(dataset, options)).features;
    },
  };
}
