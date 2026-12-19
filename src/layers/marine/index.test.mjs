import assert from 'node:assert/strict';
import test from 'node:test';
import { REGISTERED_LAYER_IDS } from '../../data/layerState.js';
import { LayerLifecycle } from '../../data/lifecycle.js';
import { SEA_FEATURE_LAYERS, SEA_IMAGERY_LAYERS } from './catalog.js';
import {
  SEA_PANEL_LAYER_IDS,
  createSeaLayers,
  refuseUnlistedLayer,
} from './index.js';

const REASON = 'Poseidon does not show this layer';

const seaLayers = () =>
  createSeaLayers({
    source: { getDataset: async () => ({ features: [] }) },
    overlayHost: {},
  });

/** A layer of the app's own, which does nothing but switch on and off. */
const plainLayer = (id) => ({
  id,
  name: id,
  icon: '',
  source: 'test',
  init: () => true,
  enable: () => true,
  disable: () => true,
  update: () => true,
});

/**
 * The manager as the app starts it (src/app/data.js): the layers registered
 * and handed the manager, then the page's own guards.
 */
function application(ids) {
  const manager = new LayerLifecycle({});
  const layers = [...ids.map(plainLayer), ...seaLayers()];
  for (const layer of layers) manager.register(layer);
  for (const layer of layers) layer.attachDataManager?.(manager);
  manager.finalizeRegistrations(
    layers.map(({ id }) => ({ id, disposition: 'enabled-only' })),
  );
  const asked = [];
  manager.addVisibilityGuard(({ layerId, enabled }) => {
    asked.push(`${layerId} ${enabled ? 'on' : 'off'}`);
  });
  const events = [];
  manager.subscribe((change) => events.push(change));
  return { manager, asked, events };
}

test('every descriptor of the catalog becomes one layer, features before imagery', () => {
  assert.deepEqual(
    seaLayers().map((layer) => layer.id),
    [...SEA_FEATURE_LAYERS, ...SEA_IMAGERY_LAYERS].map(({ id }) => id),
  );
});

test('only a layer the sea panel lists may be switched on, and any may be switched off', () => {
  const unlisted = REGISTERED_LAYER_IDS.filter(
    (id) => !SEA_PANEL_LAYER_IDS.includes(id),
  );
  assert.ok(unlisted.includes('flights') && unlisted.includes('cctv'));
  for (const layerId of unlisted) {
    assert.equal(refuseUnlistedLayer({ layerId, enabled: true }), REASON);
    assert.equal(refuseUnlistedLayer({ layerId, enabled: false }), null);
  }
  for (const layerId of SEA_PANEL_LAYER_IDS)
    for (const enabled of [true, false])
      assert.equal(refuseUnlistedLayer({ layerId, enabled }), null, layerId);
});

test('the assistant, a scene and the user are all refused a layer without a row', async () => {
  const { manager, events } = application(['flights', 'earthquakes']);
  for (const origin of ['voice', 'scene', 'user', 'programmatic']) {
    events.length = 0;
    assert.equal(await manager.setEnabled('flights', true, { origin }), false);
    assert.equal(manager.isEnabled('flights'), false, origin);
    assert.deepEqual(
      events
        .filter((change) => change.type === 'visibility-blocked')
        .map(({ layerId, reason }) => ({ layerId, reason })),
      [{ layerId: 'flights', reason: REASON }],
      origin,
    );
    assert.notEqual(
      await manager.setEnabled('earthquakes', true, { origin }),
      false,
    );
    assert.equal(manager.isEnabled('earthquakes'), true, origin);
    await manager.setEnabled('earthquakes', false, { origin });
  }
  const restored = await manager.restoreLayerState(
    'flights',
    { enabled: true, params: null },
    { origin: 'share-restore' },
  );
  assert.equal(restored.succeeded, false);
  assert.equal(manager.isEnabled('flights'), false);
});

test('the refusal comes before the page’s own guards are asked', async () => {
  // The guard of the context modes switches the other layers off first.
  const { manager, asked } = application(['rocket-launches', 'earthquakes']);
  await manager.setEnabled('rocket-launches', true, { origin: 'voice' });
  await manager.setEnabled('earthquakes', true, { origin: 'voice' });
  assert.deepEqual(asked, ['earthquakes on']);
});
