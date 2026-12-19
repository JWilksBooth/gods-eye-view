import assert from 'node:assert/strict';
import test from 'node:test';
import { REGISTERED_LAYER_IDS } from '../../data/layerState.js';
import { panelLayout } from '../../ui/layerPanel.js';
import { SEA_LAYER_IDS } from './catalog.js';
import { SEA_PANEL_GROUPS, SEA_PANEL_LAYER_IDS } from './panel.js';

const isText = (value) =>
  typeof value === 'string' && value.length > 0 && value.trim() === value;

test('every group has a title and at least one layer', () => {
  assert.ok(SEA_PANEL_GROUPS.length > 0);
  for (const group of SEA_PANEL_GROUPS) {
    assert.deepEqual(Object.keys(group), ['label', 'ids']);
    assert.ok(isText(group.label), JSON.stringify(group.label));
    assert.ok(Array.isArray(group.ids) && group.ids.length > 0, group.label);
    for (const id of group.ids) assert.ok(isText(id), `${group.label}: ${id}`);
  }
  const titles = SEA_PANEL_GROUPS.map((group) => group.label);
  assert.equal(
    new Set(titles).size,
    titles.length,
    'no two groups share a title',
  );
});

test('every sea layer in the catalog is in exactly one group', () => {
  for (const id of SEA_LAYER_IDS) {
    const holders = SEA_PANEL_GROUPS.filter((group) =>
      group.ids.includes(id),
    ).map((group) => group.label);
    assert.equal(
      holders.length,
      1,
      `${id} is in ${holders.length ? holders.join(' and ') : 'no group'}`,
    );
  }
});

test('no layer is listed twice, in one group or across two', () => {
  const seen = new Map();
  for (const group of SEA_PANEL_GROUPS)
    for (const id of group.ids) {
      assert.ok(
        !seen.has(id),
        `${id} is in ${seen.get(id)} and again in ${group.label}`,
      );
      seen.set(id, group.label);
    }
});

test('the panel names no sea layer the catalog does not have', () => {
  const unknown = SEA_PANEL_LAYER_IDS.filter(
    (id) => id.startsWith('sea-') && !SEA_LAYER_IDS.includes(id),
  );
  assert.deepEqual(unknown, []);
});

test('every other layer the panel borrows is a layer the app has', () => {
  const shared = SEA_PANEL_LAYER_IDS.filter((id) => !id.startsWith('sea-'));
  assert.ok(shared.length > 0, 'the sea edition keeps live vessels at least');
  assert.ok(shared.includes('ais-live-vessels'));
  for (const id of shared)
    assert.ok(REGISTERED_LAYER_IDS.includes(id), `${id} is not a layer`);
});

test('the flat list is the groups in order, and neither can be edited', () => {
  assert.deepEqual(
    SEA_PANEL_LAYER_IDS,
    SEA_PANEL_GROUPS.flatMap((group) => group.ids),
  );
  assert.ok(Object.isFrozen(SEA_PANEL_GROUPS));
  assert.ok(Object.isFrozen(SEA_PANEL_LAYER_IDS));
});

test('the sea edition’s panel shows its own groups and only the layers they list', () => {
  const layout = panelLayout(true);
  assert.equal(layout.listedOnly, true);
  assert.deepEqual(
    layout.order,
    SEA_PANEL_GROUPS.flatMap(({ label, ids }) =>
      ids.map((id) => ({ id, label })),
    ),
  );
  assert.deepEqual(
    layout.order.map(({ id }) => id),
    SEA_PANEL_LAYER_IDS,
  );
  assert.equal(layout.positions.size, SEA_PANEL_LAYER_IDS.length);
  SEA_PANEL_LAYER_IDS.forEach((id, index) =>
    assert.equal(layout.positions.get(id), index, id),
  );
  // Groups stay together: a title never comes back once another has started.
  const runs = layout.order
    .map(({ label }) => label)
    .filter((label, index, labels) => label !== labels[index - 1]);
  assert.deepEqual(
    runs,
    SEA_PANEL_GROUPS.map((group) => group.label),
  );
});

test('the default panel lists every layer it is given and names no sea layer', () => {
  const layout = panelLayout(false);
  assert.equal(layout.listedOnly, false);
  assert.ok(layout.order.length > 0);
  assert.deepEqual(
    layout.order.filter(({ id }) => id.startsWith('sea-')),
    [],
  );
  assert.equal(layout.positions.size, layout.order.length);
  assert.ok(layout.positions.has('ais-live-vessels'));
  // Asking twice gives the same table: the default panel is not rebuilt.
  assert.equal(panelLayout(false).order, layout.order);
});
