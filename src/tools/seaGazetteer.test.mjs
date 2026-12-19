import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { areaContains } from './area.js';
import { SEA_PLACES, findSeaPlace } from './seaGazetteer.js';

const width = ({ west, east }) =>
  west <= east ? east - west : east + 360 - west;

test('every named water has a sane box with its own point inside', () => {
  assert.ok(SEA_PLACES.length >= 120, String(SEA_PLACES.length));
  for (const { name, bounds, point } of SEA_PLACES) {
    const { west, south, east, north } = bounds;
    for (const value of [west, south, east, north, point.lat, point.lon])
      assert.ok(Number.isFinite(value), name);
    assert.ok(Math.abs(west) <= 180 && Math.abs(east) <= 180, name);
    assert.ok(south >= -90 && north <= 90, name);
    // The smallest is a short canal, the largest an ocean.
    assert.ok(north - south >= 0.1 && north - south <= 125, name);
    assert.ok(width(bounds) >= 0.1 && width(bounds) <= 360, name);
    assert.ok(areaContains(bounds, point), `${name}: point outside its box`);
  }
  // Only oceans, and the sea route along a whole continent, are this wide.
  const wide = SEA_PLACES.filter(({ bounds }) => width(bounds) > 90);
  for (const { name } of wide)
    assert.match(name, /Ocean|Atlantic|Pacific|Route/);
});

test('every name finds its own water, whatever the case, accents or word order', () => {
  const names = SEA_PLACES.flatMap((place) => [
    place.name,
    ...place.otherNames,
  ]);
  assert.equal(new Set(names).size, names.length);
  for (const place of SEA_PLACES)
    for (const name of [place.name, ...place.otherNames])
      assert.equal(findSeaPlace(name), place, name);
  for (const [asked, name] of [
    ['gulf of mexico', 'the Gulf of Mexico'],
    ['  The GULF  of Mexico ', 'the Gulf of Mexico'],
    ['Mexico Gulf', 'the Gulf of Mexico'],
    ['Malacca Straits', 'the Strait of Malacca'],
    ['Straits of Malacca', 'the Strait of Malacca'],
    ['Florida Straits', 'the Straits of Florida'],
    ['Gulf of Saint Lawrence', 'the Gulf of St. Lawrence'],
    ['St. George’s Channel', "St George's Channel"],
    ['Öresund', 'the Øresund'],
    ['Oresund', 'the Øresund'],
    ['Rio de la Plata', 'the Río de la Plata'],
    ['Bab-el-Mandeb', 'the Bab el-Mandeb'],
    ['New York Harbour', 'New York Harbor'],
    ['Black Sea region', 'the Black Sea'],
    ['Antarctic waters', 'the Southern Ocean'],
  ])
    assert.equal(findSeaPlace(asked)?.name, name, asked);
  // A town or a country is the geocoder's business, whatever it is named for.
  for (const name of [
    'Panama',
    'Gibraltar',
    'Singapore',
    'Suez',
    'Dover',
    'Baltic, Ohio',
    'Monterey',
    '',
    undefined,
  ])
    assert.equal(findSeaPlace(name), null, String(name));
});

/** Well-known places as [lat, lon]. */
const AT = {
  aberdeen: [57.14, -2.08],
  aden: [12.79, 45.02],
  attu: [52.9, 173.1],
  auckland: [-36.84, 174.78],
  bahrain: [26.2, 50.6],
  baltimore: [39.26, -76.58],
  bandarAbbas: [27.1, 56.2],
  barcelona: [41.35, 2.17],
  bermuda: [32.3, -64.8],
  bluff: [-46.6, 168.35],
  brunsbuettel: [53.89, 9.14],
  calais: [50.97, 1.85],
  canakkale: [40.15, 26.4],
  capePoint: [-34.36, 18.5],
  chicago: [41.88, -87.6],
  darwin: [-12.46, 130.84],
  dover: [51.12, 1.33],
  dubai: [25.27, 55.29],
  duluth: [46.77, -92.1],
  dutchHarbor: [53.9, -166.5],
  galveston: [29.3, -94.8],
  gatun: [9.27, -79.92],
  gdansk: [54.4, 18.67],
  genoa: [44.4, 8.92],
  greenwich: [51.48, 0],
  haifa: [32.82, 35],
  holtenau: [54.37, 10.15],
  hongKong: [22.3, 114.15],
  honolulu: [21.3, -157.87],
  houston: [29.73, -95.27],
  istanbul: [41.02, 28.98],
  jeddah: [21.48, 39.17],
  kaohsiung: [22.6, 120.28],
  lagos: [6.42, 3.4],
  leHavre: [49.48, 0.1],
  littleDiomede: [65.75, -168.93],
  losAngeles: [33.73, -118.26],
  manila: [14.6, 120.95],
  mauritius: [-20.16, 57.5],
  mersin: [36.8, 34.63],
  miami: [25.77, -80.16],
  miraflores: [8.99, -79.59],
  mumbai: [18.95, 72.84],
  newYork: [40.65, -74.05],
  norfolk: [36.95, -76.33],
  oakland: [37.8, -122.32],
  odesa: [46.49, 30.74],
  perim: [12.65, 43.42],
  pevek: [69.7, 170.28],
  philadelphia: [39.9, -75.14],
  portKlang: [3, 101.36],
  portSaid: [31.26, 32.31],
  rotterdam: [51.95, 4.05],
  sanJuan: [18.46, -66.1],
  seattle: [47.6, -122.35],
  shanghai: [31.23, 121.5],
  singapore: [1.26, 103.83],
  stockholm: [59.32, 18.1],
  suez: [29.96, 32.55],
  suva: [-18.13, 178.42],
  tangier: [35.79, -5.81],
  tarifa: [36.01, -5.6],
  tokyo: [35.62, 139.78],
  trieste: [45.64, 13.75],
  vanuaBalavu: [-17.2, -178.95],
  vladivostok: [43.1, 131.9],
  yokohama: [35.45, 139.66],
};

test('boxes hold the places known to be on them, and not their neighbours', () => {
  for (const [name, inside, outside = []] of [
    ['Gulf of Mexico', ['houston', 'galveston'], ['miami', 'newYork']],
    ['US Gulf Coast', ['houston'], ['miami', 'newYork']],
    ['Houston Ship Channel', ['houston', 'galveston'], ['miami']],
    ['Strait of Hormuz', ['bandarAbbas'], ['dubai', 'bahrain', 'mumbai']],
    ['Persian Gulf', ['bahrain', 'dubai'], ['jeddah', 'mumbai']],
    ['Red Sea', ['jeddah', 'suez'], ['aden', 'bahrain']],
    ['Bab el-Mandeb', ['perim'], ['aden', 'jeddah']],
    ['Gulf of Aden', ['aden', 'perim'], ['jeddah']],
    ['Arabian Sea', ['mumbai'], ['aden', 'bahrain']],
    ['Suez Canal', ['portSaid', 'suez'], ['haifa']],
    ['Panama Canal', ['gatun', 'miraflores'], ['miami']],
    ['Caribbean Sea', ['gatun', 'sanJuan'], ['miraflores', 'miami']],
    ['Kiel Canal', ['brunsbuettel', 'holtenau'], ['rotterdam']],
    ['Strait of Gibraltar', ['tarifa', 'tangier'], ['barcelona']],
    ['Bosporus', ['istanbul'], ['canakkale']],
    ['Dardanelles', ['canakkale'], ['istanbul']],
    ['Turkish Straits', ['istanbul', 'canakkale'], ['odesa']],
    ['Black Sea', ['odesa', 'istanbul'], ['canakkale']],
    ['Mediterranean Sea', ['barcelona', 'genoa', 'haifa', 'trieste']],
    ['western Mediterranean', ['barcelona', 'genoa'], ['haifa', 'istanbul']],
    ['eastern Mediterranean', ['haifa', 'mersin'], ['barcelona', 'istanbul']],
    ['Levantine Sea', ['haifa', 'mersin'], ['genoa']],
    ['Adriatic Sea', ['trieste'], ['genoa', 'barcelona']],
    ['Dover Strait', ['dover', 'calais'], ['leHavre', 'rotterdam']],
    ['English Channel', ['leHavre', 'dover'], ['rotterdam', 'aberdeen']],
    ['North Sea', ['rotterdam', 'aberdeen'], ['leHavre', 'gdansk']],
    ['Baltic Sea', ['gdansk', 'stockholm'], ['rotterdam']],
    ['Gulf of Guinea', ['lagos'], ['capePoint']],
    ['Cape of Good Hope', ['capePoint'], ['lagos']],
    ['Indian Ocean', ['mauritius', 'mumbai'], ['singapore', 'hongKong']],
    ['Strait of Malacca', ['portKlang'], ['hongKong']],
    ['Singapore Strait', ['singapore'], ['portKlang']],
    ['South China Sea', ['hongKong', 'manila', 'singapore'], ['shanghai']],
    ['Taiwan Strait', ['kaohsiung'], ['shanghai', 'hongKong', 'manila']],
    ['Yangtze Estuary', ['shanghai'], ['hongKong']],
    ['Pearl River Estuary', ['hongKong'], ['kaohsiung']],
    ['Sea of Japan', ['vladivostok'], ['tokyo', 'shanghai']],
    ['Philippine Sea', [], ['manila', 'tokyo']],
    ['Tokyo Bay', ['tokyo', 'yokohama'], ['vladivostok']],
    ['Timor Sea', ['darwin'], ['singapore']],
    ['New Zealand', ['auckland', 'bluff'], ['suva']],
    // On both sides of the antimeridian, and nowhere near Greenwich.
    ['Fiji', ['suva', 'vanuaBalavu'], ['greenwich', 'auckland', 'honolulu']],
    ['Aleutian Islands', ['attu', 'dutchHarbor'], ['greenwich', 'seattle']],
    ['Bering Sea', ['littleDiomede', 'dutchHarbor'], ['greenwich', 'pevek']],
    ['Northern Sea Route', ['pevek'], ['greenwich', 'aberdeen']],
    ['Bering Strait', ['littleDiomede'], ['dutchHarbor']],
    ['North Pacific', ['honolulu', 'losAngeles'], ['houston', 'newYork']],
    ['Pacific Ocean', ['honolulu', 'suva'], ['houston', 'newYork', 'miami']],
    ['US West Coast', ['losAngeles', 'seattle'], ['houston', 'honolulu']],
    ['US East Coast', ['newYork', 'norfolk', 'miami'], ['houston', 'chicago']],
    ['Puget Sound', ['seattle'], ['oakland']],
    ['San Francisco Bay', ['oakland'], ['losAngeles']],
    ['Monterey Bay', [], ['oakland', 'losAngeles']],
    ['Chesapeake Bay', ['baltimore', 'norfolk'], ['philadelphia', 'newYork']],
    ['Hampton Roads', ['norfolk'], ['baltimore']],
    ['Delaware Bay', ['philadelphia'], ['baltimore', 'newYork']],
    ['New York Harbor', ['newYork'], ['philadelphia']],
    ['Bermuda Triangle', ['bermuda', 'miami', 'sanJuan'], ['norfolk']],
    ['Great Lakes', ['duluth', 'chicago'], ['newYork']],
    ['Lake Michigan', ['chicago'], ['duluth']],
    ['Scapa Flow', [], ['aberdeen']],
  ]) {
    const place = findSeaPlace(name);
    assert.ok(place, name);
    for (const [where, expected] of [
      ...inside.map((id) => [id, true]),
      ...outside.map((id) => [id, false]),
    ]) {
      const [lat, lon] = AT[where];
      assert.equal(
        areaContains(place.bounds, { lat, lon }),
        expected,
        `${name}: ${where}`,
      );
    }
  }
});

/** Natural Earth's marine polygons (public domain), joined by name. */
function naturalEarthSeas() {
  const file = new URL(
    '../data/local_data/natural_earth/marine.json',
    import.meta.url,
  );
  const seas = new Map();
  for (const { name, polygons } of JSON.parse(readFileSync(file, 'utf8'))
    .features)
    seas.set(name, [...(seas.get(name) ?? []), ...polygons]);
  return seas;
}

function ringHolds(ring, lat, lon) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (
      yi > lat !== yj > lat &&
      lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi
    )
      inside = !inside;
  }
  return inside;
}

/** The share of some rings a box covers, from an even grid of points. */
function shareCovered(rings, bounds) {
  const GRID = 24;
  let all = 0;
  let covered = 0;
  for (const ring of rings) {
    const lons = ring.map(([lon]) => lon);
    const lats = ring.map(([, lat]) => lat);
    const [west, east] = [Math.min(...lons), Math.max(...lons)];
    const [south, north] = [Math.min(...lats), Math.max(...lats)];
    const cell = (east - west) * (north - south);
    for (let i = 0; i < GRID; i += 1)
      for (let j = 0; j < GRID; j += 1) {
        const lon = west + ((i + 0.5) * (east - west)) / GRID;
        const lat = south + ((j + 0.5) * (north - south)) / GRID;
        if (!ringHolds(ring, lat, lon)) continue;
        const size = cell * Math.cos((lat * Math.PI) / 180);
        all += size;
        if (areaContains(bounds, { lat, lon })) covered += size;
      }
  }
  return covered / all;
}

test('boxes agree with the seas Natural Earth draws', () => {
  /** Names it spells another way. */
  const SPELT = {
    'Bo Hai': 'Bohai Sea',
    'Estrecho de Magellanes': 'Strait of Magellan',
    'Golfo de California': 'Gulf of California',
    'Golfo de Panamá': 'Gulf of Panama',
    'Inner Sea': 'Seto Inland Sea',
  };
  /**
   * Drawn far beyond what the name is used for (an ice shelf, the whole south
   * coast of a continent, part of the next sea), so the box is the smaller.
   */
  const DRAWN_WIDER = {
    'Bristol Channel': 0.7,
    'Great Australian Bight': 0.4,
    'Indian Ocean': 0.7,
    'Ross Sea': 0.45,
    'Weddell Sea': 0.65,
  };
  /** Drawn as a sliver beside the water the name is used for. */
  const SLIVERS = new Set([
    'Bab el Mandeb',
    'La Pérouse Strait',
    'Scotia Sea',
    'Strait of Gibraltar',
    'Yucatan Channel',
  ]);
  const seas = naturalEarthSeas();
  let compared = 0;
  for (const [name, rings] of seas) {
    const place = findSeaPlace(SPELT[name] ?? name);
    if (!place) continue;
    compared += 1;
    const share = shareCovered(rings, place.bounds);
    const least = DRAWN_WIDER[name] ?? 0.9;
    assert.ok(share >= least, `${place.name} covers ${share.toFixed(2)}`);
    if (SLIVERS.has(name)) continue;
    const { lat, lon } = place.point;
    assert.ok(
      rings.some((ring) => ringHolds(ring, lat, lon)),
      `${place.name}: point outside the sea`,
    );
  }
  assert.ok(compared >= 120, String(compared));

  // Every point is open water. It draws no canals, lakes or Danish belts.
  const water = [...seas.values()].flat();
  for (const { name, point } of SEA_PLACES)
    if (!/Canal|Lake|Great Belt|Danish straits/.test(name))
      assert.ok(
        water.some((ring) => ringHolds(ring, point.lat, point.lon)),
        `${name}: point on land`,
      );
});
