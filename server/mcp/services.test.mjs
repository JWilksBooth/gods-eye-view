import assert from 'node:assert/strict';
import test from 'node:test';

// This file is the default edition's side: start from an environment that
// names no edition and moves no port, whatever the shell running the tests
// has set.
delete process.env.GEV_EDITION;
delete process.env.POSEIDON_PORT;
const { EDITIONS } = await import('../../src/edition/index.js');
const { DEFAULT_API_BASE, createLocalToolServices, defaultApiBase } =
  await import('./services.js');

test("an edition's app is read on its own port of this machine", (t) => {
  assert.equal(defaultApiBase(EDITIONS.osiris), 'http://localhost:4173');
  assert.equal(defaultApiBase(EDITIONS.poseidon), 'http://localhost:4180');
  assert.equal(defaultApiBase(), 'http://localhost:4173');
  assert.equal(DEFAULT_API_BASE, 'http://localhost:4173');

  // Asked without an edition, it answers for the one the process runs now;
  // the constant keeps what was so when the module loaded.
  t.after(() => delete process.env.GEV_EDITION);
  process.env.GEV_EDITION = 'poseidon';
  assert.equal(defaultApiBase(), 'http://localhost:4180');
  assert.equal(DEFAULT_API_BASE, 'http://localhost:4173');
});

test('POSEIDON_PORT moves the sea edition and no other', () => {
  const at = (edition, POSEIDON_PORT) =>
    defaultApiBase(edition, { POSEIDON_PORT });
  assert.equal(at(EDITIONS.poseidon, '5180'), 'http://localhost:5180');
  assert.equal(at(EDITIONS.osiris, '5180'), 'http://localhost:4173');
  // Anything that is no port leaves the app where it was, as in its own
  // configuration.
  for (const value of [undefined, '', '0', 'sea'])
    assert.equal(at(EDITIONS.poseidon, value), 'http://localhost:4180');
});

test('local services read the sea datasets from the API base', async () => {
  const requested = [];
  const services = createLocalToolServices({
    apiBase: 'http://127.0.0.1:5000',
    fetchImpl: async (url) => {
      requested.push(String(url));
      return Response.json({ dataset: 'nga-wpi', features: [] });
    },
  });
  assert.equal(services.app.baseUrl, 'http://127.0.0.1:5000');
  const snapshot = await services.marine.getDataset('nga-wpi', {
    params: { bbox: '0,52,6,58' },
  });
  assert.deepEqual(snapshot.features, []);
  assert.deepEqual(requested, [
    'http://127.0.0.1:5000/api/marine/nga-wpi?bbox=0%2C52%2C6%2C58',
  ]);
  // With no base given, the app is the default edition's.
  assert.equal(
    createLocalToolServices({ fetchImpl: async () => new Response() }).app
      .baseUrl,
    DEFAULT_API_BASE,
  );
});
