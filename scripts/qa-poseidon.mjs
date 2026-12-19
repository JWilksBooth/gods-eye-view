#!/usr/bin/env node
/**
 * Browser proof for Poseidon, the sea edition, against a running app and the
 * real public feeds.
 *
 *   npm run poseidon            # in another terminal
 *   npm run qa:poseidon
 *
 * Boots a fresh profile, picks "Ships & ports" on the welcome card, then plays
 * four scenes: ships in a busy strait, what lies on the seabed of the North
 * Sea, the state of the water with the sea probe, and the warnings in force.
 * Each turns its layers on through the layer manager, waits for them to report
 * data, clicks something on the globe with the real pointer and reads what
 * that opened. Last it narrows to a phone and opens every tab. Screenshots land
 * in docs/media/poseidon/ (QA_SHOTS overrides).
 *
 * The feeds are live, so nothing here asserts an exact number, and a layer
 * whose provider is down is named instead of failing the run: FAIL means the
 * app is broken, WARN that a feed was not answering.
 *
 * QA_BASE_URL (default http://localhost:4180) points it at another server, a
 * production preview for instance. PUPPETEER_EXECUTABLE_PATH picks the browser,
 * and QA_CHROME_ARGS adds switches to it: --force_low_power_gpu keeps the run
 * on the integrated graphics.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import puppeteer from 'puppeteer';
import { chromeExecutablePath } from './qa-chrome.mjs';

const BASE = process.env.QA_BASE_URL || 'http://localhost:4180';
const SHOTS = process.env.QA_SHOTS || 'docs/media/poseidon';
const VIEWPORT = { width: 1440, height: 810 };
const LAYER_TIMEOUT_MS = 45_000;

let failures = 0;
const check = (name, ok, detail) => {
  const said = Array.isArray(detail) ? detail.join(', ') : (detail ?? '');
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${said ? ` (${said})` : ''}`);
  if (!ok) failures += 1;
};
const warn = (name, detail) => console.log(`[WARN] ${name} (${detail})`);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const browser = await puppeteer.launch({
  headless: true,
  executablePath: chromeExecutablePath(),
  args: [
    '--no-sandbox',
    '--use-angle=default',
    '--enable-gpu',
    '--ignore-gpu-blocklist',
    '--enable-unsafe-swiftshader',
    `--window-size=${VIEWPORT.width},${VIEWPORT.height}`,
    ...(process.env.QA_CHROME_ARGS || '').split(/\s+/).filter(Boolean),
  ],
});
const page = await browser.newPage();
const pageErrors = [];
const refused = new Set();
page.on('pageerror', (error) => pageErrors.push(error.message));
page.on('response', (response) => {
  const url = new URL(response.url());
  if (url.origin === new URL(BASE).origin && response.status() >= 500)
    refused.add(`${response.status()} ${url.pathname}`);
});

/** Put the camera over a place, looking straight down, and let it rest. */
const lookAt = (lat, lon, height) =>
  page.evaluate(
    (view) => {
      const { viewer } = window.__osiris;
      viewer.camera.cancelFlight?.();
      viewer.camera.setView({
        destination: viewer.scene.globe.ellipsoid.cartographicToCartesian({
          longitude: (view.lon * Math.PI) / 180,
          latitude: (view.lat * Math.PI) / 180,
          height: view.height,
        }),
        orientation: { heading: 0, pitch: -Math.PI / 2, roll: 0 },
      });
      viewer.scene.requestRender();
    },
    { lat, lon, height },
  );

/** Show exactly these layers, whatever was on before. */
const showOnly = (ids) =>
  page.evaluate(async (wanted) => {
    const manager = window.__osiris.dataManager;
    for (const id of [...manager.getEnabledLayerIds()])
      if (!wanted.includes(id)) await manager.setEnabled(id, false);
    for (const id of wanted) await manager.setEnabled(id, true);
  }, ids);

const layerStats = (id) =>
  page.evaluate((layerId) => {
    const row = window.__osiris.dataManager
      .getAll()
      .find((entry) => entry.id === layerId);
    return {
      count: Number(row?.stats?.count) || 0,
      error: row?.stats?.error ? String(row.stats.error) : null,
    };
  }, id);

/**
 * Wait for every layer to hold something, and name the ones that do not.
 * @returns {Promise<string[]>} "layer count" for each that does.
 */
async function waitForLayers(ids) {
  const deadline = Date.now() + LAYER_TIMEOUT_MS;
  const waiting = new Set(ids);
  while (waiting.size && Date.now() < deadline) {
    for (const id of [...waiting])
      if ((await layerStats(id)).count) waiting.delete(id);
    if (waiting.size) await wait(500);
  }
  const filled = [];
  for (const id of ids) {
    const { count, error } = await layerStats(id);
    if (count) filled.push(`${id} ${count}`);
    else warn(`${id} has nothing to show`, error || 'no error reported');
  }
  return filled;
}

/** Let the imagery under a scene settle, so a picture shows a finished map. */
async function settleGlobe(timeout = 20_000) {
  await page
    .waitForFunction(
      () => window.__osiris.viewer.scene.globe.tilesLoaded === true,
      { timeout },
    )
    .catch(() => {});
  await wait(2000);
}

async function shot(name) {
  const file = path.join(SHOTS, name);
  const bytes = await page.screenshot({ type: 'jpeg', quality: 80 });
  await writeFile(file, bytes);
  console.log(`  saved ${file} (${Math.round(bytes.length / 1024)} KB)`);
}

/**
 * The open card's name. A card that links to its source is also a button for
 * the keyboard ("Open ... at its source"), which is what a check can read.
 */
const openCard = () =>
  page.evaluate(
    () =>
      [...document.querySelectorAll('button[aria-label^="Open "]')]
        .map((button) => button.getAttribute('aria-label'))
        .find((label) => label.endsWith(' at its source')) || null,
  );

/**
 * Where a layer's linked point features are on the screen: the ones nearest
 * the middle first, those under the panels left out. A feature on the far
 * side of the globe projects onto the screen too, hence the view rectangle.
 */
const spotsOf = (layerId) =>
  page.evaluate((id) => {
    const { viewer, dataManager } = window.__osiris;
    const { scene, canvas } = viewer;
    const { clientWidth: width, clientHeight: height } = canvas;
    const view = viewer.camera.computeViewRectangle();
    const radians = Math.PI / 180;
    return dataManager.layers
      .get(id)
      .module.getFeatures()
      .filter((feature) => feature.url && !feature.geometry)
      .map((feature) => ({
        longitude: feature.lon * radians,
        latitude: feature.lat * radians,
        height: 0,
      }))
      .filter(
        (at) =>
          at.longitude > view.west &&
          at.longitude < view.east &&
          at.latitude > view.south &&
          at.latitude < view.north,
      )
      .map((at) =>
        scene.cartesianToCanvasCoordinates(
          scene.globe.ellipsoid.cartographicToCartesian(at),
        ),
      )
      .filter(
        (at) =>
          at &&
          at.x > 260 &&
          at.x < width - 260 &&
          at.y > 160 &&
          at.y < height - 160,
      )
      .map(({ x, y }) => ({
        x,
        y,
        off: Math.hypot(x - width / 2, y - height / 2),
      }))
      .sort((a, b) => a.off - b.off)
      .slice(0, 12);
  }, layerId);

/** The phone's tabs, each with the panel its sheet must show. */
const PHONE_TABS = {
  layers: 'data-panel',
  search: 'location-bar',
  more: 'control-panel',
};

/** How much of a panel is on the screen, in pixels of height. */
const shownHeight = (id) =>
  page.evaluate((panelId) => {
    const box = document.getElementById(panelId)?.getBoundingClientRect();
    if (!box?.width) return 0;
    return Math.max(
      0,
      Math.min(innerHeight, box.bottom) - Math.max(0, box.top),
    );
  }, id);

/** Click a layer's features until one opens its card, as a person would. */
async function clickForCard(layerId) {
  for (const { x, y } of await spotsOf(layerId)) {
    await page.mouse.click(x, y);
    await wait(700);
    const card = await openCard();
    if (card) return card;
  }
  return null;
}

await mkdir(SHOTS, { recursive: true });
try {
  await page.setViewport({ ...VIEWPORT, deviceScaleFactor: 1 });
  // The HUD prints the clock: a picture for the docs shows UTC, not the time
  // zone it was taken in.
  await page.emulateTimezone('UTC');
  await page.goto(`${BASE}/?lang=en`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () =>
      window.__osiris?.dataManager?.layers?.has('sea-ports') &&
      window.__osiris?.styleManager &&
      document.getElementById('loading-screen')?.classList.contains('hidden'),
    { timeout: 120_000 },
  );
  const booted = await page.evaluate(() => ({
    title: document.title,
    edition: document.documentElement.dataset.edition,
    groups: document.querySelectorAll('.data-layer-group-heading').length,
    sea: [...window.__osiris.dataManager.layers.keys()].filter((id) =>
      id.startsWith('sea-'),
    ).length,
  }));
  check('the page is Poseidon', booted.title === 'Poseidon', booted.title);
  check('the document names its edition', booted.edition === 'poseidon');
  check('the panel has its nine groups', booted.groups === 9, booted.groups);
  check('49 sea layers are registered', booted.sea === 49, booted.sea);

  console.log('\nFirst launch');
  const tile = await page
    .waitForSelector('[data-first-run-choice="sea-traffic"]', {
      visible: true,
      timeout: 20_000,
    })
    .catch(() => null);
  check('the welcome card offers ships and ports', Boolean(tile));
  await tile?.click();
  const first = await waitForLayers([
    'ais-live-vessels',
    'sea-port-traffic',
    'sea-chokepoints',
  ]);
  check('its first view fills in', first.length === 3, first);
  // The opening flight overrides a view set in its first seconds.
  await wait(6000);
  await settleGlobe();
  await shot('01-world.jpg');

  console.log('\nShips');
  await showOnly(['ais-live-vessels', 'sea-ports', 'sea-lighthouses']);
  await lookAt(51.02, 1.48, 90_000);
  const ships = await waitForLayers([
    'ais-live-vessels',
    'sea-ports',
    'sea-lighthouses',
  ]);
  check('ships, ports and lights are there', ships.length === 3, ships);
  await settleGlobe();
  await wait(4000);
  await shot('02-strait.jpg');
  // With ships off, or the click would land on one and follow it.
  await showOnly(['sea-ports', 'sea-lighthouses']);
  await wait(800);
  const light = await clickForCard('sea-lighthouses');
  check('a click on a lighthouse opens its card', Boolean(light), light);

  console.log('\nOn the seabed');
  const seabed = [
    'sea-platforms',
    'sea-pipelines',
    'sea-seabed-cables',
    'sea-wind-farms',
    'telegeography-submarine-cables',
    'sea-famous-wrecks',
  ];
  await showOnly(seabed);
  await lookAt(53.6, 2.9, 420_000);
  const under = await waitForLayers(seabed);
  check('the seabed layers fill in', under.length >= 4, under);
  await settleGlobe();
  const wreck = await clickForCard('sea-famous-wrecks');
  check('a click on a wreck opens its card', Boolean(wreck), wreck);
  await settleGlobe(8000);
  await shot('03-seabed.jpg');

  console.log('\nThe water');
  await showOnly(['sea-currents', 'sea-buoys', 'sea-probe']);
  await lookAt(36.5, -70, 3_600_000);
  const buoys = await waitForLayers(['sea-buoys']);
  check('buoys report', buoys.length === 1, buoys);
  await settleGlobe();
  const unread = (await layerStats('sea-probe')).count === 0;
  await page.mouse.click(VIEWPORT.width / 2 + 40, VIEWPORT.height / 2 + 60);
  const probed = await waitForLayers(['sea-probe']);
  check(
    'a click on open water reads the sea there',
    unread && probed.length === 1,
  );
  await wait(3000);
  await shot('04-water.jpg');

  console.log('\nWarnings');
  const warnings = ['sea-nav-warnings', 'sea-security', 'sea-cyclones'];
  await showOnly([...warnings, 'sea-storm-surge']);
  await lookAt(12, 62, 9_000_000);
  const inForce = await waitForLayers(warnings);
  check('warnings in force are on the globe', inForce.length >= 2, inForce);
  await settleGlobe();
  await shot('05-warnings.jpg');

  console.log('\nOn a phone');
  await showOnly([]);
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
  await page
    .waitForSelector('#mobile-tab-bar', { visible: true, timeout: 10_000 })
    .catch(() => null);
  const tabs = await page.$$eval('#mobile-tab-bar button', (buttons) =>
    buttons
      .filter((button) => !button.hidden)
      .map((button) => ({
        sheet: button.dataset.mobileSheet,
        width: button.getBoundingClientRect().width,
      })),
  );
  check(
    'the tabs are the ones with something behind them',
    tabs.map(({ sheet }) => sheet).join() === Object.keys(PHONE_TABS).join(),
    tabs.map(({ sheet }) => sheet),
  );
  check(
    'and they share the whole bar',
    tabs.every(({ width }) => Math.abs(width - 390 / tabs.length) < 6),
    tabs.map(({ width }) => Math.round(width)),
  );
  for (const [sheet, panel] of Object.entries(PHONE_TABS)) {
    await page.click(`#mobile-tab-bar [data-mobile-sheet="${sheet}"]`);
    await wait(700);
    const height = Math.round(await shownHeight(panel));
    check(`the ${sheet} tab opens its panel`, height > 30, `${height} px`);
  }

  check('no script error on the page', !pageErrors.length, pageErrors[0]);
  if (refused.size) warn('some answers were server errors', [...refused]);
} finally {
  await browser.close();
}
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exitCode = failures ? 1 : 0;
