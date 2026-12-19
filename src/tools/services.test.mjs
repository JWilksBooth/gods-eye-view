import assert from 'node:assert/strict';
import test from 'node:test';

// Sea layers exist only in the sea edition, which the layer registry reads
// as it loads: name the edition before loading anything that reaches it.
process.env.GEV_EDITION = 'poseidon';
const { composeCatalog } = await import('./catalog.js');
const { seaTools } = await import('./queries/sea.js');
const { createToolServices } = await import('./services.js');

const FETCHED_AT = Date.UTC(2026, 5, 1, 12);
const buoys = {
  dataset: 'ndbc-buoys',
  label: 'NDBC stations',
  attribution: 'NOAA National Data Buoy Center',
  fetchedAt: FETCHED_AT,
  ok: true,
  stale: false,
  features: [
    {
      id: 'ndbc:46026',
      kind: 'buoy',
      name: '46026 · San Francisco',
      lat: 37.75,
      lon: -122.84,
      time: FETCHED_AT - 600_000,
      props: { station: '46026', waveHeight: 2.1 },
    },
    // No position: the source leaves it out.
    { id: 'ndbc:nowhere', kind: 'buoy', props: {} },
  ],
};

const catalogOver = (fetchImpl) =>
  composeCatalog({
    tools: seaTools,
    services: createToolServices({
      fetchImpl,
      appUrl: 'http://localhost:4180',
    }),
  });
const bay = { area: { bbox: [-123.5, 37, -122, 38.5] } };

test("the sea tools read the app's marine API through the fetch the services were given", async () => {
  const requested = [];
  const catalog = catalogOver(async (url, init) => {
    requested.push([String(url), init?.cache]);
    return Response.json(buoys);
  });
  const result = await catalog.call('get_buoy_observations', bay);
  // Relative, so a page asks its own origin and the MCP process its API base.
  assert.deepEqual(requested, [
    ['/api/marine/ndbc-buoys?bbox=-123.5%2C37%2C-122%2C38.5', 'no-store'],
  ]);
  assert.deepEqual(
    result.data.rows.map((row) => [row.station, row.wave_height_m, row.source]),
    [['46026', 2.1, 'NDBC stations']],
  );
  assert.deepEqual(result.data.sources, [
    {
      dataset: 'ndbc-buoys',
      name: 'NDBC stations',
      attribution: 'NOAA National Data Buoy Center',
      count: 1,
      fetched_at: '2026-06-01T12:00:00.000Z',
    },
  ]);
  // The view opens in the app the services point at.
  assert.ok(result.data.view.url.startsWith('http://localhost:4180/#'));
});

test('an app that turns a marine request away is reported as the tool error it is', async () => {
  const refusing = (status) =>
    catalogOver(async () => new Response('no', { status }));
  await assert.rejects(
    refusing(404).call('get_buoy_observations', bay),
    (error) =>
      error.code === 'unavailable' &&
      /ndbc-buoys: this app does not serve it/.test(error.message),
  );
  await assert.rejects(
    refusing(429).call('get_buoy_observations', bay),
    (error) => error.code === 'retry_later' && error.retryAfterSeconds === 15,
  );
  await assert.rejects(
    refusing(502).call('get_buoy_observations', bay),
    (error) =>
      error.code === 'unavailable' &&
      /Sea data unavailable \(HTTP 502\)/.test(error.message),
  );
  await assert.rejects(
    catalogOver(async () => Response.json({ nothing: true })).call(
      'get_buoy_observations',
      bay,
    ),
    (error) =>
      error.code === 'unavailable' &&
      /Malformed sea data snapshot/.test(error.message),
  );
});

test('services need a fetch to be given', () => {
  assert.throws(() => createToolServices({}), /fetch implementation/);
});
