/**
 * Vite plugin: the sea datasets.
 *
 *   GET /api/marine                 every dataset's state
 *   GET /api/marine/<dataset>       one dataset's features
 *   GET /api/marine/<dataset>?...   a dataset that answers for an area or a
 *                                   point takes its own validated query
 *
 * Each dataset reads one public marine feed (ports, buoys, tide stations,
 * seabed infrastructure, warnings and so on), normalizes it to the shared
 * feature record (marine/common.js) and is cached on its own cadence
 * (marine/store.js). Answers carry the dataset's attribution and whether they
 * are stale, so the layer and the tools can say exactly what they show.
 */
import { admitSameSiteKeyless } from './common/same-site.js';
import { makeRateLimiter, clientKey } from './common/rate-limit.js';
import { createMarineStore } from './marine/store.js';
import { marineDatasets } from './marine/datasets/index.js';

const DATASET_ID = /^[a-z][a-z0-9-]{1,40}$/;

export function marineProxy(options = {}) {
  const env = options.env ?? process.env;
  const store = createMarineStore({
    datasets: options.datasets ?? marineDatasets(),
    fetchImpl: options.fetchImpl,
    env,
    now: options.now,
    warn: options.warn,
    ...(options.cacheDir === undefined ? {} : { cacheDir: options.cacheDir }),
    ...(options.persist === undefined ? {} : { persist: options.persist }),
  });
  const allow = makeRateLimiter({
    windowMs: 60_000,
    max: 240,
    globalMax: 2400,
  });

  async function handler(req, res) {
    const json = (status, value) => {
      if (res.destroyed) return;
      res.writeHead(status, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        ...(status === 405 ? { Allow: 'GET' } : {}),
        ...(status === 429 ? { 'Retry-After': '10' } : {}),
        ...(value?.stale ? { 'X-Data-Stale': 'true' } : {}),
      });
      res.end(JSON.stringify(value));
    };
    if (req.method !== 'GET') return json(405, { error: 'method_not_allowed' });
    if (admitSameSiteKeyless(req, res)) return undefined;
    if (!allow(clientKey(req))) return json(429, { error: 'rate_limited' });
    // Joined to an origin, not resolved against one: a path of `//name` is
    // then still a path, never a host name.
    const target = String(req.url || '/');
    let url;
    try {
      url = new URL(
        `http://localhost${target.startsWith('/') ? '' : '/'}${target}`,
      );
    } catch {
      return json(404, { error: 'unknown_dataset' });
    }
    const name = url.pathname.replace(/^\/+|\/+$/g, '');
    if (!name) return json(200, { datasets: store.describe() });
    if (!DATASET_ID.test(name) || !store.has(name))
      return json(404, { error: 'unknown_dataset' });
    const abort = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) abort.abort();
    });
    try {
      return json(
        200,
        await store.get(name, url.searchParams, { signal: abort.signal }),
      );
    } catch (error) {
      if (error?.queryError)
        return json(400, { error: error.code, detail: error.message });
      return json(503, {
        error: 'marine_unavailable',
        detail: String(error?.message || error).slice(0, 160),
      });
    }
  }

  // No return value: Vite treats a function returned from configureServer as
  // a post-middleware hook, and connect's use() returns the app function.
  const install = (server) => {
    server.middlewares.use('/api/marine', handler);
  };
  return {
    name: 'marine-proxy',
    configureServer: install,
    configurePreviewServer: install,
    /** Exposed for tools and tests that want a dataset's answer directly. */
    get: (id, params, requestOptions) => store.get(id, params, requestOptions),
    describe: () => store.describe(),
  };
}
