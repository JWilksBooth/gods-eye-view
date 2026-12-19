import assert from 'node:assert/strict';
import test from 'node:test';
import {
  fakeMarine,
  feature,
  httpError,
  neverLoaded,
} from './seaTestDoubles.mjs';

// Sea layers exist only in the sea edition, which the layer registry reads
// as it loads: name the edition before loading anything that reaches it.
process.env.GEV_EDITION = 'poseidon';
const { composeCatalog } = await import('../catalog.js');
const { findPorts, getChokepoints } = await import('./seaPorts.js');

const catalogOver = (marine, services = {}) =>
  composeCatalog({
    tools: [findPorts, getChokepoints],
    services: { marine, ...services },
  });

const INDEX = 'NGA World Port Index';
const TRAFFIC = 'IMF PortWatch ports';
const WPI_URL = 'https://msi.nga.mil/Publications/WPI';

const indexed = [
  feature({
    id: 'wpi:1',
    kind: 'large',
    name: 'Rotterdam',
    lat: 51.9,
    lon: 4.48,
    url: WPI_URL,
    props: {
      country: 'Netherlands',
      locode: 'NL RTM',
      waterBody: 'North Sea',
      harborSize: 'Large',
      harborType: 'River (Natural)',
      shelter: 'Good',
      channelDepth: 23,
      maxVesselDraft: 22.6,
      facilities: 'container, ro-ro, oil terminal',
      pilotage: 'Yes',
      wpiNumber: '1',
    },
  }),
  feature({
    id: 'wpi:2',
    kind: 'small',
    name: 'Scheveningen',
    lat: 52.1,
    lon: 4.27,
    props: { country: 'Netherlands', harborSize: 'Small' },
  }),
  // The index does not size this one.
  feature({ id: 'wpi:3', name: 'IJmuiden', lat: 52.46, lon: 4.6 }),
  feature({
    id: 'wpi:4',
    kind: 'medium',
    name: 'Newport',
    lat: 51.55,
    lon: -2.98,
    props: { country: 'United Kingdom', locode: 'GB NPT' },
  }),
];
const counted = [
  feature({
    id: 'portwatch:port1',
    kind: 'major',
    name: 'Rotterdam',
    lat: 51.95,
    lon: 4.14,
    url: 'https://portwatch.imf.org/pages/port1',
    props: {
      country: 'The Netherlands',
      locode: 'NLRTM',
      vessels: 28000,
      container: 9000,
      dryBulk: 2500,
      generalCargo: 4000,
      roro: 1500,
      tanker: 11000,
      topIndustry: 'Mineral Products',
      importShare: 30.5,
      exportShare: 25.1,
      portId: 'port1',
    },
  }),
  // No code on either record: joined by name, three kilometers apart.
  feature({
    id: 'portwatch:port2',
    kind: 'busy',
    name: 'Ijmuiden',
    lat: 52.47,
    lon: 4.56,
    props: { country: 'The Netherlands', vessels: 4000, dryBulk: 3000 },
  }),
  // Counted by PortWatch, absent from the index.
  feature({
    id: 'portwatch:port3',
    kind: 'regular',
    name: 'Europoort Terminal',
    lat: 51.96,
    lon: 4.0,
    props: { vessels: 900, tanker: 900 },
  }),
  // Another Newport, an ocean away from the indexed one.
  feature({
    id: 'portwatch:port4',
    kind: 'minor',
    name: 'Newport',
    lat: 44.63,
    lon: -124.05,
    props: { country: 'United States', vessels: 120 },
  }),
];
const ports = () =>
  fakeMarine({
    'nga-wpi': { label: INDEX, features: indexed },
    'portwatch-ports': { label: TRAFFIC, features: counted },
  });
const dutchCoast = { bbox: [3.5, 51.5, 5, 53] };

test('ports in an area join the index to the traffic counts, nearest first', async () => {
  const marine = ports();
  const result = await catalogOver(marine).call('find_ports', {
    area: dutchCoast,
  });
  assert.equal(
    result.summary,
    '4 ports in the requested box; busiest Rotterdam (28000 cargo ship calls a year).',
  );
  assert.deepEqual(
    marine.calls.map((call) => [call.dataset, call.params.bbox]),
    [
      ['nga-wpi', '3.5,51.5,5,53'],
      ['portwatch-ports', '3.5,51.5,5,53'],
    ],
  );
  assert.deepEqual(
    result.data.rows.map((row) => [row.name, row.source]),
    [
      ['Scheveningen', INDEX],
      ['IJmuiden', `${INDEX} + ${TRAFFIC}`],
      ['Europoort Terminal', TRAFFIC],
      ['Rotterdam', `${INDEX} + ${TRAFFIC}`],
    ],
  );
  const rotterdam = result.data.rows.at(-1);
  assert.deepEqual(rotterdam, {
    id: 'wpi:1',
    name: 'Rotterdam',
    kind: 'port',
    // The index places the port and names its country and code.
    lat: 51.9,
    lon: 4.48,
    distance_km: rotterdam.distance_km,
    country: 'Netherlands',
    locode: 'NL RTM',
    harbor_size: 'large',
    water_body: 'North Sea',
    harbor_type: 'River (Natural)',
    shelter: 'Good',
    channel_depth_m: 23,
    max_vessel_draft_m: 22.6,
    facilities: 'container, ro-ro, oil terminal',
    pilotage_compulsory: 'Yes',
    traffic: 'major',
    cargo_ship_calls_per_year: {
      total: 28000,
      container: 9000,
      dry_bulk: 2500,
      general_cargo: 4000,
      roro: 1500,
      tanker: 11000,
    },
    top_industry: 'Mineral Products',
    national_import_share_pct: 30.5,
    national_export_share_pct: 25.1,
    source: `${INDEX} + ${TRAFFIC}`,
    url: WPI_URL,
    traffic_url: 'https://portwatch.imf.org/pages/port1',
  });
  assert.ok(rotterdam.distance_km > 40 && rotterdam.distance_km < 45);
  // A port only PortWatch counts takes what PortWatch knows.
  const [, ijmuiden, europoort] = result.data.rows;
  assert.equal(ijmuiden.country, 'The Netherlands');
  assert.equal(ijmuiden.harbor_size, undefined);
  assert.deepEqual(europoort.cargo_ship_calls_per_year, {
    total: 900,
    tanker: 900,
  });
  assert.equal(europoort.id, 'portwatch:port3');
  assert.deepEqual(
    [result.data.total, result.data.returned, result.data.truncated],
    [4, 4, false],
  );
  assert.deepEqual(result.data.view.layers, ['sea-ports', 'sea-port-traffic']);
  assert.deepEqual(
    result.data.sources.map((source) => [source.name, source.count]),
    [
      [INDEX, 3],
      [TRAFFIC, 3],
    ],
  );
});

test('ports are found by name or UN/LOCODE, and same-named ports far apart stay two', async () => {
  const catalog = catalogOver(ports());
  const named = await catalog.call('find_ports', { name: 'newport' });
  assert.equal(
    named.summary,
    '2 ports matching "newport"; busiest Newport (120 cargo ship calls a year).',
  );
  assert.deepEqual(
    named.data.rows.map((row) => [row.id, row.country]),
    [
      ['portwatch:port4', 'United States'],
      ['wpi:4', 'United Kingdom'],
    ],
  );
  // The globe, as there is no area to frame.
  assert.equal(named.data.view.camera.altitude_m, 15_000_000);

  const coded = await catalog.call('find_ports', { name: 'nl rtm' });
  assert.deepEqual(
    coded.data.rows.map((row) => [row.name, row.traffic]),
    [['Rotterdam', 'major']],
  );
});

test('with nothing to narrow them, ports come busiest first and by harbor size', async () => {
  const catalog = catalogOver(ports());
  const world = await catalog.call('find_ports', { limit: 3 });
  assert.equal(
    world.summary,
    '6 ports worldwide; busiest Rotterdam (28000 cargo ship calls a year).',
  );
  assert.deepEqual(
    world.data.rows.map((row) => row.name),
    ['Rotterdam', 'IJmuiden', 'Europoort Terminal'],
  );
  assert.deepEqual(
    [world.data.total, world.data.returned, world.data.truncated],
    [6, 3, true],
  );
  const sized = await catalog.call('find_ports', {
    min_harbor_size: 'medium',
  });
  assert.equal(
    sized.summary,
    '2 ports worldwide with a medium or larger harbor; busiest Rotterdam (28000 cargo ship calls a year).',
  );
  assert.deepEqual(
    sized.data.rows.map((row) => [row.name, row.harbor_size]),
    [
      ['Rotterdam', 'large'],
      ['Newport', 'medium'],
    ],
  );
});

test('one port source failing leaves the other, and both failing is an error', async () => {
  const half = await catalogOver(
    fakeMarine({
      'nga-wpi': neverLoaded('World Port Index file missing from archive'),
      'portwatch-ports': { label: TRAFFIC, features: counted },
    }),
  ).call('find_ports', { area: dutchCoast });
  assert.equal(
    half.summary,
    'At least 3 ports in the requested box; busiest Rotterdam (28000 cargo ship calls a year).' +
      ' No answer from nga-wpi.',
  );
  assert.deepEqual(half.data.sources[0], {
    dataset: 'nga-wpi',
    name: 'nga-wpi',
    error: 'World Port Index file missing from archive',
  });
  await assert.rejects(
    catalogOver(fakeMarine({ 'nga-wpi': httpError(502) })).call('find_ports', {
      area: dutchCoast,
    }),
    (error) =>
      error.code === 'unavailable' &&
      /Sea data is unavailable/.test(error.message),
  );
  await assert.rejects(
    catalogOver(ports()).call('find_ports', { min_harbor_size: 'huge' }),
    (error) => error.code === 'invalid_arguments',
  );
});

const DAY = Date.UTC(2026, 4, 31);
const straits = [
  feature({
    id: 'chokepoint:chokepoint1',
    kind: 'chokepoint',
    name: 'Suez Canal',
    lat: 30.5,
    lon: 32.3,
    time: DAY,
    url: 'https://portwatch.imf.org/pages/chokepoint1',
    props: {
      transits: 37,
      weekAverage: 44.3,
      change: -16,
      tanker: 11,
      container: 15,
      dryBulk: 6,
      capacity: 1995198,
      day: '2026-05-31',
      yearVessels: 19787,
      topIndustry: 'Mineral Products',
    },
  }),
  feature({
    id: 'chokepoint:chokepoint5',
    kind: 'chokepoint',
    name: 'Malacca Strait',
    lat: 2.5,
    lon: 101.5,
    time: DAY,
    props: { transits: 212, weekAverage: 205.1, change: 3, day: '2026-05-31' },
  }),
  // Counted, but not yet for the latest day.
  feature({
    id: 'chokepoint:chokepoint9',
    kind: 'chokepoint',
    name: 'Strait of Gibraltar',
    lat: 35.95,
    lon: -5.6,
  }),
];
const events = [
  feature({
    id: 'disruption:1',
    kind: 'orange',
    name: 'Tropical storm near the Philippines',
    lat: 14,
    lon: 123,
    time: Date.UTC(2026, 4, 20),
    props: {
      type: 'Tropical Cyclone',
      alert: 'Orange',
      country: 'Philippines',
      portsAffected: 4,
      from: Date.UTC(2026, 4, 20),
      to: Date.UTC(2026, 4, 23),
    },
  }),
  feature({
    id: 'disruption:2',
    kind: 'green',
    name: 'Earthquake in Indonesia',
    lat: -2,
    lon: 120,
    time: Date.UTC(2026, 4, 28),
    props: { type: 'Earthquake', alert: 'Green', from: Date.UTC(2026, 4, 28) },
  }),
];
const chokepoints = () =>
  fakeMarine({
    'portwatch-chokepoints': {
      label: 'IMF PortWatch chokepoints',
      features: straits,
    },
    'portwatch-disruptions': {
      label: 'IMF PortWatch disruptions',
      features: events,
    },
  });

test('chokepoints come busiest first, with recent disruptions newest first', async () => {
  const marine = chokepoints();
  const result = await catalogOver(marine).call('get_chokepoints', {});
  assert.equal(
    result.summary,
    '3 chokepoints; most cargo ships on the latest day counted: Malacca ' +
      'Strait (212), Suez Canal (37). 2 recent port disruption events on record.',
  );
  // Whole-world datasets: asked with no query.
  assert.deepEqual(marine.calls, [
    { dataset: 'portwatch-chokepoints', params: null },
    { dataset: 'portwatch-disruptions', params: null },
  ]);
  assert.deepEqual(
    result.data.rows.map((row) => row.name),
    ['Malacca Strait', 'Suez Canal', 'Strait of Gibraltar'],
  );
  assert.deepEqual(result.data.rows[1], {
    id: 'chokepoint:chokepoint1',
    name: 'Suez Canal',
    kind: 'chokepoint',
    lat: 30.5,
    lon: 32.3,
    day: '2026-05-31',
    transits: 37,
    week_average: 44.3,
    change_pct: -16,
    tanker: 11,
    container: 15,
    dry_bulk: 6,
    transits_per_year: 19787,
    top_industry: 'Mineral Products',
    source: 'IMF PortWatch chokepoints',
    url: 'https://portwatch.imf.org/pages/chokepoint1',
  });
  assert.deepEqual(result.data.disruptions, {
    total: 2,
    returned: 2,
    truncated: false,
    rows: [
      {
        id: 'disruption:2',
        name: 'Earthquake in Indonesia',
        kind: 'green',
        lat: -2,
        lon: 120,
        event: 'Earthquake',
        alert: 'Green',
        from: '2026-05-28T00:00:00.000Z',
        source: 'IMF PortWatch disruptions',
      },
      {
        id: 'disruption:1',
        name: 'Tropical storm near the Philippines',
        kind: 'orange',
        lat: 14,
        lon: 123,
        event: 'Tropical Cyclone',
        alert: 'Orange',
        country: 'Philippines',
        ports_affected: 4,
        from: '2026-05-20T00:00:00.000Z',
        to: '2026-05-23T00:00:00.000Z',
        source: 'IMF PortWatch disruptions',
      },
    ],
  });
  assert.deepEqual(result.data.view.layers, ['sea-chokepoints']);
  assert.equal(result.data.view.camera.altitude_m, 15_000_000);
});

test('one chokepoint by name is told against its week and framed', async () => {
  const result = await catalogOver(chokepoints()).call('get_chokepoints', {
    name: 'suez',
  });
  assert.equal(
    result.summary,
    'Suez Canal: 37 cargo ships on 2026-05-31, 16% below the week before.' +
      ' 2 recent port disruption events on record.',
  );
  assert.equal(result.data.total, 1);
  assert.deepEqual(
    [
      result.data.view.camera.lat,
      result.data.view.camera.lon,
      result.data.view.camera.altitude_m,
    ],
    [30.5, 32.3, 1_500_000],
  );
  const quiet = await catalogOver(chokepoints()).call('get_chokepoints', {
    name: 'Gibraltar',
  });
  assert.match(quiet.summary, /^Strait of Gibraltar: no transit count\./);
});

test('an unknown chokepoint and a missing count are errors, missing disruptions are not', async () => {
  await assert.rejects(
    catalogOver(chokepoints()).call('get_chokepoints', { name: 'Atlantis' }),
    (error) =>
      error.code === 'invalid_arguments' &&
      /No chokepoint matches "Atlantis"/.test(error.message),
  );
  // Disruptions alone do not answer a question about chokepoints.
  await assert.rejects(
    catalogOver(
      fakeMarine({
        'portwatch-chokepoints': httpError(502),
        'portwatch-disruptions': events,
      }),
    ).call('get_chokepoints', {}),
    (error) =>
      error.code === 'unavailable' &&
      /portwatch-chokepoints: Sea data unavailable \(HTTP 502\)/.test(
        error.message,
      ),
  );
  const counted = await catalogOver(
    fakeMarine({ 'portwatch-chokepoints': straits }),
  ).call('get_chokepoints', {});
  assert.deepEqual(counted.data.disruptions, {
    total: null,
    returned: 0,
    truncated: null,
    rows: [],
  });
  assert.match(counted.summary, /No answer from portwatch-disruptions\.$/);
});

test('slow disruptions do not hold the chokepoint counts back', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const answering = chokepoints();
  const marine = {
    getDataset: (dataset, options) =>
      dataset === 'portwatch-disruptions'
        ? new Promise(() => {})
        : answering.getDataset(dataset, options),
  };
  const reading = catalogOver(marine).call('get_chokepoints', {});
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(8_000);
  const result = await reading;
  assert.equal(result.data.total, 3);
  assert.equal(result.data.disruptions.total, null);
  assert.match(
    result.summary,
    / portwatch-disruptions did not answer in time: ask again shortly\.$/,
  );
});
