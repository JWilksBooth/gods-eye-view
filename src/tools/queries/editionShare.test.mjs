import assert from 'node:assert/strict';
import test from 'node:test';

// Sea layers exist only in the sea edition, which the layer registry reads
// as it loads: name the edition before loading anything that reaches it.
process.env.GEV_EDITION = 'poseidon';
const { EDITIONS } = await import('../../edition/index.js');
const { REGISTERED_LAYER_IDS, decodeLayerStateParams } =
  await import('../../data/layerState.js');
const { SEA_PANEL_LAYER_IDS } = await import('../../layers/marine/panel.js');
const { composeCatalog } = await import('../catalog.js');
const { showToolFor } = await import('./editionShare.js');
const { showInOsiris } = await import('./share.js');

const showInPoseidon = showToolFor(EDITIONS.poseidon);
const catalogAt = (baseUrl) =>
  composeCatalog({
    tools: [showInPoseidon],
    services: { app: { baseUrl } },
  });

test("the default edition's show tool is the tool Core has always had", () => {
  assert.equal(showToolFor(EDITIONS.osiris), showInOsiris);
});

test("the sea edition's show tool carries its name and the sea panel's layers", () => {
  assert.equal(showInPoseidon.name, 'show_in_poseidon');
  assert.equal(showInPoseidon.title, 'Show in Poseidon');
  assert.match(showInPoseidon.description, /^Shows a view in Poseidon: /);
  assert.doesNotMatch(showInPoseidon.description, /Osiris|aircraft|satellite/);
  // The same panel in the conversation, and the same need for an app address.
  assert.deepEqual(showInPoseidon.ui, showInOsiris.ui);
  assert.deepEqual(showInPoseidon.requires, showInOsiris.requires);

  const { properties } = showInPoseidon.inputSchema;
  const original = showInOsiris.inputSchema.properties;
  // Everything a view has, in the same order, but nothing to follow.
  assert.deepEqual(
    Object.keys(properties),
    Object.keys(original).filter((key) => key !== 'follow'),
  );
  for (const key of Object.keys(properties))
    if (key !== 'layers') assert.deepEqual(properties[key], original[key]);
  // The layers the sea panel lists: sea layers and the base layers it keeps.
  assert.deepEqual(properties.layers.items.enum, [...SEA_PANEL_LAYER_IDS]);
  assert.equal(properties.layers.maxItems, SEA_PANEL_LAYER_IDS.length);
  assert.ok(properties.layers.items.enum.includes('sea-ports'));
  assert.ok(properties.layers.items.enum.includes('ais-live-vessels'));
  const landOnly = REGISTERED_LAYER_IDS.find(
    (id) => !SEA_PANEL_LAYER_IDS.includes(id),
  );
  assert.ok(landOnly);
  assert.ok(!properties.layers.items.enum.includes(landOnly));
});

test('a view opens in the sea app with its sea layers on', async () => {
  const result = await catalogAt('http://localhost:4180').call(
    'show_in_poseidon',
    {
      area: { bbox: [0, 52, 6, 58] },
      layers: ['sea-platforms', 'ais-live-vessels'],
    },
  );
  const url = new URL(result.data.url);
  assert.equal(url.origin + url.pathname, 'http://localhost:4180/');
  assert.equal(
    result.summary,
    `Open the requested box in Poseidon: ${url.href}`,
  );
  assert.deepEqual([...result.data.view.layers].sort(), [
    'ais-live-vessels',
    'sea-platforms',
  ]);
  assert.deepEqual(
    [result.data.view.camera.lat, result.data.view.camera.lon],
    [55, 3],
  );
  const params = new URLSearchParams(url.hash.slice(1));
  assert.deepEqual(decodeLayerStateParams(params).enabledLayerIds.sort(), [
    'ais-live-vessels',
    'sea-platforms',
  ]);
});

test('a view another answer returned is shown as it is', async () => {
  const view = {
    camera: { lat: 36, lon: -5.6, altitude_m: 800_000 },
    layers: ['sea-state'],
  };
  const result = await catalogAt('http://localhost:4180/').call(
    'show_in_poseidon',
    { view },
  );
  assert.deepEqual(result.data.view.layers, ['sea-state']);
  assert.deepEqual(
    [
      result.data.view.camera.lat,
      result.data.view.camera.lon,
      result.data.view.camera.altitude_m,
    ],
    [36, -5.6, 800_000],
  );
  assert.match(result.summary, /^Open 36\.000, -5\.600 in Poseidon: http/);
});

test('what the sea edition does not show is refused', async () => {
  const catalog = catalogAt('http://localhost:4180');
  const area = { bbox: [0, 52, 6, 58] };
  const landOnly = REGISTERED_LAYER_IDS.find(
    (id) => !SEA_PANEL_LAYER_IDS.includes(id),
  );
  for (const args of [
    { area, follow: { kind: 'aircraft', id: 'a1b2c3' } },
    { area, layers: [landOnly] },
    { area, layers: ['not-a-layer'] },
    {},
  ])
    await assert.rejects(
      catalog.call('show_in_poseidon', args),
      (error) => error.code === 'invalid_arguments',
    );
  await assert.rejects(
    catalogAt('not a url').call('show_in_poseidon', { area }),
    (error) =>
      error.code === 'unavailable' &&
      error.message === "The app's address is not configured",
  );
  // Without an app to link to, the tool is not offered at all.
  assert.deepEqual(
    composeCatalog({ tools: [showInPoseidon], services: {} }).list(),
    [],
  );
});
