/**
 * EMODnet Human Activities: Europe's open seabed and offshore record
 * (platforms, pipelines, wind farms, cables, wrecks, dumped munitions,
 * marinas, military areas), served as WFS. CC BY 4.0.
 */
import { queryError } from '../store.js';
import { decodeXml } from './observations.js';
import {
  cleanText,
  finite,
  finiteWithin,
  marineFeature,
  parseBbox,
} from '../common.js';

const WFS = 'https://ows.emodnet-humanactivities.eu/wfs';
const ATTRIBUTION = 'EMODnet Human Activities (CC BY 4.0)';
const DAY_MS = 24 * 60 * 60_000;

/** WFS 1.0.0: axis order is always lon,lat, whatever the server's default. */
function wfsUrl(typeName, { bbox = null, maxFeatures } = {}) {
  const params = new URLSearchParams({
    service: 'WFS',
    version: '1.0.0',
    request: 'GetFeature',
    typeName: `emodnet:${typeName}`,
    outputFormat: 'application/json',
    srsName: 'EPSG:4326',
    maxFeatures: String(maxFeatures),
  });
  if (bbox) params.set('bbox', bbox.join(','));
  return `${WFS}?${params}`;
}

/** A cell as text. Some hold `&amp;` for an ampersand. */
const text = (value, max = 160) => {
  const cleaned = cleanText(value && decodeXml(value), max);
  return cleaned && !/^(n\/?a|n\.a\.|unknown|null)$/i.test(cleaned)
    ? cleaned
    : null;
};
const positive = (value) => {
  const number = finite(value);
  return number !== null && number > 0 ? number : null;
};
const year = (value) => {
  const match = /(\d{4})/.exec(String(value ?? ''));
  return match ? Number(match[1]) : null;
};
/** Several columns of one thing as a list: `Denmark, Sweden`. */
const listed = (...values) =>
  values
    .map((value) => text(value))
    .filter(Boolean)
    .join(', ') || null;
/** `OutOfUse` and `ABANDONED` written like any other status. */
const plain = (value) => {
  const words = text(value, 60)
    ?.replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase();
  return words ? words[0].toUpperCase() + words.slice(1) : null;
};

/**
 * One EMODnet feature type as a dataset.
 * @param {object} options
 * @param {string} options.id Dataset id.
 * @param {string|string[]} options.typeNames WFS feature types to merge.
 * @param {(properties: object, typeName: string) => object|null} options.map
 *   Feature properties to `{kind, name, props, url?, time?}`.
 * @param {boolean} [options.byView] Ask the service for the view only: for
 *   types too large to hold whole.
 * @param {number} [options.maxBytes] The largest answer read, for a type whose
 *   lines are surveyed more finely than the shared cap allows.
 */
function emodnetDataset({
  id,
  label,
  typeNames,
  map,
  byView = false,
  maxFeatures = 20_000,
  maxBytes,
  geometryOptions = { maxVertices: 600, tolerance: 0.0015 },
  refreshMs = 7 * DAY_MS,
}) {
  const types = Array.isArray(typeNames) ? typeNames : [typeNames];
  const load = async ({ args, fetchUpstream, signal }) => {
    const answers = await Promise.all(
      types.map(async (typeName) => {
        try {
          const collection = await fetchUpstream(
            wfsUrl(typeName, { bbox: args.bbox ?? null, maxFeatures }),
            { signal, timeoutMs: 60_000, ...(maxBytes ? { maxBytes } : {}) },
          );
          if (!Array.isArray(collection?.features))
            throw new Error('EMODnet answered without a feature list');
          return { typeName, features: collection.features };
        } catch (error) {
          // One provider's layer failing must not blank the others.
          if (types.length === 1) throw error;
          return { typeName, features: [], error };
        }
      }),
    );
    if (answers.every((answer) => answer.error)) throw answers[0].error;
    const features = [];
    for (const { typeName, features: rows } of answers)
      for (const row of rows) {
        const mapped = map(row.properties || {}, typeName);
        if (!mapped) continue;
        const point =
          row.geometry?.type === 'Point' ? row.geometry.coordinates : null;
        features.push(
          marineFeature({
            id: `${id}:${row.id ?? `${typeName}.${features.length}`}`,
            lat: point?.[1],
            lon: point?.[0],
            geometry: point ? null : row.geometry,
            geometryOptions,
            ...mapped,
          }),
        );
      }
    return {
      features: features.filter(Boolean),
      partial: answers.some((answer) => answer.error),
      // As many as were asked for: there are more where these came from.
      meta: answers.some((answer) => answer.features.length >= maxFeatures)
        ? { truncated: true }
        : null,
    };
  };
  return {
    id,
    label: label || 'EMODnet',
    attribution: ATTRIBUTION,
    refreshMs,
    staleMaxMs: 90 * DAY_MS,
    ...(byView
      ? {
          maxEntries: 24,
          query(params) {
            const bbox = parseBbox(params.get('bbox'));
            if (!bbox) throw queryError('bbox_required');
            if (bbox[2] - bbox[0] > 30 || bbox[3] - bbox[1] > 30)
              throw queryError('bbox_too_large');
            return { key: bbox.join(','), bbox };
          },
        }
      : { persist: true }),
    load,
  };
}

const platformKind = (status) => {
  const value = String(status || '').toLowerCase();
  if (/remov|decommission|abandon/.test(value)) return 'decommissioned';
  if (/construct|planned|proposed/.test(value)) return 'planned';
  return 'platform';
};

export const emodnetPlatforms = emodnetDataset({
  id: 'emodnet-platforms',
  label: 'EMODnet platforms',
  typeNames: 'platforms',
  map: (p) => ({
    kind: platformKind(p.current_status),
    name: text(p.name),
    props: {
      country: text(p.country),
      status: text(p.current_status),
      structure: text(p.category),
      function: text(p.function),
      operator: text(p.operator),
      product: text(p.primary_production),
      waterDepth: positive(p.water_depth),
      since: year(p.production_start || p.valid_from),
      source: 'EMODnet',
    },
  }),
});

const mediumKind = (medium) => {
  const value = String(medium || '').toLowerCase();
  if (/gas|condensate/.test(value) && !/oil/.test(value)) return 'gas';
  if (/oil|crude/.test(value)) return 'oil';
  if (/water|chemical|methanol|glycol/.test(value)) return 'service';
  return 'pipeline';
};

export const emodnetPipelines = emodnetDataset({
  id: 'emodnet-pipelines',
  label: 'EMODnet pipelines',
  typeNames: 'pipelines',
  geometryOptions: { maxVertices: 400, tolerance: 0.003 },
  map: (p) => ({
    kind: mediumKind(p.medium),
    name: text(p.name),
    props: {
      country: text(p.country),
      status: text(p.status),
      medium: text(p.medium),
      operator: text(p.operator),
      // A few rows hold millimetres in this column for inches.
      diameterIn: finiteWithin(p.size_in, 0.25, 72),
      lengthKm: positive(p.length_m) ? positive(p.length_m) / 1000 : null,
      from: text(p.from_loc),
      to: text(p.to_loc),
      since: year(p.year),
      source: 'EMODnet',
    },
  }),
});

const windKind = (status) => {
  const value = String(status || '').toLowerCase();
  if (/production|operational/.test(value)) return 'operational';
  if (/construction/.test(value)) return 'construction';
  if (/decommission|dismantled/.test(value)) return 'decommissioned';
  return 'planned';
};
const windFarm = (p) => ({
  kind: windKind(p.status),
  name: text(p.name),
  props: {
    country: text(p.country),
    status: text(p.status),
    turbines: positive(p.n_turbines),
    capacityMw: positive(p.power_mw),
    foundation: text(p.type_inst),
    since: year(p.year),
    coastKm: positive(p.dist_coast) ? positive(p.dist_coast) / 1000 : null,
    source: 'EMODnet',
  },
});

export const emodnetWindFarms = emodnetDataset({
  id: 'emodnet-wind-farms',
  label: 'EMODnet wind farms',
  typeNames: ['windfarmspoly', 'windfarms'],
  geometryOptions: { maxVertices: 200, tolerance: 0.002 },
  map: windFarm,
});

/**
 * What state a cable is in, as each national record says it: the French
 * register numbers its own (2 is retired), the French charts carry S-57 codes,
 * and the Spanish record says it where the others have a name.
 */
function cableStatus(p, typeName) {
  switch (typeName) {
    case 'sigcables':
      return { 1: 'In use', 2: 'Out of use' }[p.status] ?? null;
    case 'shomcables':
    case 'pcablesshom':
      return Number(p.status) === 4 ? 'Not in use' : null;
    case 'cicacables':
      if (/abandonad/i.test(p.name)) return 'Abandoned';
      return /operativ/i.test(p.name) ? 'In use' : null;
    default:
      return plain(p.status);
  }
}

export const emodnetTelecomCables = emodnetDataset({
  id: 'emodnet-telecom-cables',
  label: 'EMODnet telecom cables',
  typeNames: [
    'sigcables',
    'shomcables',
    'bshcontiscables',
    'cicacables',
    'maltacables',
    'ukfibrecables',
  ],
  geometryOptions: { maxVertices: 300, tolerance: 0.003 },
  map: (p, typeName) => ({
    kind: 'telecom',
    name:
      typeName === 'cicacables'
        ? null
        : text(p.name || p.name_ || p.pipe_name || p.desc_),
    props: {
      status: cableStatus(p, typeName),
      operator: text(p.operator),
      since: year(p.year || p.inst_year || p.start_date),
      source: 'EMODnet',
    },
  }),
});

export const emodnetPowerCables = emodnetDataset({
  id: 'emodnet-power-cables',
  label: 'EMODnet power cables',
  typeNames: ['pcablesbshcontis', 'pcablesshom', 'pcablesnve'],
  // The German layer is 29 MB for 89 cables.
  maxBytes: 64 * 1024 * 1024,
  geometryOptions: { maxVertices: 120, tolerance: 0.004 },
  // The French layer draws its cables and says no more; the German one has a
  // name and a status, the Norwegian one the rest.
  map: (p, typeName) => ({
    kind: 'power',
    name: text(p.navn || p.name_?.replaceAll('_', ' ')),
    props: {
      status: cableStatus(p, typeName),
      operator: text(p.eier),
      voltageKv: positive(p.spenning_k),
      since: year(p.driftsatta),
      source: 'EMODnet',
    },
  }),
});

export const emodnetHeritageWrecks = emodnetDataset({
  id: 'emodnet-heritage-wrecks',
  label: 'EMODnet heritage wrecks',
  typeNames: 'heritageshipwrecks',
  map: (p) => ({
    kind: 'heritage',
    name: text(p.name),
    props: {
      country: text(p.country),
      what: text(p.obj_type, 200),
      vessel: text(p.ship_char, 200),
      sunk: text(p.sink_yr, 40),
      story: text(p.sink_context, 320),
      protection: text(p.statutory, 120),
      depth: positive(p.max_depth) ?? positive(p.depth_info),
      lengthM: positive(p.object_length),
      source: text(p.source_inf, 80),
    },
  }),
});

export const emodnetMunitions = emodnetDataset({
  id: 'emodnet-munitions',
  label: 'EMODnet dumped munitions',
  typeNames: 'munitions',
  map: (p) => ({
    kind: 'munitions',
    name: text(p.munition_type) || 'Dumped munitions',
    props: {
      what: text(p.munition_type),
      note: text(p.description, 300),
      reported: text(p.thedate, 40),
      coastKm: positive(p.dist_coast) ? positive(p.dist_coast) / 1000 : null,
      source: 'EMODnet / OSPAR',
    },
  }),
});

export const emodnetMarinas = emodnetDataset({
  id: 'emodnet-marinas',
  label: 'EMODnet marinas',
  typeNames: 'emodnetmarinas',
  map: (p) => ({
    kind: 'marina',
    name: text(p.name),
    props: {
      country: text(p.country),
      berths: positive(p.berths_n),
      source: text(p.source, 80),
    },
  }),
});

export const emodnetMilitaryAreas = emodnetDataset({
  id: 'emodnet-military-areas',
  label: 'EMODnet military areas',
  typeNames: 'militaryareaspoly',
  geometryOptions: { maxVertices: 120, tolerance: 0.004 },
  // The record names no area: what it is used for tells them apart.
  map: (p) => ({
    kind: 'military',
    url: p.resource,
    props: {
      country: listed(p.country, p.country_2, p.country_3),
      use: listed(p.type_1, p.type_2, p.type_3),
      status: text(p.status),
      source: 'EMODnet',
    },
  }),
});

const wreckKind = (category) =>
  /dangerous/i.test(String(category || '')) &&
  !/non-dangerous/i.test(String(category || ''))
    ? 'dangerous'
    : 'wreck';

/** UKHO's worldwide wreck record: too large to hold whole, so asked by view. */
export const ukhoWrecks = emodnetDataset({
  id: 'ukho-wrecks',
  label: 'UKHO wrecks',
  typeNames: 'wwshipwrecks',
  byView: true,
  maxFeatures: 6000,
  refreshMs: 7 * DAY_MS,
  map: (p) => ({
    kind: wreckKind(p.wreck_cate),
    name: text(p.name),
    props: {
      category: text(p.wreck_cate),
      vessel: text(p.type),
      flag: text(p.flag, 60),
      sunk: year(p.date_sunk),
      depth: positive(p.depth),
      waterDepth: positive(p.water_dept),
      lengthM: positive(p.length),
      tonnage: positive(p.tonnage),
      cargo: text(p.cargo, 120),
      state: text(p.water_leve, 80),
      surveyed: text(p.status, 80),
      source: 'UKHO via EMODnet (OGL v3)',
    },
  }),
});
