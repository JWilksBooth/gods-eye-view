import assert from 'node:assert/strict';
import test from 'node:test';

// This file is the sea edition's side: the edition is named before anything
// that reads it is loaded, as the stdio entry does for `--edition poseidon`.
process.env.GEV_EDITION = 'poseidon';
delete process.env.POSEIDON_PORT;
const { createLocalMcpServer } = await import('./server.js');
const { DEFAULT_API_BASE } = await import('./services.js');

const port = {
  id: 'wpi:1',
  kind: 'large',
  name: 'Rotterdam',
  lat: 51.95,
  lon: 4.13,
  props: { harborSize: 'Large', locode: 'NL RTM' },
};

test('a process started as the sea edition serves it without being told', async () => {
  const requested = [];
  const server = createLocalMcpServer({
    fetchImpl: async (url) => {
      const { origin, pathname } = new URL(url);
      requested.push(origin);
      const dataset = pathname.split('/').at(-1);
      return Response.json({
        dataset,
        features: dataset === 'nga-wpi' ? [port] : [],
      });
    },
  });
  const ask = (method, params) =>
    server.handle({ jsonrpc: '2.0', id: 1, method, params });
  const started = await ask('initialize', { protocolVersion: '2025-06-18' });
  assert.equal(started.result.serverInfo.name, 'poseidon');
  assert.equal(DEFAULT_API_BASE, 'http://localhost:4180');

  // A sea answer's view keeps its sea layers here, and opens in the sea app.
  const found = await ask('tools/call', {
    name: 'find_ports',
    arguments: { area: { bbox: [3, 51, 5, 53] } },
  });
  assert.equal(found.result.isError, false);
  const { rows, view } = found.result.structuredContent;
  assert.deepEqual(
    rows.map((row) => row.name),
    ['Rotterdam'],
  );
  assert.deepEqual([...view.layers].sort(), ['sea-port-traffic', 'sea-ports']);
  assert.ok(view.url.startsWith('http://localhost:4180/#'));
  assert.deepEqual([...new Set(requested)], ['http://localhost:4180']);

  const shown = await ask('tools/call', {
    name: 'show_in_poseidon',
    arguments: { view },
  });
  assert.deepEqual([...shown.result.structuredContent.view.layers].sort(), [
    'sea-port-traffic',
    'sea-ports',
  ]);
});
