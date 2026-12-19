import assert from 'node:assert/strict';
import test from 'node:test';

// The sea edition's side of layerNames.test.mjs: the edition is named before
// anything that reads it is loaded.
process.env.GEV_EDITION = 'poseidon';
const { APPLICATION_LAYER_METADATA } =
  await import('../app/constructCatalog.js');
const { setLocale } = await import('../i18n/index.js');
const { SEA_LAYERS } = await import('../layers/marine/catalog.js');
const {
  LAYER_NAME_KEYS,
  PANEL_LABEL_KEYS,
  layerNameForId,
  localizeLayerName,
  shownLayerName,
} = await import('./layerNames.js');

const catalogIds = APPLICATION_LAYER_METADATA.map((layer) => layer.id);

test('in the sea edition every sea layer is in the catalog and has a name', () => {
  assert.ok(SEA_LAYERS.length > 40);
  for (const { id, name } of SEA_LAYERS) {
    assert.ok(catalogIds.includes(id), `${id} is not in the catalog`);
    assert.equal(LAYER_NAME_KEYS[id], name);
    assert.equal(layerNameForId(id), name);
    assert.equal(shownLayerName('', id), name);
  }
});

test('in the sea edition the name tables still list only catalog layers', () => {
  const unknown = [
    ...Object.keys(LAYER_NAME_KEYS),
    ...Object.keys(PANEL_LABEL_KEYS),
  ].filter((id) => !catalogIds.includes(id));
  assert.deepEqual(unknown, []);
});

test('no two layers of the sea edition share an English name', () => {
  // Names are looked up by their English text, so two layers with one name
  // would also share a translation.
  const seen = new Map();
  for (const [id, name] of Object.entries(LAYER_NAME_KEYS)) {
    assert.ok(!seen.has(name), `${id} and ${seen.get(name)}: ${name}`);
    seen.set(name, id);
  }
});

test('a sea layer is named in the language of the page', () => {
  const ports = SEA_LAYERS.find((layer) => layer.id === 'sea-ports');
  setLocale('de');
  try {
    assert.equal(layerNameForId('sea-ports'), 'Häfen');
    assert.equal(localizeLayerName(ports.name), 'Häfen');
  } finally {
    setLocale('en');
  }
});
