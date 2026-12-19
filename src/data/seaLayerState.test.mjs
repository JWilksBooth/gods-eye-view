import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import test from 'node:test';
import { promisify } from 'node:util';
import { isSeaEdition } from '../edition/index.js';
import { SEA_LAYER_IDS } from '../layers/marine/catalog.js';
import { SEA_PANEL_LAYER_IDS } from '../layers/marine/panel.js';
import {
  LAYER_STATE_REGISTRY,
  LAYER_STATE_TOKEN_ALPHABET,
  LAYER_STATE_TOKEN_RESERVATIONS,
  REGISTERED_LAYER_IDS,
  SEA_EDITION_LAYER_STATE,
  SEA_LAYER_ID_PREFIX,
  SEA_LAYER_STATE_TOKENS,
  nextLayerStateToken,
  nextSeaLayerStateToken,
  seaLayerStateRegistry,
  validateLayerStateRegistry,
  validateSeaLayerStateTokens,
} from './layerState.js';

const run = promisify(execFile);
const REPO_ROOT = new URL('../..', import.meta.url);

const seaIds = Object.keys(SEA_LAYER_STATE_TOKENS);
const seaTokens = Object.values(SEA_LAYER_STATE_TOKENS);
const baseRegistry = LAYER_STATE_REGISTRY.filter(
  (entry) => !entry.id.startsWith(SEA_LAYER_ID_PREFIX),
);

/** The token `index` places below `zz`, as the table counts. */
function tokenBelowTop(index) {
  const size = LAYER_STATE_TOKEN_ALPHABET.length;
  const value = size * size - 1 - index;
  return (
    LAYER_STATE_TOKEN_ALPHABET[Math.floor(value / size)] +
    LAYER_STATE_TOKEN_ALPHABET[value % size]
  );
}

/**
 * Tokens handed out when this test was written. A link carrying one may have
 * been shared, so none may ever change, be reused or be removed. A NEW layer
 * needs no entry here: the table only ever grows at its end.
 */
const ALLOCATED = Object.freeze({
  'sea-ports': 'zz',
  'sea-port-traffic': 'zy',
  'sea-chokepoints': 'zx',
  'sea-marinas': 'zw',
  'sea-platforms': 'zv',
  'sea-wind-farms': 'zu',
  'sea-pipelines': 'zt',
  'sea-seabed-cables': 'zs',
  'sea-wrecks': 'zr',
  'sea-restricted-areas': 'zq',
  'sea-seafloor': 'zp',
  'sea-buoys': 'zo',
  'sea-tides': 'zn',
  'sea-state': 'zm',
  'sea-nav-warnings': 'zl',
  'sea-tsunami': 'zk',
  'sea-spills': 'zj',
  'sea-bathymetry': 'zi',
  'sea-depth-contours': 'zh',
  'sea-surface-temperature': 'zg',
  'sea-temperature-anomaly': 'zf',
  'sea-ice': 'ze',
  'sea-chlorophyll': 'zd',
  'sea-currents': 'zc',
  'sea-wave-height': 'zb',
  'sea-salinity': 'za',
  'sea-level': 'z9',
  'sea-seamarks': 'z8',
  'sea-nautical-charts': 'z7',
  'sea-ocean-names': 'z6',
  'sea-eez': 'z5',
  'sea-traffic-density': 'z4',
  'sea-shipping-lanes': 'z3',
  'sea-lighthouses': 'z2',
  'sea-navaids': 'z1',
  'sea-routing': 'z0',
  'sea-famous-wrecks': 'yz',
  'sea-observing': 'yy',
  'sea-icebergs': 'yx',
  'sea-security': 'yw',
  'sea-rescue': 'yv',
  'sea-protected-areas': 'yu',
  'sea-marine-life': 'yt',
  'sea-storm-surge': 'ys',
  'sea-probe': 'yr',
  'sea-cyclones': 'yq',
  'sea-marine-warnings': 'yp',
  'sea-local-notices': 'yo',
  'sea-whale-zones': 'yn',
});

test('the sea token table lists exactly the sea layers of the catalog', () => {
  assert.equal(SEA_LAYER_ID_PREFIX, 'sea-');
  assert.deepEqual([...seaIds].sort(), [...SEA_LAYER_IDS].sort());
  assert.equal(new Set(seaIds).size, seaIds.length);
  for (const id of seaIds) assert.ok(id.startsWith(SEA_LAYER_ID_PREFIX), id);
  assert.ok(Object.isFrozen(SEA_LAYER_STATE_TOKENS));
});

test('sea tokens count down from zz with no gap and none used twice', () => {
  assert.equal(seaTokens[0], 'zz');
  seaTokens.forEach((token, index) => {
    assert.match(token, /^[0-9a-z]{2}$/, seaIds[index]);
    assert.equal(token, tokenBelowTop(index), seaIds[index]);
  });
  assert.equal(new Set(seaTokens).size, seaTokens.length);
});

test('tokens already handed out never change', () => {
  for (const [id, token] of Object.entries(ALLOCATED))
    assert.equal(
      SEA_LAYER_STATE_TOKENS[id],
      token,
      `${id} must keep ${token}: a shared link may carry it`,
    );
  // The table is append-only, so the allocated tokens are its start.
  assert.deepEqual(
    Object.entries(SEA_LAYER_STATE_TOKENS).slice(
      0,
      Object.keys(ALLOCATED).length,
    ),
    Object.entries(ALLOCATED),
  );
});

test('the sea table and the shared ledger share no id and no token', () => {
  const ledgerIds = Object.keys(LAYER_STATE_TOKEN_RESERVATIONS);
  const ledgerTokens = new Set(Object.values(LAYER_STATE_TOKEN_RESERVATIONS));
  assert.deepEqual(
    seaIds.filter((id) => ledgerIds.includes(id)),
    [],
  );
  assert.deepEqual(
    seaTokens.filter((token) => ledgerTokens.has(token)),
    [],
  );
  assert.deepEqual(
    ledgerIds.filter((id) => id.startsWith(SEA_LAYER_ID_PREFIX)),
    [],
    'the shared ledger reserves nothing in the sea namespace',
  );
  // The two allocate from opposite ends and are nowhere near meeting.
  assert.ok(!seaTokens.includes(nextLayerStateToken()));
  assert.ok(!ledgerTokens.has(nextSeaLayerStateToken()));
});

test('the table validates, against the ledger it ships with', () => {
  assert.equal(validateSeaLayerStateTokens(), true);
  assert.equal(
    validateSeaLayerStateTokens(
      SEA_LAYER_STATE_TOKENS,
      LAYER_STATE_TOKEN_RESERVATIONS,
    ),
    true,
  );
  assert.equal(validateSeaLayerStateTokens({}, {}), true);
  assert.equal(validateSeaLayerStateTokens({ 'sea-a': 'zz' }, null), true);
});

test('the next sea layer takes the token one below the lowest in use', () => {
  assert.equal(nextSeaLayerStateToken({}), 'zz');
  assert.equal(nextSeaLayerStateToken({ 'sea-a': 'zz' }), 'zy');
  assert.equal(nextSeaLayerStateToken(), tokenBelowTop(seaIds.length));
  const table = (count) =>
    Object.fromEntries(
      Array.from({ length: count }, (_, index) => [
        `sea-layer-${index}`,
        tokenBelowTop(index),
      ]),
    );
  assert.equal(nextSeaLayerStateToken(table(35)), 'z0');
  assert.equal(nextSeaLayerStateToken(table(36)), 'yz');
  assert.equal(nextSeaLayerStateToken(table(36 * 36 - 1)), '00');
  assert.throws(
    () => nextSeaLayerStateToken(table(36 * 36)),
    /Sea layer-state token namespace exhausted/,
  );
  // Adding the next layer with that token keeps the table valid.
  assert.equal(
    validateSeaLayerStateTokens({
      ...SEA_LAYER_STATE_TOKENS,
      'sea-fixture-layer': nextSeaLayerStateToken(),
    }),
    true,
  );
});

test('an id outside the sea namespace is refused', () => {
  for (const id of [
    'ports',
    'earthquakes',
    'sea_ports',
    'Sea-ports',
    'sea-',
    'sea-Ports',
    'sea-ports ',
    'osiris-sea-ports',
  ])
    assert.throws(
      () => validateSeaLayerStateTokens({ [id]: 'zz' }, {}),
      new RegExp(`Invalid sea layer-state id: ${id}`),
      id,
    );
});

test('a sea id the shared ledger already holds is refused', () => {
  assert.throws(
    () =>
      validateSeaLayerStateTokens(
        { 'sea-ports': 'zz' },
        { ...LAYER_STATE_TOKEN_RESERVATIONS, 'sea-ports': '0a' },
      ),
    /Sea layer id is already in the shared ledger: sea-ports/,
  );
});

test('a changed, skipped, reordered or reused token is refused', () => {
  const outOfOrder = (tokens, id) =>
    assert.throws(
      () => validateSeaLayerStateTokens(tokens, {}),
      new RegExp(`Sea layer-state token out of order: ${id}$`),
      JSON.stringify(tokens),
    );
  outOfOrder({ 'sea-a': 'zy' }, 'sea-a');
  outOfOrder({ 'sea-a': 'zz', 'sea-b': 'zx' }, 'sea-b');
  outOfOrder({ 'sea-a': 'zz', 'sea-b': 'zz' }, 'sea-b');
  outOfOrder({ 'sea-a': 'zy', 'sea-b': 'zz' }, 'sea-a');
  outOfOrder({ 'sea-a': 'ZZ' }, 'sea-a');
  outOfOrder({ 'sea-a': 'z' }, 'sea-a');
  outOfOrder({ 'sea-a': '' }, 'sea-a');
  outOfOrder({ 'sea-a': undefined }, 'sea-a');
  // Dropping a layer from the middle moves every later token.
  const [removed, ...rest] = Object.entries(SEA_LAYER_STATE_TOKENS);
  assert.equal(removed[0], 'sea-ports');
  outOfOrder(Object.fromEntries(rest), rest[0][0]);
});

test('a sea token the shared ledger has reserved is refused', () => {
  assert.throws(
    () =>
      validateSeaLayerStateTokens(
        { 'sea-a': 'zz', 'sea-b': 'zy' },
        { flights: 'f', 'far-future-layer': 'zy' },
      ),
    /Sea layer-state token is already reserved: zy/,
  );
});

test('the sea layers become enabled-only registry entries in table order', () => {
  const registry = seaLayerStateRegistry();
  assert.deepEqual(
    registry,
    Object.entries(SEA_LAYER_STATE_TOKENS).map(([id, token]) => ({
      id,
      token,
      disposition: 'enabled-only',
    })),
  );
  for (const entry of registry) assert.ok(Object.isFrozen(entry), entry.id);
  assert.deepEqual(seaLayerStateRegistry({ 'sea-a': 'zz' }), [
    { id: 'sea-a', token: 'zz', disposition: 'enabled-only' },
  ]);
  assert.deepEqual(seaLayerStateRegistry({}), []);
});

test('the registry with the sea layers validates only against the ledger plus the sea table', () => {
  const withSea = [...baseRegistry, ...seaLayerStateRegistry()];
  assert.equal(
    validateLayerStateRegistry(withSea, {
      ...LAYER_STATE_TOKEN_RESERVATIONS,
      ...SEA_LAYER_STATE_TOKENS,
    }),
    true,
  );
  assert.throws(
    () => validateLayerStateRegistry(withSea, LAYER_STATE_TOKEN_RESERVATIONS),
    /Unreserved layer-state token: sea-ports/,
  );
  // A sea token cannot be given to a second layer.
  assert.throws(
    () =>
      validateLayerStateRegistry(
        [
          ...withSea,
          { id: 'sea-fixture-layer', token: 'zz', disposition: 'enabled-only' },
        ],
        {
          ...LAYER_STATE_TOKEN_RESERVATIONS,
          ...SEA_LAYER_STATE_TOKENS,
          'sea-fixture-layer': 'zz',
        },
      ),
    /Duplicate layer-state token reservation: zz/,
  );
});

test('this process carries the sea layers exactly when it is the sea edition', () => {
  assert.equal(SEA_EDITION_LAYER_STATE, isSeaEdition());
  const registered = REGISTERED_LAYER_IDS.filter((id) =>
    id.startsWith(SEA_LAYER_ID_PREFIX),
  );
  assert.deepEqual(registered, SEA_EDITION_LAYER_STATE ? seaIds : []);
  assert.equal(validateLayerStateRegistry(), true);
});

// ── One process per edition ───────────────────────────────────────────────
// The edition is read when layerState.js loads, so each value of GEV_EDITION
// needs a process of its own. One script reports; the tests below compare.

const WANTED = [
  'sea-probe',
  'earthquakes',
  'sea-surface-temperature',
  'sea-ports',
  'ais-live-vessels',
  'sea-no-such-layer',
];

const REPORT_SCRIPT = `
const layerState = await import('./src/data/layerState.js');
const edition = await import('./src/edition/index.js');
const { SEA_LAYER_IDS } = await import('./src/layers/marine/catalog.js');
const wanted = ${JSON.stringify(WANTED)};
const version = String(layerState.LAYER_STATE_VERSION);
const params = layerState.encodeLayerStateParams(
  new URLSearchParams({ v: version }),
  { enabledLayerIds: wanted },
);
const decoded = layerState.decodeLayerStateParams(params);
const stored = layerState.parseStoredLayerState(
  layerState.serializeStoredLayerState({ enabledLayerIds: wanted }),
);
const seaLink = layerState.decodeLayerStateParams(
  new URLSearchParams({ v: version, l: 'e.yr.zz' }),
);
console.log(JSON.stringify({
  layerStateSea: layerState.SEA_EDITION_LAYER_STATE,
  editionSea: edition.isSeaEdition(),
  editionId: edition.activeEditionId(),
  registryIds: layerState.REGISTERED_LAYER_IDS,
  offeredIds: layerState.REGISTERED_LAYER_IDS.filter(layerState.isLayerOffered),
  catalogSeaIds: SEA_LAYER_IDS,
  registryValid: layerState.validateLayerStateRegistry(),
  seaTableValid: layerState.validateSeaLayerStateTokens(),
  l: params.get('l'),
  decoded: decoded ? decoded.enabledLayerIds : null,
  stored: stored ? stored.enabledLayerIds : null,
  normalized: layerState.normalizeLayerState({ enabledLayerIds: wanted }).enabledLayerIds,
  seaLink: seaLink ? seaLink.enabledLayerIds : null,
  seaPorts: layerState.REGISTRY_BY_ID.get('sea-ports') ?? null,
}));
`;

/**
 * Run a script in a fresh process with GEV_EDITION set to `value` (or unset)
 * and read the JSON it prints. `input` reaches it as its last argument.
 */
async function inEdition(value, script, input = null) {
  const env = { ...process.env };
  for (const key of Object.keys(env))
    if (key.toUpperCase() === 'GEV_EDITION') delete env[key];
  if (value !== undefined) env.GEV_EDITION = value;
  const { stdout } = await run(
    process.execPath,
    ['--input-type=module', '-e', script, JSON.stringify(input)],
    { cwd: REPO_ROOT, env, encoding: 'utf8', timeout: 120_000 },
  );
  return JSON.parse(stdout);
}

const reportFor = (value) => inEdition(value, REPORT_SCRIPT);

const EDITION_VALUES = [
  { value: undefined, sea: false },
  { value: 'osiris', sea: false },
  { value: 'atlantis', sea: false },
  { value: 'poseidon', sea: true },
  { value: 'POSEIDON', sea: true },
  { value: ' Poseidon ', sea: true },
];

let reports = null;
const allReports = () =>
  (reports ??= Promise.all(
    EDITION_VALUES.map(async (entry) => ({
      ...entry,
      report: await reportFor(entry.value),
    })),
  ));
const reportOf = async (value) =>
  (await allReports()).find((entry) => entry.value === value).report;

const baseIdsIn = (ids) =>
  baseRegistry.map((entry) => entry.id).filter((id) => ids.includes(id));
const seaIdsIn = (ids) => seaIds.filter((id) => ids.includes(id));

test(
  'layer state and the edition table agree on which process is the sea edition',
  { timeout: 300_000 },
  async () => {
    for (const { value, sea, report } of await allReports()) {
      const label = `GEV_EDITION=${JSON.stringify(value)}`;
      assert.equal(report.layerStateSea, sea, `${label} layer state`);
      assert.equal(report.editionSea, sea, `${label} edition table`);
      assert.equal(report.editionId, sea ? 'poseidon' : 'osiris', label);
      assert.equal(report.registryValid, true, label);
      assert.equal(report.seaTableValid, true, label);
    }
  },
);

test(
  'the default edition has no sea layer in its registry, its links or its stored state',
  { timeout: 300_000 },
  async () => {
    for (const value of [undefined, 'osiris', 'atlantis']) {
      const report = await reportOf(value);
      const label = `GEV_EDITION=${JSON.stringify(value)}`;
      assert.deepEqual(
        report.registryIds,
        baseRegistry.map((entry) => entry.id),
        label,
      );
      assert.deepEqual(
        report.registryIds.filter((id) => id.startsWith('sea-')),
        [],
        label,
      );
      assert.equal(report.seaPorts, null, label);
      // A sea layer asked for is dropped, like any id the edition lacks.
      const kept = baseIdsIn(WANTED);
      assert.deepEqual(kept, ['ais-live-vessels', 'earthquakes']);
      assert.deepEqual(report.normalized, kept, label);
      assert.equal(report.l, 'a.e', label);
      assert.deepEqual(report.decoded, kept, label);
      assert.deepEqual(report.stored, kept, label);
      // A link from the sea edition names tokens this edition does not have:
      // the whole layer payload is refused, never half applied.
      assert.equal(report.seaLink, null, label);
    }
  },
);

test(
  'the sea edition registers every sea layer after the shared ones and round-trips them',
  { timeout: 300_000 },
  async () => {
    for (const value of ['poseidon', 'POSEIDON', ' Poseidon ']) {
      const report = await reportOf(value);
      const label = `GEV_EDITION=${JSON.stringify(value)}`;
      assert.deepEqual(
        report.registryIds,
        [...baseRegistry.map((entry) => entry.id), ...seaIds],
        label,
      );
      assert.deepEqual(
        [...report.catalogSeaIds].sort(),
        report.registryIds.filter((id) => id.startsWith('sea-')).sort(),
        `${label}: every catalog layer can be switched on, shared and restored`,
      );
      assert.deepEqual(
        report.seaPorts,
        { id: 'sea-ports', token: 'zz', disposition: 'enabled-only' },
        label,
      );
      // Registry order, not the order asked for: shared layers, then the sea
      // table from its top.
      const kept = [...baseIdsIn(WANTED), ...seaIdsIn(WANTED)];
      assert.deepEqual(kept, [
        'ais-live-vessels',
        'earthquakes',
        'sea-ports',
        'sea-surface-temperature',
        'sea-probe',
      ]);
      assert.deepEqual(report.normalized, kept, label);
      assert.equal(report.l, 'a.e.zz.zg.yr', label);
      assert.deepEqual(report.decoded, kept, `${label} share link`);
      assert.deepEqual(report.stored, kept, `${label} stored state`);
      assert.deepEqual(
        report.seaLink,
        ['earthquakes', 'sea-ports', 'sea-probe'],
        label,
      );
    }
  },
);

test(
  'the default edition offers every layer; the sea edition those its panel lists',
  { timeout: 300_000 },
  async () => {
    for (const { value, sea, report } of await allReports())
      assert.deepEqual(
        [...report.offeredIds].sort(),
        sea ? [...SEA_PANEL_LAYER_IDS].sort() : [...report.registryIds].sort(),
        `GEV_EDITION=${JSON.stringify(value)}`,
      );
  },
);

// What Osiris writes for aircraft, one of them followed, earthquakes and wind
// shown as speed: a long link, a compact link and its saved layers. And what
// an edition makes of each.
const WRITE_SCRIPT = `
const { encodeLayerStateParams, serializeStoredLayerState } = await import('./src/data/layerState.js');
const { encodeShareView } = await import('./src/share/viewCodec.js');
const layerState = {
  enabledLayerIds: ['flights', 'earthquakes', 'wind'],
  options: {
    flights: { selectedFlightsTrackingId: 'a1b2c3' },
    wind: { overlay: 'speed' },
  },
};
const params = new URLSearchParams('v=2');
encodeLayerStateParams(params, layerState);
console.log(JSON.stringify({
  link: String(params),
  code: encodeShareView({ lat: 54.5, lon: 4.25, alt: 90000, layerState }),
  stored: serializeStoredLayerState(layerState),
}));
`;
const READ_SCRIPT = `
const { decodeLayerStateParams, parseStoredLayerState } = await import('./src/data/layerState.js');
const { decodeShareView } = await import('./src/share/viewCodec.js');
const { toLegacyShareState } = await import('./src/share/legacyShareState.js');
const written = JSON.parse(process.argv.at(-1));
const compact = toLegacyShareState(decodeShareView(written.code).state);
const seen = (state) => state && {
  layers: state.enabledLayerIds,
  following: state.options.flights.selectedFlightsTrackingId,
  wind: state.options.wind.overlay,
};
console.log(JSON.stringify({
  camera: [compact.lat, compact.lon, compact.alt],
  code: seen(compact.layerState),
  link: seen(decodeLayerStateParams(new URLSearchParams(written.link))),
  stored: seen(parseStoredLayerState(written.stored)),
}));
`;

test(
  'a layer the sea edition has no row for stays off there, and the rest of the link or of the saved layers applies',
  { timeout: 300_000 },
  async () => {
    const written = await inEdition('osiris', WRITE_SCRIPT);
    const inOsiris = await inEdition('osiris', READ_SCRIPT, written);
    const atSea = await inEdition('poseidon', READ_SCRIPT, written);
    const whole = {
      layers: ['earthquakes', 'flights', 'wind'],
      following: 'a1b2c3',
      wind: 'speed',
    };
    const shown = {
      layers: ['earthquakes', 'wind'],
      following: null,
      wind: 'speed',
    };
    for (const from of ['link', 'code', 'stored']) {
      assert.deepEqual(inOsiris[from], whole, `Osiris: ${from}`);
      assert.deepEqual(atSea[from], shown, `Poseidon: ${from}`);
    }
    assert.deepEqual(inOsiris.camera, [54.5, 4.25, 90000]);
    assert.deepEqual(atSea.camera, inOsiris.camera);
  },
);
