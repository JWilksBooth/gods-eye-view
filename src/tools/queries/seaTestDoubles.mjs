/**
 * Stand-ins for the sea tools' tests: marine features, and a `marine` service
 * that answers from a table instead of the network.
 *
 * Sea layers exist only in the sea edition, and the layer registry reads the
 * edition as it loads (src/data/layerState.js). A test that looks at a view's
 * layers therefore sets `process.env.GEV_EDITION = 'poseidon'` and then loads
 * the tools with `await import(...)`; this file imports nothing, so a test
 * may import it first.
 */

/** When the stand-in service says its datasets were read. */
export const FETCHED_AT = Date.UTC(2026, 5, 1, 12);

/** A marine feature as the source hands one to a tool, from the fields given. */
export function feature(fields) {
  return {
    kind: 'other',
    name: null,
    geometry: null,
    time: null,
    url: null,
    props: {},
    ...fields,
  };
}

/** The error the source throws when the app answers with this HTTP status. */
export function httpError(status) {
  return Object.assign(
    new Error(
      status === 429
        ? 'Sea data rate limited (HTTP 429)'
        : `Sea data unavailable (HTTP ${status})`,
    ),
    {
      status,
      retryable: status === 429 || status >= 500,
      retryAfterMs: status === 429 ? 15_000 : null,
    },
  );
}

/**
 * A `marine` service answering from `datasets`. An id maps to a list of
 * features, to a snapshot's fields laid over the defaults, to an Error to
 * throw, or to a function of the request's params that returns any of those.
 * An id that is not listed answers as the app does for a dataset it does not
 * serve: HTTP 404. `calls` records every request, in order.
 */
export function fakeMarine(datasets = {}) {
  const calls = [];
  return {
    calls,
    async getDataset(dataset, { params = null, signal } = {}) {
      signal?.throwIfAborted();
      calls.push({ dataset, params });
      const listed = datasets[dataset];
      const answer = typeof listed === 'function' ? listed(params) : listed;
      if (answer === undefined) throw httpError(404);
      if (answer instanceof Error) throw answer;
      return {
        dataset,
        label: dataset,
        attribution: null,
        fetchedAt: FETCHED_AT,
        stale: false,
        ok: true,
        error: null,
        meta: null,
        ...(Array.isArray(answer) ? { features: answer } : answer),
      };
    },
  };
}

/** A dataset that never loaded: the app answers, with nothing and a reason. */
export const neverLoaded = (error) => ({ ok: false, error, features: [] });
