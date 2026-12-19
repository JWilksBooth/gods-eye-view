import assert from 'node:assert/strict';
import test from 'node:test';

// This file is the sea edition's side: the edition is named before anything
// that reads it is loaded, as the MCP entry does for `--edition poseidon`.
process.env.GEV_EDITION = 'poseidon';
const { EDITIONS } = await import('../edition/index.js');
const { SEA_LAYER_IDS } = await import('../layers/marine/catalog.js');
const { catalogForSurface, composeCatalog, coreTools, toolsForEdition } =
  await import('./index.js');
const { seaTools } = await import('./queries/sea.js');
const { createToolServices } = await import('./services.js');

test('in a sea edition process the edition need not be named', () => {
  const tools = toolsForEdition();
  assert.deepEqual(
    tools.map((tool) => tool.name),
    toolsForEdition({ edition: EDITIONS.poseidon }).map((tool) => tool.name),
  );
  assert.deepEqual(tools.slice(0, seaTools.length), [...seaTools]);
  assert.equal(tools.at(-2).name, 'show_in_poseidon');
  // Core is still there for whoever asks for the default edition by name.
  assert.equal(toolsForEdition({ edition: EDITIONS.osiris }), coreTools);
});

test('here the show tool can turn every sea layer of the panel on', () => {
  const show = toolsForEdition().find(
    (tool) => tool.name === 'show_in_poseidon',
  );
  const { enum: layers } = show.inputSchema.properties.layers.items;
  const sea = layers.filter((id) => id.startsWith('sea-'));
  assert.ok(sea.length > 20);
  for (const id of sea) assert.ok(SEA_LAYER_IDS.includes(id), id);
});

test("every sea edition tool's services are composed, and all are on the MCP surface", () => {
  const catalog = composeCatalog({
    tools: toolsForEdition(),
    services: createToolServices({
      fetchImpl: async () => new Response(null, { status: 503 }),
      appUrl: 'http://localhost:4180',
    }),
  });
  const names = toolsForEdition().map((tool) => tool.name);
  assert.deepEqual(
    catalog.list().map((tool) => tool.name),
    names,
  );
  assert.deepEqual(
    catalogForSurface(catalog, 'mcp')
      .list()
      .map((tool) => tool.name),
    names,
  );
});
