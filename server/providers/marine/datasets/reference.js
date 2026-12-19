/**
 * Reference layers that change slowly: the world's lighthouses and its
 * best-known shipwrecks (Wikidata, CC0) and the main shipping lanes.
 */
import { cleanText, finite, marineFeature, parseTime } from '../common.js';

const DAY_MS = 24 * 60 * 60_000;
const WIKIDATA_SPARQL = 'https://query.wikidata.org/sparql';
const WIKIDATA_ATTRIBUTION = 'Wikidata (CC0)';

// ── Wikidata ──────────────────────────────────────────────────────────────

/**
 * Heights and ranges are read in Wikidata's normalized form, which is always
 * metres: the plain value (`wdt:`) is a bare number in whichever unit its
 * editor picked, feet, kilometres and nautical miles among them. `BestRank`
 * keeps to the statements `wdt:` would have given.
 */
const LIGHTHOUSES_QUERY = `
SELECT ?item ?itemLabel ?coord ?height ?focalHeight ?range ?inception ?arlhs ?nga ?article WHERE {
  ?item wdt:P31/wdt:P279* wd:Q39715 ; wdt:P625 ?coord .
  OPTIONAL { ?item p:P2048 [ a wikibase:BestRank ; psn:P2048/wikibase:quantityAmount ?height ] }
  OPTIONAL { ?item p:P2923 [ a wikibase:BestRank ; psn:P2923/wikibase:quantityAmount ?focalHeight ] }
  OPTIONAL { ?item p:P2929 [ a wikibase:BestRank ; psn:P2929/wikibase:quantityAmount ?range ] }
  OPTIONAL { ?item wdt:P571 ?inception }
  OPTIONAL { ?item wdt:P2980 ?arlhs }
  OPTIONAL { ?item wdt:P3563 ?nga }
  OPTIONAL { ?article schema:about ?item ; schema:isPartOf <https://en.wikipedia.org/> }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en,mul" }
}`;

const WRECKS_QUERY = `
SELECT DISTINCT ?item ?itemLabel ?coord ?date ?retired ?ended ?article ?sitelinks WHERE {
  { ?item wdt:P31 wd:Q852190 } UNION { ?item wdt:P793 wd:Q906512 }
  ?item wdt:P625 ?coord ; wikibase:sitelinks ?sitelinks .
  FILTER(?sitelinks > 0)
  OPTIONAL { ?item p:P793 ?st . ?st ps:P793 wd:Q906512 ; pq:P585 ?date }
  OPTIONAL { ?item wdt:P730 ?retired }
  OPTIONAL { ?item wdt:P576 ?ended }
  OPTIONAL { ?article schema:about ?item ; schema:isPartOf <https://en.wikipedia.org/> }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en,mul" }
}`;

async function sparql(query, { fetchUpstream, signal }) {
  const url = `${WIKIDATA_SPARQL}?format=json&query=${encodeURIComponent(
    query.replace(/\s+/g, ' ').trim(),
  )}`;
  const payload = await fetchUpstream(url, {
    headers: { Accept: 'application/sparql-results+json' },
    signal,
    timeoutMs: 90_000,
  });
  const bindings = payload?.results?.bindings;
  if (!Array.isArray(bindings)) throw new Error('Wikidata: no result table');
  return bindings;
}

const value = (binding, name) => binding?.[name]?.value ?? null;

/** `Point(lon lat)` as `{lon, lat}`, or null. */
export function wktPoint(text) {
  const match =
    /^Point\(\s*(-?[\d.]+(?:e-?\d+)?)\s+(-?[\d.]+(?:e-?\d+)?)\s*\)$/i.exec(
      String(text || '').trim(),
    );
  if (!match) return null;
  const lon = Number(match[1]);
  const lat = Number(match[2]);
  return Number.isFinite(lon) && Number.isFinite(lat) ? { lon, lat } : null;
}

const entityId = (uri) => /\/(Q\d+)$/.exec(String(uri || ''))?.[1] ?? null;

/** An unlabelled item comes back named by its id, which is no name at all. */
const itemName = (binding) => {
  const label = cleanText(value(binding, 'itemLabel'), 120);
  return label && !/^Q\d+$/.test(label) ? label : null;
};

const articleUrl = (binding, id) => {
  const article = value(binding, 'article');
  return article && /^https:\/\//.test(article)
    ? article
    : `https://www.wikidata.org/wiki/${id}`;
};

const yearOf = (iso) => {
  const match = /^(-?\d{1,4})-/.exec(String(iso || ''));
  return match ? Number(match[1]) : null;
};

const METRES_PER_NM = 1852;
/** A light that reaches this far (nautical miles) is drawn as a major light. */
const MAJOR_LIGHT_RANGE_NM = 15;

/**
 * A length in metres, counted in units of `unitMetres` to one decimal; null
 * when that leaves nothing. One decimal because light lists give ranges to a
 * tenth of a mile, and a height entered in feet is no round number of metres.
 */
const toTenths = (metres, unitMetres = 1) => {
  const length = Math.round(((metres ?? 0) / unitMetres) * 10) / 10;
  return length > 0 ? length : null;
};

/** Wikidata's lighthouse rows as one feature per lighthouse. */
export function lighthouseFeatures(bindings) {
  const byId = new Map();
  for (const binding of Array.isArray(bindings) ? bindings : []) {
    const id = entityId(value(binding, 'item'));
    const point = wktPoint(value(binding, 'coord'));
    if (!id || !point) continue;
    const range = finite(value(binding, 'range')) ?? 0;
    const held = byId.get(id);
    // A lighthouse with two heights or two list numbers returns one row each.
    // So does a light whose coloured sectors reach differently far: its range
    // is the farthest of them, in whatever order the rows come.
    if (!held) byId.set(id, { binding, point, range });
    else held.range = Math.max(held.range, range);
  }
  const features = [];
  for (const [id, { binding, point, range }] of byId) {
    const rangeNm = toTenths(range, METRES_PER_NM);
    const feature = marineFeature({
      id: `wd:${id}`,
      kind:
        rangeNm !== null && rangeNm >= MAJOR_LIGHT_RANGE_NM
          ? 'major'
          : 'lighthouse',
      name: itemName(binding),
      lat: point.lat,
      lon: point.lon,
      url: articleUrl(binding, id),
      props: {
        rangeNm,
        focalHeightM: toTenths(finite(value(binding, 'focalHeight'))),
        towerHeightM: toTenths(finite(value(binding, 'height'))),
        built: yearOf(value(binding, 'inception')),
        arlhs: cleanText(value(binding, 'arlhs'), 20),
        ngaNumber: cleanText(value(binding, 'nga'), 20),
      },
    });
    if (feature?.name) features.push(feature);
  }
  return features;
}

export const wikidataLighthouses = {
  id: 'wikidata-lighthouses',
  label: 'Wikidata lighthouses',
  attribution: WIKIDATA_ATTRIBUTION,
  refreshMs: 30 * DAY_MS,
  staleMaxMs: 365 * DAY_MS,
  persist: true,
  // A copy of version 1 holds heights and ranges in mixed units.
  version: 2,
  async load({ fetchUpstream, signal }) {
    const features = lighthouseFeatures(
      await sparql(LIGHTHOUSES_QUERY, { fetchUpstream, signal }),
    );
    if (features.length < 500) throw new Error('Wikidata lighthouses: too few');
    return features;
  },
};

/** The age a wreck belongs to, from the year it was lost. */
export function wreckEra(year) {
  if (!Number.isFinite(year)) return 'undated';
  if (year < 1500) return 'ancient';
  if (year < 1850) return 'sail';
  if (year < 1914) return 'steam';
  if (year <= 1918) return 'ww1';
  if (year < 1939) return 'interwar';
  if (year <= 1945) return 'ww2';
  return 'modern';
}

/** Wikidata's shipwreck rows as features, best known first. */
export function famousWreckFeatures(bindings) {
  const byId = new Map();
  for (const binding of Array.isArray(bindings) ? bindings : []) {
    const id = entityId(value(binding, 'item'));
    const point = wktPoint(value(binding, 'coord'));
    if (!id || !point) continue;
    // The date of the wrecking where it is recorded; otherwise the day the
    // ship left service or ceased to exist, which for a wreck is the same day.
    const date =
      value(binding, 'date') ||
      value(binding, 'retired') ||
      value(binding, 'ended');
    const held = byId.get(id);
    // Keep the row that carries a date when rows repeat.
    if (held && (held.date || !date)) continue;
    byId.set(id, { binding, point, date });
  }
  const features = [];
  for (const [id, { binding, point, date }] of byId) {
    const lost = yearOf(date);
    const feature = marineFeature({
      id: `wd:${id}`,
      kind: wreckEra(lost),
      name: itemName(binding),
      lat: point.lat,
      lon: point.lon,
      time: lost !== null && lost >= 1970 ? parseTime(date) : null,
      url: articleUrl(binding, id),
      props: {
        lost,
        wikis: finite(value(binding, 'sitelinks')),
        source: 'Wikidata',
      },
    });
    if (feature?.name) features.push(feature);
  }
  return features.sort((a, b) => (b.props.wikis ?? 0) - (a.props.wikis ?? 0));
}

export const wikidataWrecks = {
  id: 'wikidata-wrecks',
  label: 'Wikidata shipwrecks',
  attribution: WIKIDATA_ATTRIBUTION,
  refreshMs: 30 * DAY_MS,
  staleMaxMs: 365 * DAY_MS,
  persist: true,
  async load({ fetchUpstream, signal }) {
    const features = famousWreckFeatures(
      await sparql(WRECKS_QUERY, { fetchUpstream, signal }),
    );
    if (features.length < 100) throw new Error('Wikidata wrecks: too few');
    return features;
  },
};

// ── Shipping lanes ────────────────────────────────────────────────────────

const SHIPPING_LANES =
  'https://raw.githubusercontent.com/newzealandpaul/Shipping-Lanes/main/data/Shipping_Lanes_v1.geojson';

const laneKind = (type) => {
  const value = String(type || '').toLowerCase();
  if (value.startsWith('major')) return 'major';
  if (value.startsWith('middle')) return 'middle';
  return 'minor';
};

const LANE_NAMES = Object.freeze({
  major: 'Major shipping lane',
  middle: 'Secondary shipping lane',
  minor: 'Minor shipping lane',
});

/**
 * The lane collection (three MultiLineStrings) as one feature per drawn
 * segment, so a view keeps the segments it shows instead of whole oceans.
 */
export function shippingLaneFeatures(collection) {
  const features = [];
  for (const source of Array.isArray(collection?.features)
    ? collection.features
    : []) {
    const kind = laneKind(source?.properties?.Type);
    const geometry = source?.geometry;
    const parts =
      geometry?.type === 'MultiLineString'
        ? geometry.coordinates
        : geometry?.type === 'LineString'
          ? [geometry.coordinates]
          : [];
    parts.forEach((coordinates, index) => {
      const feature = marineFeature({
        id: `lane:${kind}:${index}`,
        kind,
        name: LANE_NAMES[kind],
        geometry: { type: 'LineString', coordinates },
        geometryOptions: { maxVertices: 600 },
        props: { rank: source?.properties?.Type ?? null },
      });
      if (feature) features.push(feature);
    });
  }
  return features;
}

export const shippingLanes = {
  id: 'shipping-lanes',
  label: 'Global shipping lanes',
  attribution: 'Benden, P. (2022) Global Shipping Lanes (CC BY 4.0)',
  refreshMs: 90 * DAY_MS,
  staleMaxMs: 730 * DAY_MS,
  persist: true,
  async load({ fetchUpstream, signal }) {
    const features = shippingLaneFeatures(
      await fetchUpstream(SHIPPING_LANES, { signal, timeoutMs: 60_000 }),
    );
    if (!features.length) throw new Error('Shipping lanes: no features');
    return features;
  },
};
