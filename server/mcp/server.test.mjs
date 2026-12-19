import assert from 'node:assert/strict';
import test from 'node:test';

// This file is the default edition's side: start from an environment that
// names no edition, whatever the shell running the tests has set.
delete process.env.GEV_EDITION;
const { EDITIONS } = await import('../../src/edition/index.js');
const { coreTools, toolsForEdition, toolsForSurface } =
  await import('../../src/tools/index.js');
const { createLocalMcpServer, instructionsFor } = await import('./server.js');

/** What the server said before editions existed, to the byte. */
const OSIRIS_INSTRUCTIONS =
  "Tools answer questions from Osiris's live public data. Location " +
  'tools take an area: a place name, a bbox, or lat/lon with radius_km. ' +
  'Results are capped; check truncated and total before concluding there is nothing more. ' +
  'Answers that can be shown in Osiris include data.view; to show one, call ' +
  'show_in_osiris with that view, adding layers, style, a camera or marks as ' +
  'needed. It shows live Osiris where the client displays apps and ' +
  'returns a link everywhere.';
const POSEIDON_INSTRUCTIONS =
  "Tools answer questions from Poseidon's live public sea data. Location " +
  'tools take an area: a place name, a bbox, or lat/lon with radius_km. ' +
  'Results are capped; check truncated and total before concluding there is nothing more. ' +
  'Answers that can be shown in Poseidon include data.view; to show one, call ' +
  'show_in_poseidon with that view, adding layers, style, a camera or marks as ' +
  'needed. It shows live Poseidon where the client displays apps and ' +
  'returns a link everywhere. ' +
  'A total of null means unknown, not none; the summary says why. ' +
  'list_sea_layers names the sea layers a view can turn on.';

const ask = (server, method, params) =>
  server.handle({ jsonrpc: '2.0', id: 1, method, params });
const call = (server, name, args = {}) =>
  ask(server, 'tools/call', { name, arguments: args });
const toolNames = async (server) =>
  (await ask(server, 'tools/list')).result.tools.map((tool) => tool.name);
/** A server whose every request is recorded and answered with `body`. */
function serverOver(options, body = {}) {
  const requested = [];
  const server = createLocalMcpServer({
    ...options,
    fetchImpl: async (url) => {
      requested.push(String(url));
      return Response.json(body);
    },
  });
  return { server, requested };
}
const northSea = { area: { bbox: [0, 52, 6, 58] } };

test('instructions name the edition, its data and its show tool', () => {
  assert.equal(instructionsFor(EDITIONS.osiris), OSIRIS_INSTRUCTIONS);
  assert.equal(instructionsFor(EDITIONS.poseidon), POSEIDON_INSTRUCTIONS);
});

test('the default edition is the server it has always been', async () => {
  const { server } = serverOver({});
  const { result } = await ask(server, 'initialize', {
    protocolVersion: '2025-06-18',
  });
  assert.equal(result.serverInfo.name, 'osiris');
  assert.equal(result.instructions, OSIRIS_INSTRUCTIONS);
  assert.deepEqual(
    await toolNames(server),
    toolsForSurface(coreTools, 'mcp').map((tool) => tool.name),
  );
  // Its links open the default edition's app, under either name of the tool.
  for (const name of ['show_in_osiris', 'show_in_gods_eye_view']) {
    const shown = await call(server, name, northSea);
    assert.equal(shown.result.isError, false, name);
    assert.ok(
      shown.result.structuredContent.url.startsWith('http://localhost:4173/#'),
    );
  }
  const named = serverOver({ edition: EDITIONS.osiris });
  assert.deepEqual(await toolNames(named.server), await toolNames(server));
});

test('the sea edition serves its own tools under its own name', async () => {
  const { server, requested } = serverOver(
    { edition: EDITIONS.poseidon },
    { dataset: 'gebco-undersea-features', features: [] },
  );
  const { result } = await ask(server, 'initialize', {
    protocolVersion: '2025-06-18',
  });
  assert.equal(result.serverInfo.name, 'poseidon');
  assert.equal(result.instructions, POSEIDON_INSTRUCTIONS);
  const names = await toolNames(server);
  assert.deepEqual(
    names,
    toolsForEdition({ edition: EDITIONS.poseidon }).map((tool) => tool.name),
  );
  assert.ok(names.includes('find_ports'));
  assert.ok(!names.includes('aircraft_in_area'));

  // Its tools read, and its links open, the sea app on the edition's port.
  const features = await call(server, 'find_undersea_features', {
    name: 'challenger',
  });
  assert.equal(features.result.isError, false);
  assert.deepEqual(requested, [
    'http://localhost:4180/api/marine/gebco-undersea-features',
  ]);
  const shown = await call(server, 'show_in_poseidon', northSea);
  assert.ok(
    shown.result.structuredContent.url.startsWith('http://localhost:4180/#'),
  );
  assert.match(
    shown.result.content[0].text,
    /^Open the requested box in Poseidon: /,
  );

  // The default edition's show tool, and its former name, are not here.
  for (const name of ['show_in_osiris', 'show_in_gods_eye_view']) {
    const response = await call(server, name, northSea);
    assert.ok(response.error || response.result.isError, name);
  }
});

test('an API base given by the caller wins over the edition port', async () => {
  const { server, requested } = serverOver(
    { edition: EDITIONS.poseidon, apiBase: 'http://127.0.0.1:5000' },
    { dataset: 'gebco-undersea-features', features: [] },
  );
  await call(server, 'find_undersea_features', { name: 'challenger' });
  assert.deepEqual(requested, [
    'http://127.0.0.1:5000/api/marine/gebco-undersea-features',
  ]);
});
