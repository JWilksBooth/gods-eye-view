import assert from 'node:assert/strict';
import test from 'node:test';

// The sea edition's side of constructCatalog.test.mjs: the edition is named
// before anything that reads it is loaded.
process.env.GEV_EDITION = 'poseidon';
const { createApplicationCatalog } = await import('./constructCatalog.js');
const { createSurfaceServices } = await import('./surfaceServices.js');
const { createStandaloneLayerSources } =
  await import('../standalone/layerSources.js');
const { SEA_LAYER_IDS } = await import('../layers/marine/catalog.js');

function build(t, options = {}) {
  const controller = new AbortController();
  t.after(() => controller.abort());
  const { signal } = controller;
  const asked = [];
  const sources = createStandaloneLayerSources();
  sources.vessels = {
    label: 'Vessels',
    async getSnapshot(query) {
      asked.push(query.maxRows);
      return { records: [], rawRowCount: 0, source: 'Feed' };
    },
  };
  const catalog = createApplicationCatalog({
    sources,
    signal,
    surface: createSurfaceServices({
      terrainSource: { getHeights: async () => [] },
      signal,
    }),
    ...options,
  });
  return { catalog, asked };
}

/** How many vessels the catalog's vessel layer asks its source for. */
async function rowsAskedFor(t, options) {
  const { catalog, asked } = build(t, options);
  const { testing } = catalog.get('ais-live-vessels');
  testing._setVesselStateForTest({});
  await testing._loadLivePositionsForTest({});
  return asked;
}

test('the sea edition constructs every sea layer once', (t) => {
  const { catalog } = build(t);
  const ids = catalog.layers.map(({ id }) => id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(
    ids.filter((id) => id.startsWith('sea-')).sort(),
    [...SEA_LAYER_IDS].sort(),
  );
});

test('the sea edition draws more ships, unless its operator set a limit', async (t) => {
  assert.deepEqual(await rowsAskedFor(t), [30_000]);
  // The variable is undefined when .env does not set it, and text when it does.
  assert.deepEqual(
    await rowsAskedFor(t, { vesselOptions: { maxRows: undefined } }),
    [30_000],
  );
  assert.deepEqual(
    await rowsAskedFor(t, { vesselOptions: { maxRows: '8000' } }),
    [8_000],
  );
  // The default edition's layer keeps its own default.
  const { createApplicationVessels } =
    await import('./layers/aisLiveVessels.js');
  const asked = [];
  const layer = createApplicationVessels({
    source: {
      label: 'Vessels',
      async getSnapshot(query) {
        asked.push(query.maxRows);
        return { records: [], rawRowCount: 0, source: 'Feed' };
      },
    },
  });
  layer.testing._setVesselStateForTest({});
  await layer.testing._loadLivePositionsForTest({});
  assert.deepEqual(asked, [12_000]);
});
