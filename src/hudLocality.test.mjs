// The HUD summary's locality tag. The 2026-08-20 QA hunt caught the HUD calling
// out landmarks on other continents — NEAR SACRE-COEUR (PARIS) 2470KM while
// parked over Moscow — because the NEAR bound was 2,500 km. These pin the metro
// bound, both sides of it, and the SECTOR fallback that already worked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { composeLocalityTag, NEAR_POI_MAX_KM, waterAt } from './hudLocality.js';
import { LOCALIZED_LOCALITY } from './hudLocalityFormat.js';
import { setLocale } from './i18n/index.js';
import { SEA_PLACES } from './tools/seaGazetteer.js';

const ALCATRAZ = { poi: 'Alcatraz Island', city: 'San Francisco' };
const LINCOLN = { poi: 'Lincoln Memorial', city: 'Washington DC' };
const SACRE_COEUR = { poi: 'Sacré-Cœur', city: 'Paris' };

test('the NEAR bound is metro scale, not continental', () => {
  assert.equal(NEAR_POI_MAX_KM, 150);
});

test('a landmark under the camera reads NEAR', () => {
  assert.equal(
    composeLocalityTag({ ...ALCATRAZ, distKm: 2.4 }, 37.8267, -122.423),
    'NEAR ALCATRAZ ISLAND (SAN FRANCISCO) 2KM',
  );
  assert.equal(
    composeLocalityTag({ ...LINCOLN, distKm: 0.6 }, 38.8893, -77.0502),
    'NEAR LINCOLN MEMORIAL (WASHINGTON DC) 1KM',
  );
});

test('the field failures now fall through to the SECTOR readout', () => {
  // Over Moscow, 2,470 km from the nearest catalogued POI.
  assert.equal(
    composeLocalityTag({ ...SACRE_COEUR, distKm: 2470 }, 55.7558, 37.6173),
    'SECTOR 55.76N 37.62E',
  );
  // Over Chicago, 962 km from the Lincoln Memorial.
  assert.equal(
    composeLocalityTag({ ...LINCOLN, distKm: 962 }, 41.8781, -87.6298),
    'SECTOR 41.88N 87.63W',
  );
});

test('the boundary is pinned on both sides, inclusive at the bound', () => {
  const at = composeLocalityTag(
    { ...LINCOLN, distKm: NEAR_POI_MAX_KM },
    40,
    -78,
  );
  assert.match(
    at,
    /^NEAR LINCOLN MEMORIAL/,
    'exactly at the bound still reads NEAR',
  );

  const just_under = composeLocalityTag(
    { ...LINCOLN, distKm: NEAR_POI_MAX_KM - 0.1 },
    40,
    -78,
  );
  assert.match(just_under, /^NEAR LINCOLN MEMORIAL/);

  const just_over = composeLocalityTag(
    { ...LINCOLN, distKm: NEAR_POI_MAX_KM + 0.1 },
    40,
    -78,
  );
  assert.match(just_over, /^SECTOR /, 'one step past the bound falls through');
});

test('southern and western hemispheres carry the right suffixes', () => {
  // Rio and Honolulu — the two the fallback already handled correctly in the field.
  assert.equal(
    composeLocalityTag(null, -22.9068, -43.1729),
    'SECTOR 22.91S 43.17W',
  );
  assert.equal(
    composeLocalityTag(null, 21.3069, -157.8583),
    'SECTOR 21.31N 157.86W',
  );
});

// The tests above all pass against a hud.js that still computes the tag inline —
// they only exercise the helper. This pins the PRODUCTION wiring: hud.js must
// import the helper, call it, and no longer carry the old 2,500 km branch.
// (hud.js itself cannot be imported here: it pulls in the `mgrs` CommonJS package,
// which Vite resolves but plain Node cannot import by named export.)
test('hud.js actually composes its summary through this helper', () => {
  const source = readFileSync(new URL('./hud.js', import.meta.url), 'utf8');
  // Boolean probes, not assert.match on the whole file — a failure here should
  // name the missing wiring, not print all of hud.js.
  const has = (pattern) => pattern.test(source);
  assert.equal(
    has(/import \{ composeLocalityTag, waterAt \} from '\.\/hudLocality\.js';/),
    true,
    'hud.js must import composeLocalityTag from ./hudLocality.js',
  );
  assert.equal(
    has(
      /const localityTag = composeLocalityTag\(\s*nearest,\s*m\.latDeg,\s*m\.lonDeg,\s*LOCALIZED_LOCALITY,?\s*\);/,
    ),
    true,
    '_composeSummary must build its locality tag through composeLocalityTag()',
  );
  assert.equal(
    has(
      /const nearest = isSeaEdition\(\)\s*\? waterAt\(m\.latDeg, m\.lonDeg, SEA_PLACES\)\s*: this\._nearestKnownPoint\(m\.latDeg, m\.lonDeg\);/,
    ),
    true,
    'only the sea edition may name waters instead of landmarks',
  );
  assert.equal(
    has(/distKm < 2500/),
    false,
    'the continental NEAR bound must not come back inline in hud.js',
  );
  assert.equal(
    has(/NEAR \$\{/),
    false,
    'the NEAR line must be composed in hudLocality.js, not re-inlined in hud.js',
  );
});

test('a missing or malformed nearest POI never crashes the summary', () => {
  assert.match(composeLocalityTag(null, 0, 0), /^SECTOR /);
  assert.match(composeLocalityTag(undefined, 0, 0), /^SECTOR /);
  assert.match(
    composeLocalityTag({ ...LINCOLN, distKm: NaN }, 10, 10),
    /^SECTOR /,
  );
  assert.match(composeLocalityTag({ ...LINCOLN }, 10, 10), /^SECTOR /);
});

test('a formatter builds the line from the same parts', () => {
  const format = {
    near: ({ poi, city, distKm }) => `near:${poi}|${city}|${distKm}`,
    sector: ({ latDeg, lonDeg }) => `sector:${latDeg}|${lonDeg}`,
  };
  assert.equal(
    composeLocalityTag({ ...ALCATRAZ, distKm: 2.4 }, 37.8, -122.4, format),
    'near:Alcatraz Island|San Francisco|2.4',
  );
  assert.equal(
    composeLocalityTag(null, 21.3, -157.8, format),
    'sector:21.3|-157.8',
  );
});

test('the HUD formatter translates the catalogued city, then upper-cases it', () => {
  const tokyo = { poi: 'Tokyo Tower', city: 'Tokyo', distKm: 2 };
  assert.equal(
    composeLocalityTag(tokyo, 35.66, 139.75, LOCALIZED_LOCALITY),
    'NEAR TOKYO TOWER (TOKYO) 2KM',
  );
  setLocale('ru');
  try {
    assert.match(
      composeLocalityTag(tokyo, 35.66, 139.75, LOCALIZED_LOCALITY),
      /\(ТОКИО\)/,
    );
  } finally {
    setLocale('en');
  }
});

test('the sea edition names the smallest water the camera is over', () => {
  const box = (name, west, south, east, north) => ({
    name,
    bounds: { west, south, east, north },
  });
  const places = [
    box('the Wide Sea', 0, 0, 30, 30),
    box('the Narrow Strait', 10, 10, 12, 11),
    box('Corner Bay', 11, 10, 12, 10.5),
    box('the Great Ocean', -60, -60, 60, 60),
    box('the Dateline Sea', 170, 50, -165, 65),
  ];
  const at = (lat, lon) => waterAt(lat, lon, places)?.water ?? null;
  assert.equal(at(5, 5), 'Wide Sea');
  assert.equal(at(10.8, 10.5), 'Narrow Strait');
  assert.equal(at(10.2, 11.5), 'Corner Bay');
  // Both sides of the antimeridian, and neither of its far sides.
  assert.equal(at(58, 175), 'Dateline Sea');
  assert.equal(at(58, -170), 'Dateline Sea');
  assert.equal(at(58, 160), null);
  assert.equal(at(58, -160), null);
  // A box that takes in continents says less than the coordinates do.
  assert.equal(at(-30, -30), null);
  assert.equal(waterAt(5, 5, []), null);

  const tag = (lat, lon) =>
    composeLocalityTag(waterAt(lat, lon, places), lat, lon, LOCALIZED_LOCALITY);
  assert.equal(tag(10.8, 10.5), 'NARROW STRAIT');
  assert.equal(tag(-30, -30), 'SECTOR 30.00S 30.00W');
});

test('familiar waters read by name, open ocean and deep inland by coordinates', () => {
  const at = (lat, lon) => waterAt(lat, lon, SEA_PLACES)?.water ?? null;
  assert.equal(at(51.02, 1.48), 'Dover Strait');
  assert.equal(at(54.9, 2.5), 'Dogger Bank');
  assert.equal(at(53.6, 2.9), 'North Sea');
  assert.equal(at(37.8, -122.35), 'San Francisco Bay');
  assert.equal(at(1.2, 103.8), 'Singapore Strait');
  assert.equal(at(26.5, 56.4), 'Strait of Hormuz');
  assert.equal(at(25, -90), 'Gulf of Mexico');
  assert.equal(at(30, -38), null);
  assert.equal(at(39, -105), null);
  assert.equal(at(55.75, 37.6), null);
});
