import assert from 'node:assert/strict';
import test from 'node:test';

// This file is the default edition's side: start from an environment that
// names no edition, whatever the shell running the tests has set.
delete process.env.GEV_EDITION;
const { EDITIONS } = await import('../edition/index.js');
const { coreTools, toolsForEdition } = await import('./index.js');
const { seaTools } = await import('./queries/sea.js');

/** The sea edition's whole list, in the order it is offered. */
const SEA_EDITION_TOOLS = [
  'find_ports',
  'get_chokepoints',
  'find_offshore_infrastructure',
  'find_wrecks',
  'find_undersea_features',
  'get_buoy_observations',
  'get_tides',
  'get_sea_conditions',
  'get_navigational_warnings',
  'get_marine_hazards',
  'find_sea_features',
  'list_sea_layers',
  'get_earthquakes',
  'vessels_in_area',
  'find_vessel',
  'get_vessel_track',
  'get_weather_map',
  'get_recent_imagery',
  'find_submarine_cables',
  'get_cyclones',
  'get_terrain_height',
  'show_in_poseidon',
  'panel_request',
];

test('the default edition offers Core, the very list, with no sea tool in it', () => {
  assert.equal(toolsForEdition(), coreTools);
  assert.equal(toolsForEdition({}), coreTools);
  assert.equal(toolsForEdition({ edition: EDITIONS.osiris }), coreTools);
  const names = coreTools.map((tool) => tool.name);
  for (const tool of seaTools) assert.ok(!names.includes(tool.name), tool.name);
  assert.ok(names.includes('show_in_osiris'));
  assert.ok(!names.includes('show_in_poseidon'));
});

test('the sea edition offers the sea tools, the Core tools about the sea, and its own show tool', () => {
  const tools = toolsForEdition({ edition: EDITIONS.poseidon });
  assert.deepEqual(
    tools.map((tool) => tool.name),
    SEA_EDITION_TOOLS,
  );
  assert.ok(Object.isFrozen(tools));
  // The sea tools lead, and the tools kept from Core are Core's own, but for
  // the cyclone tool, which here also says which basins it covers.
  assert.deepEqual(tools.slice(0, seaTools.length), [...seaTools]);
  const own = ['get_cyclones', 'show_in_poseidon'];
  for (const tool of tools.slice(seaTools.length))
    assert.equal(coreTools.includes(tool), !own.includes(tool.name), tool.name);
  const cyclones = (list) => list.find((tool) => tool.name === 'get_cyclones');
  assert.match(cyclones(tools).description, /get_marine_hazards/);
  assert.doesNotMatch(cyclones(coreTools).description, /get_marine_hazards/);
  // Nothing about aircraft, cameras, roads or satellites overhead.
  for (const name of [
    'aircraft_in_area',
    'find_cctv_cameras',
    'get_traffic_flow',
    'satellites_overhead',
    'show_in_osiris',
  ])
    assert.ok(!SEA_EDITION_TOOLS.includes(name));
});

test('a process that is not the sea edition can describe its show tool, without sea layers to turn on', () => {
  const show = toolsForEdition({ edition: EDITIONS.poseidon }).find(
    (tool) => tool.name === 'show_in_poseidon',
  );
  const { enum: layers } = show.inputSchema.properties.layers.items;
  // The layer registry lists sea layers only in a process started as the
  // sea edition, which is why the MCP entry sets the edition before loading.
  assert.ok(layers.includes('ais-live-vessels'));
  assert.deepEqual(
    layers.filter((id) => id.startsWith('sea-')),
    [],
  );
});
