/**
 * Product editions: one engine, more than one product.
 *
 * Osiris is the default edition: a process or page that names none is Osiris.
 * Poseidon is the sea edition: the same globe, sources and tools with a
 * sea-only catalog, its own name, mark, palette, home view and port.
 *
 * An edition is chosen once per process and never changes while it runs:
 *
 *   - a server (Vite, the MCP entry) reads `GEV_EDITION` from the environment;
 *   - a page is built for one edition: the build defines
 *     `import.meta.env.GEV_EDITION` and writes `data-edition` on `<html>`
 *     (build/edition.js) for the stylesheets.
 *
 * This module is pure data plus two lookups: no DOM, no Cesium and no catalog
 * loading, so the build, the server, the tools and the page can all read it.
 */

import { msg } from '../i18n/marker.js';

export const DEFAULT_EDITION_ID = 'osiris';

const OSIRIS = Object.freeze({
  id: 'osiris',
  /** Display name, as in a window title. */
  name: 'Osiris',
  /** The wordmark painted in the title bar and on the loading screen. */
  wordmark: 'OSIRIS',
  tagline: msg('NO PLACE LEFT BEHIND'),
  description: 'Live spatial intelligence in the browser.',
  themeColor: '#020a04',
  logo: '/logo.svg',
  /** Whether the title mark is the pointer-following eye. */
  logoGaze: true,
  assets: '',
  defaultPort: 4173,
  /** Vite's dependency cache; one per edition so two can run side by side. */
  devCacheDir: null,
  buildCacheDir: 'node_modules/.vite-build',
  buildOutDir: 'dist',
  mcp: Object.freeze({ name: 'osiris', showTool: 'show_in_osiris' }),
  assistantName: 'OSIRIS',
  /** The HUD's banner line, its two identifier prefixes and what its AI summary is asked for. */
  hud: Object.freeze({
    banner: 'TOP SECRET // SI-TK // NOFORN',
    missionPrefix: 'KH11',
    sensorPrefix: 'OPS',
    summaryBrief: 'Write one concise intelligence-HUD summary for Osiris.',
  }),
  /** Colour remap applied to the stylesheets; null keeps them as written. */
  palette: null,
  /** Template name -> replacement template name, for edition-specific markup. */
  templates: Object.freeze({}),
  /** Whether the panel, the AI tools and the credits keep to the sea. */
  seaOnly: false,
});

const POSEIDON = Object.freeze({
  id: 'poseidon',
  name: 'Poseidon',
  wordmark: 'POSEIDON',
  tagline: msg('THE SEA AT EVERY LEVEL'),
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
  mcp: Object.freeze({ name: 'poseidon', showTool: 'show_in_poseidon' }),
  assistantName: 'POSEIDON',
  hud: Object.freeze({
    banner: 'OPEN SOURCE // MARITIME WATCH // ALL OCEANS',
    missionPrefix: 'TRIDENT',
    sensorPrefix: 'WATCH',
    summaryBrief:
      'Write one concise maritime-watch summary of the waters in view.',
  }),
  palette: 'ocean',
  templates: Object.freeze({ welcome: 'welcome-poseidon' }),
  seaOnly: true,
});

export const EDITIONS = Object.freeze({ osiris: OSIRIS, poseidon: POSEIDON });

/**
 * The edition id a value names, or the default for anything else. Unknown
 * names fall back rather than throw: a mistyped environment value should
 * start the default product, not a broken one.
 * @param {unknown} value
 * @returns {keyof typeof EDITIONS}
 */
export function resolveEditionId(value) {
  const id = String(value ?? '')
    .trim()
    .toLowerCase();
  return Object.hasOwn(EDITIONS, id) ? id : DEFAULT_EDITION_ID;
}

/** @param {unknown} value */
export function editionById(value) {
  return EDITIONS[resolveEditionId(value)];
}

/**
 * The edition this process or page runs. A page's build decides; without one
 * (a server, the tools, a test) the environment does.
 * @param {{built?: string|null, env?: Record<string, string|undefined>|null}} [scope]
 * @returns {keyof typeof EDITIONS}
 */
export function activeEditionId({
  built = import.meta.env?.GEV_EDITION ?? null,
  env = globalThis.process?.env ?? null,
} = {}) {
  if (built) return resolveEditionId(built);
  return resolveEditionId(env?.GEV_EDITION);
}

/** @param {Parameters<typeof activeEditionId>[0]} [scope] */
export function activeEdition(scope) {
  return EDITIONS[activeEditionId(scope)];
}

/** Whether the running product is the sea edition. */
export function isSeaEdition(scope) {
  return activeEdition(scope).seaOnly === true;
}
