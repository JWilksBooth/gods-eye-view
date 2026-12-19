import assert from 'node:assert/strict';
import test from 'node:test';
import { SEA_EDITION_LAYER_STATE } from '../data/layerState.js';
import {
  DEFAULT_EDITION_ID,
  EDITIONS,
  activeEdition,
  activeEditionId,
  editionById,
  isSeaEdition,
  resolveEditionId,
} from './index.js';

// The default product, pinned value by value: an edition table that drifts
// here changes Osiris, which editions exist to leave exactly as it was.
const OSIRIS = {
  id: 'osiris',
  name: 'Osiris',
  wordmark: 'OSIRIS',
  tagline: 'NO PLACE LEFT BEHIND',
  description: 'Live spatial intelligence in the browser.',
  themeColor: '#020a04',
  logo: '/logo.svg',
  logoGaze: true,
  assets: '',
  defaultPort: 4173,
  devCacheDir: null,
  buildCacheDir: 'node_modules/.vite-build',
  buildOutDir: 'dist',
  mcp: { name: 'osiris', showTool: 'show_in_osiris' },
  assistantName: 'OSIRIS',
  hud: {
    banner: 'TOP SECRET // SI-TK // NOFORN',
    missionPrefix: 'KH11',
    sensorPrefix: 'OPS',
    summaryBrief: 'Write one concise intelligence-HUD summary for Osiris.',
  },
  palette: null,
  templates: {},
  seaOnly: false,
};

const POSEIDON = {
  id: 'poseidon',
  name: 'Poseidon',
  wordmark: 'POSEIDON',
  tagline: 'THE SEA AT EVERY LEVEL',
  description:
    'The sea at every level: ships, ports, seabed infrastructure and the ocean itself, live in the browser.',
  themeColor: '#010a12',
  logo: '/poseidon/logo.svg',
  logoGaze: false,
  assets: '/poseidon',
  defaultPort: 4180,
  devCacheDir: 'node_modules/.vite-poseidon',
  buildCacheDir: 'node_modules/.vite-poseidon-build',
  buildOutDir: 'dist-poseidon',
  mcp: { name: 'poseidon', showTool: 'show_in_poseidon' },
  assistantName: 'POSEIDON',
  hud: {
    banner: 'OPEN SOURCE // MARITIME WATCH // ALL OCEANS',
    missionPrefix: 'TRIDENT',
    sensorPrefix: 'WATCH',
    summaryBrief:
      'Write one concise maritime-watch summary of the waters in view.',
  },
  palette: 'ocean',
  templates: { welcome: 'welcome-poseidon' },
  seaOnly: true,
};

test('Osiris is the default edition and keeps every historical value', () => {
  assert.equal(DEFAULT_EDITION_ID, 'osiris');
  assert.deepEqual(EDITIONS.osiris, OSIRIS);
  assert.equal(EDITIONS.osiris.hud.banner, 'TOP SECRET // SI-TK // NOFORN');
  assert.equal(EDITIONS.osiris.hud.missionPrefix, 'KH11');
  assert.equal(EDITIONS.osiris.hud.sensorPrefix, 'OPS');
});

test('Poseidon is the sea edition with its own name, mark, port, palette and HUD dress', () => {
  assert.deepEqual(EDITIONS.poseidon, POSEIDON);
});

test('the table holds exactly the two editions, each under its own id', () => {
  assert.deepEqual(Object.keys(EDITIONS), ['osiris', 'poseidon']);
  for (const [id, edition] of Object.entries(EDITIONS))
    assert.equal(edition.id, id);
});

test('every edition describes the same things with the same types', () => {
  const shape = (edition) =>
    Object.fromEntries(
      Object.entries(edition).map(([key, value]) => [
        key,
        value === null ? 'null' : typeof value,
      ]),
    );
  const keys = Object.keys(OSIRIS);
  for (const edition of Object.values(EDITIONS)) {
    assert.deepEqual(Object.keys(edition), keys, edition.id);
    assert.deepEqual(Object.keys(edition.mcp), ['name', 'showTool']);
    assert.deepEqual(Object.keys(edition.hud), [
      'banner',
      'missionPrefix',
      'sensorPrefix',
      'summaryBrief',
    ]);
    for (const text of [
      edition.name,
      edition.wordmark,
      edition.tagline,
      edition.description,
      edition.assistantName,
      edition.buildOutDir,
      edition.buildCacheDir,
      ...Object.values(edition.mcp),
      ...Object.values(edition.hud),
    ])
      assert.ok(typeof text === 'string' && text.trim() === text && text);
    assert.match(edition.themeColor, /^#[0-9a-f]{6}$/);
    assert.match(edition.logo, /^\/[a-z/]*logo\.svg$/);
    assert.ok(edition.logo.startsWith(`${edition.assets}/`));
    assert.ok(Number.isInteger(edition.defaultPort));
    assert.ok(edition.defaultPort > 1024 && edition.defaultPort < 65536);
    assert.equal(typeof edition.seaOnly, 'boolean');
    assert.equal(typeof edition.logoGaze, 'boolean');
    assert.equal(edition.wordmark, edition.name.toUpperCase());
    assert.equal(edition.mcp.name, edition.id);
    assert.equal(edition.mcp.showTool, `show_in_${edition.id}`);
    for (const [template, replacement] of Object.entries(edition.templates)) {
      assert.match(template, /^[a-z-]+$/);
      assert.match(replacement, /^[a-z-]+$/);
    }
  }
  // Only the nullable settings may differ in type between the editions.
  const differing = keys.filter(
    (key) => shape(EDITIONS.osiris)[key] !== shape(EDITIONS.poseidon)[key],
  );
  assert.deepEqual(differing, ['devCacheDir', 'palette']);
});

test('two editions can run and build side by side: nothing they own is shared', () => {
  const editions = Object.values(EDITIONS);
  for (const key of [
    'name',
    'wordmark',
    'tagline',
    'themeColor',
    'logo',
    'defaultPort',
    'buildCacheDir',
    'buildOutDir',
    'assistantName',
  ])
    assert.equal(
      new Set(editions.map((edition) => edition[key])).size,
      editions.length,
      key,
    );
  for (const key of ['name', 'showTool'])
    assert.equal(
      new Set(editions.map((edition) => edition.mcp[key])).size,
      editions.length,
      `mcp.${key}`,
    );
  for (const key of ['banner', 'missionPrefix', 'sensorPrefix', 'summaryBrief'])
    assert.equal(
      new Set(editions.map((edition) => edition.hud[key])).size,
      editions.length,
      `hud.${key}`,
    );
  const caches = editions.flatMap((edition) =>
    [edition.devCacheDir, edition.buildCacheDir].filter(Boolean),
  );
  assert.equal(new Set(caches).size, caches.length, 'dependency caches');
});

test('the table cannot be edited while a product runs', () => {
  assert.ok(Object.isFrozen(EDITIONS));
  for (const edition of Object.values(EDITIONS)) {
    assert.ok(Object.isFrozen(edition), edition.id);
    assert.ok(Object.isFrozen(edition.mcp), `${edition.id}.mcp`);
    assert.ok(Object.isFrozen(edition.hud), `${edition.id}.hud`);
    assert.ok(Object.isFrozen(edition.templates), `${edition.id}.templates`);
  }
  assert.throws(() => {
    EDITIONS.osiris.name = 'Renamed';
  }, TypeError);
  assert.throws(() => {
    EDITIONS.atlantis = {};
  }, TypeError);
});

test('an edition is named without regard to case or surrounding space', () => {
  for (const value of [
    'poseidon',
    'POSEIDON',
    'Poseidon',
    '  poseidon  ',
    '\tPoseidon\r\n',
  ])
    assert.equal(resolveEditionId(value), 'poseidon', JSON.stringify(value));
  for (const value of ['osiris', 'OSIRIS', ' Osiris '])
    assert.equal(resolveEditionId(value), 'osiris', JSON.stringify(value));
});

test('anything that is not an edition name starts the default product', () => {
  for (const value of [
    undefined,
    null,
    '',
    '   ',
    'atlantis',
    'poseidon2',
    'pose idon',
    'sea',
    0,
    1,
    false,
    true,
    {},
    [],
    // Names every object inherits are not editions.
    'constructor',
    'toString',
    '__proto__',
    'hasOwnProperty',
  ])
    assert.equal(resolveEditionId(value), 'osiris', String(value));
  assert.equal(resolveEditionId(['poseidon']), 'poseidon', 'reads as its text');
});

test('editionById returns the table entry itself, or the default', () => {
  assert.equal(editionById('poseidon'), EDITIONS.poseidon);
  assert.equal(editionById(' POSEIDON '), EDITIONS.poseidon);
  assert.equal(editionById('osiris'), EDITIONS.osiris);
  assert.equal(editionById(undefined), EDITIONS.osiris);
  assert.equal(editionById('atlantis'), EDITIONS.osiris);
});

test('a page build decides its edition; without one the environment does', () => {
  const sea = { GEV_EDITION: 'poseidon' };
  const land = { GEV_EDITION: 'osiris' };
  assert.equal(activeEditionId({ built: null, env: sea }), 'poseidon');
  assert.equal(activeEditionId({ built: null, env: land }), 'osiris');
  assert.equal(activeEditionId({ built: null, env: {} }), 'osiris');
  assert.equal(activeEditionId({ built: null, env: null }), 'osiris');
  assert.equal(activeEditionId({ built: 'poseidon', env: null }), 'poseidon');
  assert.equal(activeEditionId({ built: 'poseidon', env: land }), 'poseidon');
  assert.equal(activeEditionId({ built: 'osiris', env: sea }), 'osiris');
  assert.equal(
    activeEditionId({ built: ' Poseidon ', env: land }),
    'poseidon',
    'a built name is normalized like any other',
  );
  // An empty or absent define is no decision: the environment is read.
  assert.equal(activeEditionId({ built: '', env: sea }), 'poseidon');
  assert.equal(activeEditionId({ built: undefined, env: sea }), 'poseidon');
  assert.equal(activeEditionId({ built: '', env: land }), 'osiris');
});

test('a build stamped with an unknown name is the default product, whatever the environment says', () => {
  assert.equal(
    activeEditionId({ built: 'atlantis', env: { GEV_EDITION: 'poseidon' } }),
    'osiris',
  );
});

test('the environment value is normalized and a bad one falls back', () => {
  const idFor = (value) =>
    activeEditionId({ built: null, env: { GEV_EDITION: value } });
  assert.equal(idFor('POSEIDON'), 'poseidon');
  assert.equal(idFor('  poseidon\n'), 'poseidon');
  assert.equal(idFor(''), 'osiris');
  assert.equal(idFor(undefined), 'osiris');
  assert.equal(idFor('atlantis'), 'osiris');
});

test('activeEdition and isSeaEdition follow the same scope', () => {
  const sea = { built: null, env: { GEV_EDITION: 'poseidon' } };
  const land = { built: null, env: {} };
  assert.equal(activeEdition(sea), EDITIONS.poseidon);
  assert.equal(activeEdition(land), EDITIONS.osiris);
  assert.equal(isSeaEdition(sea), true);
  assert.equal(isSeaEdition(land), false);
  assert.equal(isSeaEdition({ built: 'poseidon', env: {} }), true);
  assert.equal(isSeaEdition({ built: 'osiris', env: sea.env }), false);
});

test('with no scope the running process is read', () => {
  const expected = resolveEditionId(process.env.GEV_EDITION);
  assert.equal(activeEditionId(), expected);
  assert.equal(activeEdition(), EDITIONS[expected]);
  assert.equal(isSeaEdition(), EDITIONS[expected].seaOnly);
  assert.equal(activeEditionId({}), expected, 'an empty scope is no scope');
});

test('exactly one edition is sea-only, the one layer state looks for by name', () => {
  // src/data/layerState.js cannot import this module (the token-ledger tests
  // run it in isolation), so it compares GEV_EDITION with 'poseidon' itself.
  // A second sea edition, or a renamed one, has to be taught to it as well;
  // src/data/seaLayerState.test.mjs checks the two agree value by value in
  // processes started for each edition.
  assert.deepEqual(
    Object.values(EDITIONS)
      .filter((edition) => edition.seaOnly)
      .map((edition) => edition.id),
    ['poseidon'],
  );
  assert.equal(SEA_EDITION_LAYER_STATE, isSeaEdition());
});
