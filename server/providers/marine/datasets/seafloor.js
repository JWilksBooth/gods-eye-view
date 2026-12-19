/**
 * The named seafloor: seamounts, trenches, ridges, basins and canyons from
 * the GEBCO Gazetteer of Undersea Feature Names (IHO-IOC), served by NOAA.
 */
import {
  cleanText,
  finite,
  marineFeature,
  meanPosition,
  sourceId,
} from '../common.js';

const GAZETTEER = 'https://www.ngdc.noaa.gov/gazetteer/api/v1/feature-export';
const PAGE_SIZE = 200;
const MAX_PAGES = 60;

const KIND_PATTERNS = Object.freeze([
  [
    'seamount',
    /seamount|guyot|knoll|hill|peak|pinnacle|tablemount|mound|caldera|volcano/i,
  ],
  ['trench', /trench|trough|deep|hole|moat/i],
  ['ridge', /ridge|rise|spur|escarpment|sill|levee|fracture zone/i],
  ['canyon', /canyon|channel|valley|gap|passage|saddle/i],
  ['basin', /basin|plain|fan|apron|slope/i],
  [
    'plateau',
    /plateau|bank|shoal|reef|terrace|shelf|borderland|province|promontory/i,
  ],
]);

export function seafloorKind(genericTerm) {
  const term = String(genericTerm || '');
  return (
    KIND_PATTERNS.find(([, pattern]) => pattern.test(term))?.[0] || 'other'
  );
}

/** The centre of a WKT geometry's coordinates: where its name sits. */
export function wktCenter(wkt) {
  const pairs = String(wkt ?? '').matchAll(
    /(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)/g,
  );
  return meanPosition(
    [...pairs].map((match) => [Number(match[1]), Number(match[2])]),
  );
}

export function gazetteerFeature(item) {
  const point =
    finite(item.singlePointLatitude) !== null &&
    finite(item.singlePointLongitude) !== null
      ? { lat: item.singlePointLatitude, lon: item.singlePointLongitude }
      : wktCenter(item.geometries?.[0]);
  if (!point) return null;
  const name = cleanText(item.name, 100);
  const term = cleanText(item.genericTerm, 60);
  return marineFeature({
    id: sourceId('gebco', item.featureId),
    kind: seafloorKind(term),
    name: name && term ? `${name} ${term}` : name,
    lat: point.lat,
    lon: point.lon,
    url: /^\d+$/.test(String(item.featureId))
      ? `https://www.ngdc.noaa.gov/gazetteer/feature/${item.featureId}`
      : null,
    props: {
      feature: term,
      minDepth: finite(item.minDepth),
      maxDepth: finite(item.maxDepth),
      relief: finite(item.totalRelief),
      size: cleanText(item.dimension, 60),
      // Zero stands for a year nobody entered.
      discovered: finite(item.discoveryYear) || null,
      named: finite(item.proposalYear) || null,
      history: cleanText(item.history, 360),
    },
  });
}

export const seafloorNames = {
  id: 'gebco-undersea-features',
  label: 'GEBCO undersea feature names',
  attribution: 'GEBCO Gazetteer of Undersea Feature Names (IHO-IOC)',
  refreshMs: 30 * 24 * 60 * 60_000,
  staleMaxMs: 365 * 24 * 60 * 60_000,
  persist: true,
  async load({ fetchUpstream, signal }) {
    const page = (number) =>
      fetchUpstream(
        `${GAZETTEER}?format=json&approvalState=APPROVED&itemsPerPage=${PAGE_SIZE}&page=${number}`,
        { signal, timeoutMs: 60_000 },
      );
    const first = await page(1);
    const total = Math.min(MAX_PAGES, Number(first?.totalPages) || 1);
    const items = [...(first?.items || [])];
    // A few pages at a time: polite to the service, quick enough for a cache
    // that is rebuilt once a month.
    for (let next = 2; next <= total; next += 4) {
      const batch = await Promise.all(
        [next, next + 1, next + 2, next + 3]
          .filter((number) => number <= total)
          .map((number) => page(number)),
      );
      for (const answer of batch) items.push(...(answer?.items || []));
    }
    const features = items.map(gazetteerFeature).filter(Boolean);
    if (features.length < 1000)
      throw new Error('Undersea feature answer too small');
    return features;
  },
};
