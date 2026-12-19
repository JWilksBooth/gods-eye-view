import assert from 'node:assert/strict';
import test from 'node:test';

// The sea edition's side of layerManifest.test.mjs: the edition is named
// before anything that reads it is loaded.
process.env.GEV_EDITION = 'poseidon';
const { SEA_PANEL_LAYER_IDS } = await import('../layers/marine/panel.js');
const { GEV_REALTIME_TOOLS } =
  await import('../../server/providers/openai/tools.js');
const { standaloneVoiceTools } =
  await import('../../server/standalone/voiceTools.js');
const { VOICE_LAYER_MANIFEST, voiceLayerAliasMap } =
  await import('./layerManifest.js');

test('the voice switches every layer the sea panel shows, and no other', () => {
  const shown = [...SEA_PANEL_LAYER_IDS].sort();
  assert.ok(shown.includes('sea-ports') && shown.includes('ais-live-vessels'));
  for (const name of ['set_layer_visibility', 'show_data_layers_menu']) {
    const tool = GEV_REALTIME_TOOLS.find((entry) => entry.name === name);
    assert.deepEqual(
      [...tool.parameters.properties.layerId.enum].sort(),
      shown,
      name,
    );
  }
});

test('a sea layer answers to the name its row carries', () => {
  const aliases = voiceLayerAliasMap();
  assert.equal(aliases.get('lighthouses'), 'sea-lighthouses');
  assert.equal(aliases.get('marine weather warnings'), 'sea-marine-warnings');
  assert.equal(aliases.get('ships'), 'ais-live-vessels');
  const claimed = VOICE_LAYER_MANIFEST.flatMap((entry) => entry.aliases);
  assert.equal(new Set(claimed).size, claimed.length, 'no name is taken twice');
});

test('the voice asks the sea tools, and the browser can run what it is offered', async (t) => {
  const asked = [];
  const real = { fetch: globalThis.fetch, document: globalThis.document };
  t.after(() => Object.assign(globalThis, real));
  globalThis.document = { baseURI: 'http://localhost:4180/' };
  globalThis.fetch = async (url) => {
    const { pathname } = new URL(url, globalThis.document.baseURI);
    asked.push(pathname);
    const dataset = pathname.split('/').at(-1);
    return Response.json({ dataset, ok: true, fetchedAt: 1, features: [] });
  };
  const { loadToolCatalog } = await import('../standalone/toolCatalog.js');
  const catalog = await loadToolCatalog();
  const offered = new Set(standaloneVoiceTools().map(({ name }) => name));
  for (const { name } of catalog.list()) assert.ok(offered.has(name), name);
  for (const name of ['get_marine_hazards', 'get_tides', 'find_sea_features'])
    assert.ok(offered.has(name), name);
  for (const name of [
    'show_in_poseidon',
    'find_cctv_cameras',
    'get_aircraft_info',
  ])
    assert.ok(!offered.has(name), name);

  await catalog.call('find_sea_features', {
    layers: ['sea-lighthouses'],
    area: { lat: 35.25, lon: -75.53, radius_km: 15 },
  });
  assert.ok(
    asked.some((path) => path.startsWith('/api/marine/')),
    asked.join(),
  );
});
