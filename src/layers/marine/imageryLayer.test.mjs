import assert from 'node:assert/strict';
import test from 'node:test';
import * as Cesium from 'cesium';
import { NO_IMAGERY_HOST } from '../../maps/imageryHost.js';
import { SEA_IMAGERY_LAYERS } from './catalog.js';
import {
  createMarineImageryLayer,
  createSeaImageryProvider,
  seaImageryTime,
} from './imageryLayer.js';

const NOW = Date.parse('2026-11-02T12:00:00Z');

// ── The day a dated service is asked for ──────────────────────────────────

test('a service is asked for its newest day unless the layer wants an older one', () => {
  assert.equal(seaImageryTime('default', NOW), 'default');
  assert.equal(seaImageryTime(undefined, NOW), 'default');
  assert.equal(seaImageryTime('yesterday', NOW), '2026-11-01');
  assert.equal(seaImageryTime('two-days-ago', NOW), '2026-10-31');
  for (const unknown of ['tomorrow', 'today', '', null, 1, 'YESTERDAY'])
    assert.equal(seaImageryTime(unknown, NOW), 'default', String(unknown));
});

test('an older day is counted back in UTC, across months and years', () => {
  const at = (iso) => Date.parse(iso);
  assert.equal(
    seaImageryTime('yesterday', at('2026-03-01T00:30:00Z')),
    '2026-02-28',
  );
  assert.equal(
    seaImageryTime('two-days-ago', at('2028-03-01T23:59:59Z')),
    '2028-02-28',
  );
  assert.equal(
    seaImageryTime('yesterday', at('2028-03-01T00:00:00Z')),
    '2028-02-29',
    'a leap day',
  );
  assert.equal(
    seaImageryTime('two-days-ago', at('2027-01-01T00:00:00Z')),
    '2026-12-30',
  );
  // Late evening west of Greenwich is already the next day in UTC.
  assert.equal(
    seaImageryTime('yesterday', at('2026-11-02T20:30:00-08:00')),
    '2026-11-02',
  );
});

test('without a clock handed in, the day is counted from now', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  assert.equal(seaImageryTime('yesterday'), '2026-11-01');
  assert.equal(seaImageryTime(), 'default');
});

// ── The provider a descriptor names ───────────────────────────────────────

/** A stand-in Cesium that records what each provider was built with. */
function fakeCesium() {
  class GeographicTilingScheme {}
  class WebMercatorTilingScheme {}
  class WebMapServiceImageryProvider {
    constructor(options) {
      this.options = options;
    }
  }
  class UrlTemplateImageryProvider {
    constructor(options) {
      this.options = options;
    }
  }
  return {
    GeographicTilingScheme,
    WebMercatorTilingScheme,
    WebMapServiceImageryProvider,
    UrlTemplateImageryProvider,
    Rectangle: { fromDegrees: (...degrees) => ({ degrees }) },
  };
}

/** A provider's options without its tiling scheme, which is checked by type. */
const plain = ({ tilingScheme: _tilingScheme, ...options }) => options;

test('a tile template becomes a URL template provider with the defaults', () => {
  const cesium = fakeCesium();
  const provider = createSeaImageryProvider(
    {
      url: 'https://tiles.example.test/seamark/{z}/{x}/{y}.png',
      credit: 'Fixture Chart Office',
    },
    cesium,
    NOW,
  );
  assert.ok(provider instanceof cesium.UrlTemplateImageryProvider);
  assert.ok(
    provider.options.tilingScheme instanceof cesium.WebMercatorTilingScheme,
  );
  assert.deepEqual(plain(provider.options), {
    credit: 'Fixture Chart Office',
    url: 'https://tiles.example.test/seamark/{z}/{x}/{y}.png',
    tileWidth: 256,
    tileHeight: 256,
    hasAlphaChannel: true,
    enablePickFeatures: false,
  });
});

test('a template’s levels, extent, tile size, hosts and opacity are passed on', () => {
  const cesium = fakeCesium();
  const provider = createSeaImageryProvider(
    {
      url: 'https://{s}.tiles.example.test/depth/{z}/{y}/{x}',
      scheme: 'geographic',
      bounds: [-45, 20, 70, 85],
      minimumLevel: 0,
      maximumLevel: 10,
      tileSize: 512,
      subdomains: ['a', 'b'],
      opaque: true,
      credit: 'Fixture Bathymetry Group',
      // Not the provider's business:
      alpha: 0.6,
      order: 10,
      creditText: 'Fixture',
    },
    cesium,
    NOW,
  );
  assert.ok(
    provider.options.tilingScheme instanceof cesium.GeographicTilingScheme,
  );
  assert.deepEqual(plain(provider.options), {
    rectangle: { degrees: [-45, 20, 70, 85] },
    minimumLevel: 0,
    maximumLevel: 10,
    credit: 'Fixture Bathymetry Group',
    url: 'https://{s}.tiles.example.test/depth/{z}/{y}/{x}',
    subdomains: ['a', 'b'],
    tileWidth: 512,
    tileHeight: 512,
    hasAlphaChannel: false,
    enablePickFeatures: false,
  });
});

test('levels that are not numbers are left to the provider’s own defaults', () => {
  const cesium = fakeCesium();
  for (const level of [undefined, null, Number.NaN, '7', Infinity]) {
    const { options } = createSeaImageryProvider(
      {
        url: 'https://tiles.example.test/{z}/{y}/{x}',
        minimumLevel: level,
        maximumLevel: level,
        bounds: '-45,20,70,85',
        opaque: 'yes',
      },
      cesium,
      NOW,
    );
    assert.ok(!('minimumLevel' in options), String(level));
    assert.ok(!('maximumLevel' in options), String(level));
    assert.ok(!('rectangle' in options), 'bounds must be a list');
    assert.equal(options.hasAlphaChannel, true, 'only `true` is opaque');
  }
});

test('a dated template is asked for the day its layer wants', () => {
  const cesium = fakeCesium();
  const urlFor = (time, nowMs = NOW) =>
    createSeaImageryProvider(
      {
        url: 'https://tiles.example.test/sst/default/{sea_time}/{z}/{y}/{x}.png',
        ...(time ? { time } : {}),
      },
      cesium,
      nowMs,
    ).options.url;
  assert.equal(
    urlFor(),
    'https://tiles.example.test/sst/default/default/{z}/{y}/{x}.png',
  );
  assert.equal(
    urlFor('yesterday'),
    'https://tiles.example.test/sst/default/2026-11-01/{z}/{y}/{x}.png',
  );
  assert.equal(
    urlFor('two-days-ago', Date.parse('2027-01-01T06:00:00Z')),
    'https://tiles.example.test/sst/default/2026-12-30/{z}/{y}/{x}.png',
  );
});

test('a dated template built without a clock uses today’s', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const { options } = createSeaImageryProvider(
    {
      url: 'https://tiles.example.test/{sea_time}/{z}/{y}/{x}',
      time: 'yesterday',
    },
    fakeCesium(),
  );
  assert.equal(
    options.url,
    'https://tiles.example.test/2026-11-01/{z}/{y}/{x}',
  );
});

test('a WMS service becomes a WMS provider asking for transparent PNG', () => {
  const cesium = fakeCesium();
  const provider = createSeaImageryProvider(
    {
      kind: 'wms',
      url: 'https://wms.example.test/ows',
      layers: 'fixture:boundaries,fixture:limits',
      maximumLevel: 12,
      credit: 'Fixture Marine Institute',
    },
    cesium,
    NOW,
  );
  assert.ok(provider instanceof cesium.WebMapServiceImageryProvider);
  assert.ok(
    provider.options.tilingScheme instanceof cesium.WebMercatorTilingScheme,
  );
  assert.deepEqual(plain(provider.options), {
    maximumLevel: 12,
    credit: 'Fixture Marine Institute',
    url: 'https://wms.example.test/ows',
    layers: 'fixture:boundaries,fixture:limits',
    parameters: { transparent: true, format: 'image/png' },
    enablePickFeatures: false,
    tileWidth: 256,
    tileHeight: 256,
  });
});

test('a WMS layer may add to or change the request parameters', () => {
  const cesium = fakeCesium();
  const { options } = createSeaImageryProvider(
    {
      kind: 'wms',
      url: 'https://wms.example.test/ows',
      layers: 'fixture:surge',
      scheme: 'geographic',
      bounds: [-180, 0, -60, 75],
      minimumLevel: 4,
      tileSize: 512,
      parameters: { format: 'image/png8', styles: 'surge-metres' },
      // A WMS URL is not a template: nothing is substituted in it.
      time: 'yesterday',
      subdomains: ['a'],
      opaque: true,
    },
    cesium,
    NOW,
  );
  assert.ok(options.tilingScheme instanceof cesium.GeographicTilingScheme);
  assert.deepEqual(plain(options), {
    rectangle: { degrees: [-180, 0, -60, 75] },
    minimumLevel: 4,
    credit: undefined,
    url: 'https://wms.example.test/ows',
    layers: 'fixture:surge',
    parameters: {
      transparent: true,
      format: 'image/png8',
      styles: 'surge-metres',
    },
    enablePickFeatures: false,
    tileWidth: 512,
    tileHeight: 512,
  });
});

test('only `wms` is a WMS service: any other kind is a tile template', () => {
  const cesium = fakeCesium();
  for (const kind of [undefined, 'template', 'WMS', 'wmts'])
    assert.ok(
      createSeaImageryProvider(
        { kind, url: 'https://tiles.example.test/{z}/{y}/{x}' },
        cesium,
        NOW,
      ) instanceof cesium.UrlTemplateImageryProvider,
      String(kind),
    );
});

/** A descriptor's own imagery followed by each variant's, as the layer builds them. */
const definitionsOf = (descriptor) => [
  ['', descriptor.imagery],
  ...(descriptor.variants ?? []).flatMap(
    ({ id, label: _label, also = [], ...overrides }) => [
      [` (${id})`, { ...descriptor.imagery, ...overrides }],
      ...also.map((extra) => [` (${id}, also)`, extra]),
    ],
  ),
];

test('every imagery layer and variant in the catalog builds a real provider, with no request made', (t) => {
  const fetches = t.mock.method(globalThis, 'fetch', () => {
    throw new Error('a provider must not fetch when it is built');
  });
  for (const descriptor of SEA_IMAGERY_LAYERS) {
    for (const [suffix, imagery] of definitionsOf(descriptor)) {
      const name = `${descriptor.id}${suffix}`;
      const provider = createSeaImageryProvider(imagery, Cesium, NOW);
      assert.ok(
        provider instanceof
          (imagery.kind === 'wms'
            ? Cesium.WebMapServiceImageryProvider
            : Cesium.UrlTemplateImageryProvider),
        name,
      );
      assert.ok(!String(provider.url).includes('{sea_time}'), name);
      // Cesium writes a template's query out percent-encoded.
      const fixed = (url) => decodeURIComponent(String(url).split('{')[0]);
      assert.ok(fixed(provider.url).startsWith(fixed(imagery.url)), name);
      assert.equal(provider.credit.html, imagery.credit, name);
      assert.equal(provider.enablePickFeatures, false, name);
      assert.equal(provider.tileWidth, imagery.tileSize ?? 256, name);
      assert.equal(provider.tileHeight, imagery.tileSize ?? 256, name);
      assert.equal(provider.minimumLevel, imagery.minimumLevel ?? 0, name);
      assert.equal(provider.maximumLevel, imagery.maximumLevel, name);
      assert.equal(provider.hasAlphaChannel, imagery.opaque !== true, name);
      assert.ok(
        provider.tilingScheme instanceof
          (imagery.scheme === 'geographic'
            ? Cesium.GeographicTilingScheme
            : Cesium.WebMercatorTilingScheme),
        name,
      );
      if (imagery.kind === 'wms')
        assert.equal(provider.layers, imagery.layers, name);
      if (imagery.bounds) {
        const { west, south, east, north } = provider.rectangle;
        assert.deepEqual(
          [west, south, east, north].map((radians) =>
            Number(Cesium.Math.toDegrees(radians).toFixed(6)),
          ),
          imagery.bounds,
          name,
        );
      }
    }
  }
  assert.equal(fetches.mock.callCount(), 0);
});

// ── One imagery layer on the map ──────────────────────────────────────────

const TEMPERATURE = Object.freeze({
  id: 'sea-fixture-temperature',
  name: 'Fixture temperature',
  icon: '≋',
  source: 'Fixture Ocean Service',
  blurb: 'A made-up raster of the sea surface.',
  imagery: Object.freeze({
    url: 'https://tiles.example.test/sst/{sea_time}/{z}/{y}/{x}.png',
    maximumLevel: 7,
    order: 40,
    credit: 'Fixture Ocean Service tiles',
    creditText: 'Fixture Ocean Service',
  }),
  legend: Object.freeze([
    { text: '0 °C', color: '#1e3a8a' },
    { text: '30 °C', color: '#f97316' },
  ]),
});

const DENSITY = Object.freeze({
  id: 'sea-fixture-density',
  name: 'Fixture traffic density',
  icon: '▦',
  source: 'Fixture Density Office',
  blurb: 'Where made-up ships go.',
  imagery: Object.freeze({
    kind: 'wms',
    url: 'https://wms.example.test/ows',
    layers: 'fixture:all',
    bounds: [-45, 20, 70, 85],
    maximumLevel: 11,
    alpha: 0.7,
    order: 50,
    credit: 'Fixture Density Office (CC BY 4.0)',
    creditText: 'Fixture Density',
  }),
  variants: Object.freeze([
    { id: 'all', label: 'All vessels', layers: 'fixture:all' },
    { id: 'cargo', label: 'Cargo', layers: 'fixture:cargo' },
    {
      id: 'west',
      label: 'Western waters',
      kind: 'template',
      url: 'https://tiles.example.test/west/{z}/{y}/{x}',
      bounds: [-180, 5, -60, 72],
      maximumLevel: 13,
      credit: 'Fixture Western Office',
      creditText: 'Fixture West',
    },
  ]),
  legend: Object.freeze([
    { label: 'Busy', color: '#f43f5e' },
    { label: 'Quiet', color: '#1d4ed8' },
  ]),
});

/** An imagery layer collection: the globe's, or a 3D tileset's. */
function fakeCollection({ raisable = true } = {}) {
  const items = [];
  const log = [];
  const collection = {
    items,
    log,
    get length() {
      return items.length;
    },
    get: (index) => items[index],
    addImageryProvider(provider) {
      if (collection.fail) throw collection.fail;
      const layer = { provider, alpha: 1 };
      items.push(layer);
      log.push(['add', provider]);
      return layer;
    },
    remove(layer, destroy) {
      log.push(['remove', layer.provider, destroy]);
      const at = items.indexOf(layer);
      if (at < 0) return false;
      items.splice(at, 1);
      return true;
    },
  };
  if (raisable)
    collection.raiseToTop = (layer) => {
      const at = items.indexOf(layer);
      if (at >= 0) items.splice(at, 1);
      items.push(layer);
      log.push(['raise', layer.provider]);
    };
  return collection;
}

/** The map stack: says which tileset drapes imagery and when the stack changed. */
function fakeController(tileset = null) {
  const listeners = [];
  return {
    tileset,
    listeners,
    getImageryHostTileset() {
      return this.tileset;
    },
    subscribe(listener) {
      listeners.push(listener);
      return () => listeners.splice(listeners.indexOf(listener), 1);
    },
    changed() {
      for (const listener of [...listeners]) listener();
    },
  };
}

/** A scene with a globe to drape on; `sharing` puts a layer on another's scene. */
function fakeScene({ globeShown = true } = {}) {
  const globe = fakeCollection();
  const renders = { count: 0 };
  return {
    globe,
    renders,
    viewer: {
      scene: {
        globe: { show: globeShown },
        requestRender() {
          renders.count += 1;
        },
      },
      imageryLayers: globe,
    },
  };
}

const CESIUM_STAND_IN = Object.freeze({ standIn: true });

function harness({ descriptor = TEMPERATURE, scene = fakeScene() } = {}) {
  const built = [];
  const state = { fail: null };
  const layer = createMarineImageryLayer({
    descriptor,
    cesium: CESIUM_STAND_IN,
    createProvider(imagery, cesium, ...rest) {
      if (state.fail) throw state.fail;
      const provider = {
        imagery,
        cesium,
        rest,
        errorEvent: new Cesium.Event(),
      };
      built.push(provider);
      return provider;
    },
  });
  layer.init(scene.viewer);
  return { layer, built, state, ...scene };
}

test('an imagery layer needs a descriptor with imagery', () => {
  for (const options of [
    undefined,
    {},
    { descriptor: null },
    { descriptor: { imagery: TEMPERATURE.imagery } },
    { descriptor: { id: 'sea-fixture' } },
    { descriptor: { id: '', imagery: TEMPERATURE.imagery } },
  ])
    assert.throws(() => createMarineImageryLayer(options), {
      name: 'TypeError',
      message: 'A sea imagery layer needs an imagery descriptor',
    });
});

test('an imagery layer carries its descriptor’s identity and never refreshes on a timer', () => {
  const { layer } = harness();
  assert.equal(layer.id, 'sea-fixture-temperature');
  assert.equal(layer.name, 'Fixture temperature');
  assert.equal(layer.icon, '≋');
  assert.equal(layer.source, 'Fixture Ocean Service');
  assert.equal(layer.updateInterval, 0);
});

test('a layer starts unmounted and is initialized once', async () => {
  const h = harness();
  assert.deepEqual(h.layer.getStats(), {
    count: 0,
    lastUpdate: null,
    error: null,
    stale: false,
    partial: false,
    sources: [],
  });
  assert.equal(await h.layer.update(), false, 'nothing to do while off');
  assert.deepEqual(h.built, []);
  assert.deepEqual(h.globe.items, []);
  assert.throws(
    () => h.layer.init(h.viewer),
    /sea-fixture-temperature layer is already initialized/,
  );
});

test('a layer switched on before it has a viewer waits for one', async () => {
  const scene = fakeScene();
  const built = [];
  const layer = createMarineImageryLayer({
    descriptor: TEMPERATURE,
    createProvider(imagery) {
      built.push(imagery);
      return {};
    },
  });
  layer.enable();
  assert.deepEqual(built, []);
  assert.equal(layer.getStats().count, 0);
  layer.init(scene.viewer);
  assert.equal(await layer.update(), true);
  assert.equal(scene.globe.items.length, 1);
  assert.equal(layer.getStats().count, 1);
});

test('switching on drapes the service on the globe at the layer’s opacity', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const h = harness();
  let rowChanges = 0;
  h.layer.setRowControlsListener(() => {
    rowChanges += 1;
  });
  h.layer.enable();
  assert.equal(h.built.length, 1);
  assert.equal(h.built[0].imagery, TEMPERATURE.imagery);
  assert.equal(h.built[0].cesium, CESIUM_STAND_IN);
  assert.deepEqual(h.built[0].rest, [], 'the provider reads the clock itself');
  assert.deepEqual(h.globe.items, [{ provider: h.built[0], alpha: 0.8 }]);
  assert.deepEqual(h.layer.getStats(), {
    count: 1,
    lastUpdate: NOW,
    error: null,
    stale: false,
    partial: false,
    sources: [],
  });
  assert.equal(h.renders.count, 1);
  assert.equal(rowChanges, 1);
  // Switching on again mounts nothing twice.
  h.layer.enable();
  assert.equal(h.built.length, 1);
  assert.equal(h.globe.items.length, 1);
});

test('a layer’s own opacity is where it starts', () => {
  const h = harness({ descriptor: DENSITY });
  h.layer.enable();
  assert.equal(h.globe.items[0].alpha, 0.7);
  assert.deepEqual(h.layer.getParams(), { opacity: 0.7, variant: 'all' });
  const opaque = harness({
    descriptor: {
      ...TEMPERATURE,
      imagery: { ...TEMPERATURE.imagery, alpha: 1 },
    },
  });
  opaque.layer.enable();
  assert.equal(opaque.globe.items[0].alpha, 1);
  assert.deepEqual(opaque.layer.getParams(), { opacity: 1 });
});

test('switching off takes the service off the map and lets go of it', async () => {
  const h = harness();
  h.layer.enable();
  const [provider] = h.built;
  h.layer.disable();
  assert.deepEqual(h.globe.items, []);
  assert.deepEqual(h.globe.log.at(-1), ['remove', provider, true]);
  assert.equal(provider.errorEvent.numberOfListeners, 0);
  assert.equal(h.layer.getStats().count, 0);
  assert.equal(h.layer.getStats().error, null);
  assert.equal(h.renders.count, 2, 'the scene is asked to redraw without it');
  assert.equal(await h.layer.update(), false);
  h.layer.disable();
  assert.equal(h.globe.log.length, 2, 'switching off twice removes once');

  // Switched back on it builds a fresh provider.
  h.layer.enable();
  assert.equal(h.built.length, 2);
  assert.deepEqual(h.globe.items, [{ provider: h.built[1], alpha: 0.8 }]);
});

test('an update leaves a mounted layer alone and reports it healthy', async () => {
  const h = harness();
  h.layer.enable();
  assert.equal(await h.layer.update(), true);
  assert.equal(await h.layer.update(), true);
  assert.equal(h.built.length, 1);
  assert.equal(h.globe.log.length, 1);
});

test('a service that cannot be set up is an error on the row, and is tried again', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const h = harness();
  let rowChanges = 0;
  h.layer.setRowControlsListener(() => {
    rowChanges += 1;
  });
  h.state.fail = new Error('The service URL is not a template');
  h.layer.enable();
  assert.deepEqual(h.layer.getStats(), {
    count: 0,
    lastUpdate: null,
    error: 'The service URL is not a template',
    stale: false,
    partial: false,
    sources: [],
  });
  assert.deepEqual(h.globe.items, []);
  assert.equal(rowChanges, 1);
  assert.equal(await h.layer.update(), false);

  // An error with nothing to say still says something.
  h.state.fail = {};
  assert.equal(await h.layer.update(), false);
  assert.equal(h.layer.getStats().error, 'Imagery unavailable');

  h.state.fail = null;
  assert.equal(await h.layer.update(), true);
  assert.equal(h.layer.getStats().error, null);
  assert.equal(h.layer.getStats().count, 1);
  assert.equal(h.layer.getStats().lastUpdate, NOW);
  assert.equal(h.globe.items.length, 1);
});

test('a map that refuses the layer is an error too', async () => {
  const h = harness();
  h.globe.fail = new Error('This collection is destroyed');
  h.layer.enable();
  assert.equal(h.layer.getStats().error, 'This collection is destroyed');
  assert.equal(h.layer.getStats().count, 0);
  h.globe.fail = null;
  assert.equal(await h.layer.update(), true);
  assert.equal(h.layer.getStats().count, 1);
});

// ── Following the map source ──────────────────────────────────────────────

test('a map source that cannot drape imagery is explained on the row', async () => {
  const scene = fakeScene({ globeShown: false });
  const h = harness({ scene });
  let rowChanges = 0;
  h.layer.setRowControlsListener(() => {
    rowChanges += 1;
  });
  h.layer.enable();
  assert.deepEqual(h.built, [], 'no provider is built for nowhere');
  assert.deepEqual(h.layer.getStats(), {
    count: 0,
    lastUpdate: null,
    error: null,
    stale: false,
    partial: false,
    sources: [],
    hint: NO_IMAGERY_HOST,
  });
  assert.equal(
    h.layer.getRowControls().info,
    'Hidden by this map source · choose a globe map',
  );
  assert.equal(rowChanges, 1);
  assert.equal(await h.layer.update(), true, 'hidden is not broken');

  // Switched off, the row goes back to its credit.
  h.layer.disable();
  assert.ok(!('hint' in h.layer.getStats()));
  assert.equal(h.layer.getRowControls().info, 'Fixture Ocean Service');
});

test('the layer moves with the map source: globe, 3D tiles, and back', () => {
  const scene = fakeScene();
  const h = harness({ scene });
  const tiles = fakeCollection();
  const controller = fakeController();
  h.layer.attachMapStackController(controller);
  assert.equal(controller.listeners.length, 1);
  h.layer.enable();
  assert.equal(h.globe.items.length, 1);

  // A 3D-tiles source hides the globe and drapes on its tileset.
  scene.viewer.scene.globe.show = false;
  controller.tileset = { imageryLayers: tiles, isDestroyed: () => false };
  controller.changed();
  assert.deepEqual(h.globe.items, []);
  assert.deepEqual(h.globe.log.at(-1), ['remove', h.built[0], true]);
  assert.deepEqual(tiles.items, [{ provider: h.built[1], alpha: 0.8 }]);
  assert.equal(h.built[0].errorEvent.numberOfListeners, 0);
  assert.equal(h.layer.getStats().count, 1);

  // The same source telling us again changes nothing.
  controller.changed();
  assert.equal(h.built.length, 2);

  // A source with nowhere to drape.
  controller.tileset = null;
  controller.changed();
  assert.deepEqual(tiles.items, []);
  assert.equal(h.layer.getStats().hint, NO_IMAGERY_HOST);
  assert.equal(h.layer.getStats().count, 0);

  // Back to a globe map.
  scene.viewer.scene.globe.show = true;
  controller.changed();
  assert.deepEqual(h.globe.items, [{ provider: h.built[2], alpha: 0.8 }]);
  assert.ok(!('hint' in h.layer.getStats()));
  assert.equal(h.layer.getRowControls().info, 'Fixture Ocean Service');
});

test('a globe that shows wins over a tileset; a destroyed tileset hosts nothing', () => {
  const scene = fakeScene();
  const h = harness({ scene });
  const tiles = fakeCollection();
  const controller = fakeController({
    imageryLayers: tiles,
    isDestroyed: () => false,
  });
  h.layer.attachMapStackController(controller);
  h.layer.enable();
  assert.equal(h.globe.items.length, 1);
  assert.deepEqual(tiles.items, []);

  scene.viewer.scene.globe.show = false;
  controller.tileset = { imageryLayers: tiles, isDestroyed: () => true };
  controller.changed();
  assert.deepEqual(tiles.items, []);
  assert.equal(h.layer.getStats().hint, NO_IMAGERY_HOST);
});

test('a map source change while the layer is off waits until it is on', async () => {
  const scene = fakeScene();
  const h = harness({ scene });
  const tiles = fakeCollection();
  const controller = fakeController();
  h.layer.attachMapStackController(controller);
  scene.viewer.scene.globe.show = false;
  controller.tileset = { imageryLayers: tiles };
  controller.changed();
  assert.deepEqual(h.built, []);
  h.layer.enable();
  assert.equal(tiles.items.length, 1);
  assert.deepEqual(h.globe.items, []);
});

test('an update catches a host that changed without a word', async () => {
  const scene = fakeScene();
  const h = harness({ scene });
  const tiles = fakeCollection();
  h.layer.attachMapStackController({
    getImageryHostTileset: () => ({ imageryLayers: tiles }),
  });
  h.layer.enable();
  scene.viewer.scene.globe.show = false;
  assert.equal(await h.layer.update(), true);
  assert.deepEqual(h.globe.items, []);
  assert.equal(tiles.items.length, 1);
});

test('the layer subscribes to one map stack and lets go of it when destroyed', () => {
  const h = harness();
  const first = fakeController();
  const second = fakeController();
  h.layer.attachMapStackController(first);
  h.layer.attachMapStackController(second);
  assert.equal(first.listeners.length, 1);
  assert.equal(second.listeners.length, 0, 'the first one stays');
  h.layer.destroy();
  assert.equal(first.listeners.length, 0);
  // Nothing and non-controllers are accepted without complaint.
  const other = harness();
  for (const value of [null, undefined, {}, { subscribe: 'yes' }])
    other.layer.attachMapStackController(value);
  other.layer.enable();
  assert.equal(other.globe.items.length, 1);
});

test('where to drape is asked with the viewer and the stack’s tileset', () => {
  const scene = fakeScene();
  const tileset = { imageryLayers: fakeCollection() };
  const asked = [];
  const elsewhere = fakeCollection();
  const layer = createMarineImageryLayer({
    descriptor: TEMPERATURE,
    resolveHost(query) {
      asked.push(query);
      return { collection: elsewhere, kind: 'tileset' };
    },
    createProvider: () => ({}),
  });
  layer.init(scene.viewer);
  layer.enable();
  assert.deepEqual(asked, [{ viewer: scene.viewer, tileset: null }]);
  assert.equal(elsewhere.items.length, 1);
  assert.deepEqual(
    scene.globe.items,
    [],
    'the resolver decides, not the layer',
  );

  layer.attachMapStackController({ getImageryHostTileset: () => tileset });
  layer.disable();
  layer.enable();
  assert.equal(asked.at(-1).tileset, tileset);
  assert.equal(asked.at(-1).viewer, scene.viewer);
});

// ── Opacity and variants ──────────────────────────────────────────────────

test('opacity is set from the row and kept when the layer is remounted', () => {
  const h = harness();
  let rowChanges = 0;
  h.layer.enable();
  h.layer.setRowControlsListener(() => {
    rowChanges += 1;
  });
  h.layer.setParams({ opacity: 0.4 });
  assert.equal(h.globe.items[0].alpha, 0.4);
  assert.deepEqual(h.layer.getParams(), { opacity: 0.4 });
  assert.equal(h.built.length, 1, 'opacity never rebuilds the provider');
  assert.equal(rowChanges, 1);
  assert.equal(h.renders.count, 2);

  h.layer.disable();
  h.layer.setParams({ opacity: 1 });
  assert.deepEqual(h.layer.getParams(), { opacity: 1 }, 'kept while off');
  h.layer.enable();
  assert.equal(h.globe.items[0].alpha, 1);
});

test('an opacity outside (0, 1] is ignored', () => {
  const h = harness();
  h.layer.enable();
  h.layer.setParams({ opacity: 0.4 });
  for (const opacity of [
    0,
    -0.2,
    1.01,
    40,
    Number.NaN,
    Infinity,
    null,
    '',
    'half',
    {},
    undefined,
  ]) {
    h.layer.setParams({ opacity });
    assert.equal(h.layer.getParams().opacity, 0.4, String(opacity));
    assert.equal(h.globe.items[0].alpha, 0.4, String(opacity));
  }
  h.layer.setParams();
  h.layer.setParams({});
  assert.equal(h.layer.getParams().opacity, 0.4);
  // A share link carries text.
  h.layer.setParams({ opacity: '0.7' });
  assert.equal(h.layer.getParams().opacity, 0.7);
  h.layer.setParams({ opacity: 1 });
  assert.equal(h.globe.items[0].alpha, 1, 'fully opaque is allowed');
});

test('the row offers the layer’s own opacity between a faint and a solid one, and marks the one in use', () => {
  const h = harness();
  const opacityChips = () =>
    h.layer.getRowControls().chips.map(({ id, label, active, params }) => ({
      id,
      label,
      active,
      params,
    }));
  assert.deepEqual(opacityChips(), [
    { id: 'opacity-40', label: '40%', active: false, params: { opacity: 0.4 } },
    { id: 'opacity-80', label: '80%', active: true, params: { opacity: 0.8 } },
    { id: 'opacity-100', label: '100%', active: false, params: { opacity: 1 } },
  ]);
  for (const [opacity, expected] of [
    [0.4, [true, false, false]],
    [0.8, [false, true, false]],
    [1, [false, false, true]],
    [0.805, [false, true, false]],
    [0.7, [false, false, false]],
  ]) {
    h.layer.setParams({ opacity });
    assert.deepEqual(
      opacityChips().map((chip) => chip.active),
      expected,
      String(opacity),
    );
  }
  // Each chip's own params select it.
  for (const chip of opacityChips()) {
    h.layer.setParams(chip.params);
    assert.deepEqual(
      opacityChips()
        .filter((entry) => entry.active)
        .map((entry) => entry.id),
      [chip.id],
    );
  }
});

test('a layer that is solid or faint by itself offers a step between the two', () => {
  for (const alpha of [1, 0.4, 0.3]) {
    const { layer } = harness({
      descriptor: {
        ...TEMPERATURE,
        imagery: { ...TEMPERATURE.imagery, alpha },
      },
    });
    assert.deepEqual(
      layer.getRowControls().chips.map((chip) => chip.label),
      ['40%', '70%', '100%'],
      String(alpha),
    );
  }
});

test('every layer of the catalog opens with its opacity marked, and can return to it', () => {
  for (const descriptor of SEA_IMAGERY_LAYERS) {
    const { layer } = harness({ descriptor });
    const marked = () =>
      layer
        .getRowControls()
        .chips.filter((chip) => chip.id.startsWith('opacity-') && chip.active);
    const opening = marked();
    assert.equal(opening.length, 1, descriptor.id);
    layer.setParams({ opacity: 0.4 });
    layer.setParams(opening[0].params);
    assert.deepEqual(marked(), opening, descriptor.id);
    assert.equal(
      layer.getParams().opacity,
      descriptor.imagery.alpha,
      descriptor.id,
    );
  }
});

test('a layer with variants starts on the first and builds it over the base definition', () => {
  const h = harness({ descriptor: DENSITY });
  h.layer.enable();
  assert.deepEqual(h.layer.getParams(), { opacity: 0.7, variant: 'all' });
  assert.deepEqual(h.built[0].imagery, DENSITY.imagery);
  assert.deepEqual(
    h.layer
      .getRowControls()
      .chips.filter((chip) => chip.id.startsWith('variant-')),
    [
      {
        id: 'variant-all',
        label: 'All vessels',
        active: true,
        params: { variant: 'all' },
      },
      {
        id: 'variant-cargo',
        label: 'Cargo',
        active: false,
        params: { variant: 'cargo' },
      },
      {
        id: 'variant-west',
        label: 'Western waters',
        active: false,
        params: { variant: 'west' },
      },
    ],
  );
  assert.deepEqual(
    h.layer.getRowControls().chips.map((chip) => chip.id),
    [
      'variant-all',
      'variant-cargo',
      'variant-west',
      'opacity-40',
      'opacity-70',
      'opacity-100',
    ],
  );
});

test('choosing a variant swaps the service in place', () => {
  const h = harness({ descriptor: DENSITY });
  let rowChanges = 0;
  h.layer.enable();
  h.layer.setRowControlsListener(() => {
    rowChanges += 1;
  });
  h.layer.setParams({ variant: 'cargo' });
  assert.equal(h.built.length, 2);
  assert.deepEqual(h.built[1].imagery, {
    ...DENSITY.imagery,
    layers: 'fixture:cargo',
  });
  assert.ok(!('id' in h.built[1].imagery) && !('label' in h.built[1].imagery));
  assert.deepEqual(h.globe.items, [{ provider: h.built[1], alpha: 0.7 }]);
  assert.deepEqual(h.globe.log.slice(1), [
    ['remove', h.built[0], true],
    ['add', h.built[1]],
  ]);
  assert.equal(h.built[0].errorEvent.numberOfListeners, 0);
  assert.equal(h.built[1].errorEvent.numberOfListeners, 1);
  assert.deepEqual(h.layer.getParams(), { opacity: 0.7, variant: 'cargo' });
  assert.deepEqual(
    h.layer
      .getRowControls()
      .chips.filter((chip) => chip.active)
      .map((chip) => chip.id),
    ['variant-cargo', 'opacity-70'],
  );
  assert.ok(rowChanges >= 1);

  // A variant may be a different kind of service altogether.
  h.layer.setParams({ variant: 'west' });
  assert.deepEqual(h.built[2].imagery, {
    ...DENSITY.imagery,
    kind: 'template',
    url: 'https://tiles.example.test/west/{z}/{y}/{x}',
    bounds: [-180, 5, -60, 72],
    maximumLevel: 13,
    credit: 'Fixture Western Office',
    creditText: 'Fixture West',
  });
  assert.equal(h.globe.items.length, 1);
});

/** The density fixture, its first choice drawing a second office's tiles as well. */
const TWO_OFFICES = Object.freeze({
  ...DENSITY,
  variants: Object.freeze([
    {
      ...DENSITY.variants[0],
      also: [
        {
          kind: 'template',
          url: 'https://tiles.example.test/west/{z}/{y}/{x}',
          bounds: [-180, 5, -60, 72],
          credit: 'Fixture Western Office',
          creditText: 'Fixture West',
        },
      ],
    },
    DENSITY.variants[1],
  ]),
});

test('a choice may draw a second service, which comes and goes with the first', () => {
  const tileset = { imageryLayers: fakeCollection() };
  const controller = fakeController(null);
  const h = harness({ descriptor: TWO_OFFICES });
  h.layer.attachMapStackController(controller);
  h.layer.enable();
  assert.deepEqual(
    h.built.map((provider) => provider.imagery.url),
    [
      'https://wms.example.test/ows',
      'https://tiles.example.test/west/{z}/{y}/{x}',
    ],
  );
  assert.deepEqual(h.globe.items, [
    { provider: h.built[0], alpha: 0.7 },
    { provider: h.built[1], alpha: 0.7 },
  ]);
  assert.equal(h.layer.getStats().count, 1, 'one layer, however many services');
  assert.equal(
    h.layer.getRowControls().info,
    'Fixture Density · Fixture West',
    'both are credited',
  );
  for (const provider of h.built)
    assert.equal(provider.errorEvent.numberOfListeners, 1);

  h.layer.setParams({ opacity: 0.4 });
  assert.deepEqual(
    h.globe.items.map((layer) => layer.alpha),
    [0.4, 0.4],
  );

  // A choice with one service takes both away.
  h.layer.setParams({ variant: 'cargo' });
  assert.deepEqual(h.globe.items, [{ provider: h.built[2], alpha: 0.4 }]);
  assert.equal(h.layer.getRowControls().info, 'Fixture Density');
  for (const provider of h.built.slice(0, 2))
    assert.equal(provider.errorEvent.numberOfListeners, 0);

  // Both follow the map source.
  h.layer.setParams({ variant: 'all' });
  assert.equal(h.globe.items.length, 2);
  h.viewer.scene.globe.show = false;
  controller.tileset = tileset;
  controller.changed();
  assert.equal(h.globe.items.length, 0);
  assert.equal(tileset.imageryLayers.items.length, 2);

  h.layer.disable();
  assert.equal(tileset.imageryLayers.items.length, 0);
});

test('a second service that is refused takes the first down with it', () => {
  const h = harness({ descriptor: TWO_OFFICES });
  const add = h.globe.addImageryProvider;
  let calls = 0;
  h.globe.addImageryProvider = (provider) => {
    calls += 1;
    if (calls === 2) throw new Error('no room');
    return add(provider);
  };
  h.layer.enable();
  assert.deepEqual(h.globe.items, [], 'half a picture is not left on the map');
  assert.equal(h.layer.getStats().error, 'no room');
  assert.equal(h.layer.getStats().count, 0);
  assert.equal(h.built[0].errorEvent.numberOfListeners, 0);
});

test('the variant in use, an unknown one and nonsense change nothing', () => {
  const h = harness({ descriptor: DENSITY });
  h.layer.enable();
  for (const variant of [
    'all',
    'tanker',
    '',
    null,
    undefined,
    1,
    ['cargo'],
    'constructor',
  ]) {
    h.layer.setParams({ variant });
    assert.equal(h.built.length, 1, String(variant));
    assert.equal(h.layer.getParams().variant, 'all', String(variant));
  }
});

test('a variant and an opacity can arrive together, as a share link sends them', () => {
  const h = harness({ descriptor: DENSITY });
  h.layer.enable();
  h.layer.setParams({ variant: 'cargo', opacity: 0.4 });
  assert.deepEqual(h.layer.getParams(), { opacity: 0.4, variant: 'cargo' });
  assert.deepEqual(h.globe.items, [{ provider: h.built[1], alpha: 0.4 }]);
});

test('a variant chosen while the layer is off is the one it comes on with', () => {
  const h = harness({ descriptor: DENSITY });
  h.layer.setParams({ variant: 'cargo' });
  assert.deepEqual(h.built, []);
  assert.equal(h.layer.getParams().variant, 'cargo');
  h.layer.enable();
  assert.equal(h.built.length, 1);
  assert.equal(h.built[0].imagery.layers, 'fixture:cargo');
  // And it survives being switched off and on.
  h.layer.disable();
  h.layer.enable();
  assert.equal(h.built[1].imagery.layers, 'fixture:cargo');
});

test('a layer without variants has none to choose', () => {
  const h = harness();
  h.layer.enable();
  h.layer.setParams({ variant: 'cargo' });
  assert.deepEqual(h.layer.getParams(), { opacity: 0.8 });
  assert.equal(h.built.length, 1);
  assert.ok(
    h.layer
      .getRowControls()
      .chips.every((chip) => chip.id.startsWith('opacity-')),
  );
  // A descriptor whose `variants` is not a list is treated the same.
  const odd = harness({ descriptor: { ...TEMPERATURE, variants: 'all' } });
  odd.layer.enable();
  assert.deepEqual(odd.layer.getParams(), { opacity: 0.8 });
});

test('a variant that fails to mount is an error, and the next one clears it', () => {
  const h = harness({ descriptor: DENSITY });
  h.layer.enable();
  h.state.fail = new Error('No such WMS layer');
  h.layer.setParams({ variant: 'cargo' });
  assert.equal(h.layer.getStats().error, 'No such WMS layer');
  assert.equal(h.layer.getStats().count, 0);
  assert.deepEqual(h.globe.items, [], 'the old variant is not left behind');
  h.state.fail = null;
  h.layer.setParams({ variant: 'west' });
  assert.equal(h.layer.getStats().error, null);
  assert.equal(h.layer.getStats().count, 1);
});

// ── The row: legend and credit ────────────────────────────────────────────

test('the row shows the legend, the short credit and what the layer is', () => {
  const { layer } = harness();
  const { legend, info, infoTitle } = layer.getRowControls();
  assert.deepEqual(legend, [
    {
      label: '0 °C',
      color: '#1e3a8a',
      blurb: 'A made-up raster of the sea surface.',
    },
    { label: '30 °C', color: '#f97316' },
  ]);
  assert.equal(info, 'Fixture Ocean Service');
  assert.equal(infoTitle, 'A made-up raster of the sea surface.');
});

test('a legend entry is either fixed text or a word to translate', () => {
  const { layer } = harness({
    descriptor: {
      ...DENSITY,
      legend: [
        { label: 'Busy', color: '#f43f5e' },
        { text: '100 hours per month', label: 'unused', color: '#fb923c' },
        { text: '', color: '#1d4ed8' },
      ],
    },
  });
  assert.deepEqual(
    layer.getRowControls().legend.map((entry) => entry.label),
    ['Busy', '100 hours per month', ''],
  );
});

test('a layer with no legend, blurb or credit text has an empty row', () => {
  const { layer } = harness({
    descriptor: {
      id: 'sea-fixture-bare',
      imagery: { url: 'https://tiles.example.test/{z}/{y}/{x}' },
    },
  });
  assert.deepEqual(layer.getRowControls().legend, []);
  assert.equal(layer.getRowControls().info, '');
  assert.equal(layer.getRowControls().infoTitle, '');
  assert.equal(layer.getRowControls().chips.length, 3);
  const noBlurb = harness({
    descriptor: { ...TEMPERATURE, blurb: undefined },
  }).layer.getRowControls();
  assert.ok(noBlurb.legend.every((entry) => !('blurb' in entry)));
});

test('the row credits the service the chosen variant draws from', () => {
  const h = harness({ descriptor: DENSITY });
  h.layer.enable();
  assert.equal(h.layer.getRowControls().info, 'Fixture Density');
  h.layer.setParams({ variant: 'west' });
  assert.equal(h.layer.getRowControls().info, 'Fixture West');
});

test('the panel is told when the row changes, and cannot break the layer', () => {
  const h = harness({ descriptor: DENSITY });
  let calls = 0;
  h.layer.setRowControlsListener(() => {
    calls += 1;
  });
  h.layer.enable();
  assert.equal(calls, 1);
  h.layer.setParams({ opacity: 0.4 });
  assert.equal(calls, 2);
  h.layer.setRowControlsListener(() => {
    throw new Error('panel is gone');
  });
  h.layer.setParams({ variant: 'cargo' });
  assert.equal(h.layer.getParams().variant, 'cargo');
  h.layer.setRowControlsListener('not a function');
  h.layer.setParams({ opacity: 1 });
  assert.equal(h.layer.getParams().opacity, 1);
});

// ── Draw order among sea imagery ──────────────────────────────────────────

const ordered = (id, order) => ({
  id,
  imagery: {
    url: `https://tiles.example.test/${id}/{z}/{y}/{x}`,
    ...(order === undefined ? {} : { order }),
  },
});

/** Several layers on one globe; returns each layer and the collection's order. */
function stack(descriptors, collection = fakeCollection()) {
  const scene = {
    viewer: { scene: { globe: { show: true } }, imageryLayers: collection },
  };
  const layers = Object.fromEntries(
    descriptors.map((descriptor) => {
      const layer = createMarineImageryLayer({
        descriptor,
        createProvider: () => ({ name: descriptor.id }),
      });
      layer.init(scene.viewer);
      return [descriptor.id, layer];
    }),
  );
  return {
    layers,
    collection,
    names: () => collection.items.map((item) => item.provider.name),
    raises: () => collection.log.filter(([what]) => what === 'raise').length,
  };
}

test('sea imagery stacks by its place in the catalog, whatever order it is switched on in', () => {
  const s = stack([
    ordered('names', 90),
    ordered('depth', 10),
    ordered('charts', 60),
  ]);
  // The base map was there first and stays underneath.
  s.collection.addImageryProvider({ name: 'base map' });
  s.layers.names.enable();
  s.layers.depth.enable();
  assert.deepEqual(s.names(), ['base map', 'depth', 'names']);
  s.layers.charts.enable();
  assert.deepEqual(s.names(), ['base map', 'depth', 'charts', 'names']);
});

test('layers that are already in order are not shuffled', () => {
  const s = stack([
    ordered('depth', 10),
    ordered('charts', 60),
    ordered('names', 90),
  ]);
  s.layers.depth.enable();
  s.layers.charts.enable();
  // Someone else's overlay, added between ours, is left where it is.
  s.collection.addImageryProvider({ name: 'weather radar' });
  s.layers.names.enable();
  assert.deepEqual(s.names(), ['depth', 'charts', 'weather radar', 'names']);
  assert.equal(s.raises(), 0);
});

test('a layer that says nothing about its place sits in the middle', () => {
  const s = stack([
    ordered('unplaced'),
    ordered('low', 49),
    ordered('high', 51),
  ]);
  s.layers.high.enable();
  s.layers.unplaced.enable();
  s.layers.low.enable();
  assert.deepEqual(s.names(), ['low', 'unplaced', 'high']);
});

test('a layer keeps its place when it is switched off and on or its variant changes', () => {
  const s = stack([
    {
      ...ordered('density', 50),
      variants: [
        { id: 'all', label: 'All' },
        { id: 'cargo', label: 'Cargo', order: 99 },
      ],
    },
    ordered('names', 90),
  ]);
  s.layers.density.enable();
  s.layers.names.enable();
  assert.deepEqual(s.names(), ['density', 'names']);
  s.layers.density.setParams({ variant: 'cargo' });
  assert.deepEqual(s.names(), ['density', 'names'], 'a variant has no say');
  s.layers.density.disable();
  assert.deepEqual(s.names(), ['names']);
  s.layers.density.enable();
  assert.deepEqual(s.names(), ['density', 'names']);
});

test('a collection that cannot reorder still takes the layer', () => {
  const s = stack(
    [ordered('names', 90), ordered('depth', 10)],
    fakeCollection({ raisable: false }),
  );
  s.layers.names.enable();
  s.layers.depth.enable();
  assert.deepEqual(s.names(), ['names', 'depth']);
  assert.equal(s.layers.depth.getStats().error, null);
});

// ── Tiles the service does not have ───────────────────────────────────────

test('a missing tile is not asked for again', () => {
  const h = harness();
  h.layer.enable();
  const [provider] = h.built;
  assert.equal(provider.errorEvent.numberOfListeners, 1);
  const miss = { retry: true, message: 'Failed to obtain image tile' };
  provider.errorEvent.raiseEvent(miss);
  assert.equal(miss.retry, false);
  // An error with no detail is survived.
  provider.errorEvent.raiseEvent(undefined);
  assert.equal(
    h.layer.getStats().error,
    null,
    'a missed tile is not a failure',
  );
  assert.equal(h.layer.getStats().count, 1);
});

test('a provider with no error event is still mounted', () => {
  const scene = fakeScene();
  const layer = createMarineImageryLayer({
    descriptor: TEMPERATURE,
    createProvider: () => ({}),
  });
  layer.init(scene.viewer);
  layer.enable();
  assert.equal(layer.getStats().count, 1);
  layer.disable();
  assert.deepEqual(scene.globe.items, []);
});

// ── Destroying ────────────────────────────────────────────────────────────

test('destroying unmounts the layer and forgets its viewer and listeners', async () => {
  const h = harness();
  const controller = fakeController();
  let calls = 0;
  h.layer.attachMapStackController(controller);
  h.layer.setRowControlsListener(() => {
    calls += 1;
  });
  h.layer.enable();
  h.layer.setParams({ opacity: 0.4 });
  assert.equal(calls, 2);
  h.layer.destroy();
  assert.deepEqual(h.globe.items, []);
  assert.equal(h.built[0].errorEvent.numberOfListeners, 0);
  assert.equal(controller.listeners.length, 0);
  assert.equal(h.layer.getStats().count, 0);
  assert.equal(await h.layer.update(), false);
  h.layer.setParams({ opacity: 0.7 });
  assert.equal(calls, 2, 'the panel is no longer told');
  controller.changed();
  assert.equal(h.built.length, 1);

  // It can be given a viewer again, and remembers how it was set.
  h.layer.init(h.viewer);
  h.layer.enable();
  assert.deepEqual(h.globe.items, [{ provider: h.built[1], alpha: 0.7 }]);
});

test('a collection that is already gone does not stop the layer switching off', () => {
  const h = harness();
  h.layer.enable();
  h.globe.remove = () => {
    throw new Error('This object was destroyed');
  };
  h.layer.disable();
  assert.equal(h.layer.getStats().count, 0);
  h.layer.destroy();
});

// ── Every imagery layer in the catalog ────────────────────────────────────

test('every imagery layer of the catalog mounts, takes each of its variants and unmounts', (t) => {
  const fetches = t.mock.method(globalThis, 'fetch', () => {
    throw new Error('a layer must not fetch when it mounts');
  });
  for (const descriptor of SEA_IMAGERY_LAYERS) {
    const scene = fakeScene();
    const layer = createMarineImageryLayer({ descriptor });
    layer.init(scene.viewer);
    layer.enable();
    const stats = layer.getStats();
    assert.equal(stats.error, null, descriptor.id);
    assert.equal(stats.count, 1, descriptor.id);
    const [mounted] = scene.globe.items;
    assert.equal(mounted.alpha, descriptor.imagery.alpha ?? 0.8, descriptor.id);
    assert.equal(
      mounted.provider.credit.html,
      descriptor.imagery.credit,
      descriptor.id,
    );
    const controls = layer.getRowControls();
    assert.equal(
      controls.chips.length,
      (descriptor.variants?.length ?? 0) + 3,
      descriptor.id,
    );
    assert.equal(
      controls.legend.length,
      descriptor.legend?.length ?? 0,
      descriptor.id,
    );
    for (const entry of controls.legend)
      assert.equal(typeof entry.label, 'string', descriptor.id);
    assert.equal(
      controls.info,
      [descriptor.imagery, ...(descriptor.variants?.[0].also ?? [])]
        .map((service) => service.creditText)
        .join(' · '),
      descriptor.id,
    );
    assert.equal(controls.infoTitle, descriptor.blurb, descriptor.id);

    for (const variant of [...(descriptor.variants ?? [])].reverse()) {
      layer.setParams({ variant: variant.id });
      const name = `${descriptor.id} (${variant.id})`;
      assert.equal(layer.getParams().variant, variant.id, name);
      assert.equal(layer.getStats().error, null, name);
      const services = 1 + (variant.also?.length ?? 0);
      assert.equal(scene.globe.items.length, services, name);
      const { provider } = scene.globe.items[0];
      const kind = variant.kind ?? descriptor.imagery.kind;
      assert.ok(
        provider instanceof
          (kind === 'wms'
            ? Cesium.WebMapServiceImageryProvider
            : Cesium.UrlTemplateImageryProvider),
        name,
      );
      assert.equal(
        provider.credit.html,
        variant.credit ?? descriptor.imagery.credit,
        name,
      );
      if (kind === 'wms')
        assert.equal(
          provider.layers,
          variant.layers ?? descriptor.imagery.layers,
          name,
        );
    }
    layer.disable();
    assert.deepEqual(scene.globe.items, [], descriptor.id);
    layer.destroy();
  }
  assert.equal(fetches.mock.callCount(), 0);
});
