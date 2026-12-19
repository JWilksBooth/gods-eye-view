/**
 * How ships are guided and where they wait: US aids to navigation, routing
 * measures (traffic lanes, fairways, areas to be avoided), anchorages, pilot
 * boarding areas and danger zones from NOAA's Marine Cadastre, and the RNLI's
 * lifeboat stations around the UK and Ireland.
 */
import { queryError } from '../store.js';
import {
  cleanText,
  fetchArcgisFeatures,
  finite,
  marineFeature,
  parseBbox,
  parseTime,
  sourceId,
} from '../common.js';

const DAY_MS = 24 * 60 * 60_000;
const CADASTRE = 'https://coast.noaa.gov/arcgis/rest/services/Hosted';
const CADASTRE_ATTRIBUTION =
  'NOAA Office for Coastal Management, Marine Cadastre';
const RNLI_STATIONS =
  'https://services1.arcgis.com/evM5NkxAYjTi6XPw/arcgis/rest/services/RNLI_Lifeboat_Station_locations/FeatureServer/0';

const text = (value, max = 160) => cleanText(value, max);
const cadastreLayer = (name) => `${CADASTRE}/${name}/FeatureServer/0`;

// ── Aids to navigation ────────────────────────────────────────────────────

/** A view of the light list wider than this holds too many aids to draw. */
const ATON_MAX_SPAN_DEG = 4;
const ATON_MAX_FEATURES = 6000;

/** A US light-list aid's name and structure as one of the layer's kinds. */
export function aidKind(name, structure) {
  const label = String(name || '');
  if (/\brange\b/i.test(label)) return 'range';
  if (/\blighted\b.*\bbuoy|\bbuoy\b.*\blighted\b/i.test(label))
    return 'lighted-buoy';
  if (/\bbuoy\b/i.test(label)) return 'buoy';
  if (/daybeacon|day beacon|\bdaymark/i.test(label)) return 'daybeacon';
  if (/\blight\b|lighthouse|\bbeacon\b/i.test(label)) return 'light';
  if (/buoy|\b(?:can|nun)\b/i.test(String(structure || ''))) return 'buoy';
  return 'other';
}

export const usAidsToNavigation = {
  id: 'us-aids-to-navigation',
  label: 'US aids to navigation',
  attribution: `US Coast Guard Light List via ${CADASTRE_ATTRIBUTION}`,
  refreshMs: 7 * DAY_MS,
  staleMaxMs: 120 * DAY_MS,
  maxEntries: 32,
  query(params) {
    const bbox = parseBbox(params.get('bbox'));
    if (!bbox) throw queryError('bbox_required');
    if (
      bbox[2] - bbox[0] > ATON_MAX_SPAN_DEG ||
      bbox[3] - bbox[1] > ATON_MAX_SPAN_DEG
    )
      throw queryError('bbox_too_large');
    return { key: bbox.join(','), bbox };
  },
  async load({ args, fetchUpstream, signal }) {
    const rows = await fetchArcgisFeatures(cadastreLayer('AtoNs'), {
      bbox: args.bbox,
      outFields:
        'objectid,lightlistnumber,aidname,characteristics,aidheight,aidrange,structure,remark',
      pageSize: 2000,
      maxFeatures: ATON_MAX_FEATURES,
      extra: { orderByFields: 'objectid' },
      fetchUpstream,
      signal,
      timeoutMs: 45_000,
    });
    const features = rows
      .map(({ properties: p, geometry }) =>
        marineFeature({
          id: sourceId('us-aton', p.objectid ?? p.lightlistnumber),
          kind: aidKind(p.aidname, p.structure),
          name: text(p.aidname),
          lat: geometry?.coordinates?.[1],
          lon: geometry?.coordinates?.[0],
          props: {
            lightList: finite(p.lightlistnumber),
            characteristic: text(p.characteristics, 120),
            heightFt: finite(p.aidheight),
            rangeNm: finite(p.aidrange),
            structure: text(p.structure, 200),
            remark: text(p.remark, 240),
          },
        }),
      )
      .filter(Boolean);
    // A crowded view can hold more aids than one answer.
    return { features, meta: rows.truncated ? { truncated: true } : null };
  },
};

// ── Routing measures, anchorages, pilot stations, danger zones ────────────

/** A routing measure's type as one of the layer's kinds. */
export function routingKind(type) {
  const value = String(type || '').toLowerCase();
  if (value.includes('separation')) return 'separation';
  if (value.includes('lane')) return 'lane';
  if (value.includes('precaution')) return 'precautionary';
  if (
    value.includes('avoid') ||
    value.includes('pssa') ||
    value.includes('sensitive')
  )
    return 'avoid';
  if (value.includes('fairway') || value.includes('route')) return 'fairway';
  return 'other';
}

const AREA_SHAPE = Object.freeze({ maxVertices: 160, tolerance: 0.0004 });

/** One whole Marine Cadastre polygon layer, mapped feature by feature. */
function cadastreAreas({ id, label, layer, outFields, map, maxFeatures }) {
  return {
    id,
    label,
    attribution: CADASTRE_ATTRIBUTION,
    refreshMs: 14 * DAY_MS,
    staleMaxMs: 180 * DAY_MS,
    persist: true,
    async load({ fetchUpstream, signal }) {
      const rows = await fetchArcgisFeatures(cadastreLayer(layer), {
        outFields,
        pageSize: 1000,
        maxFeatures,
        geometryPrecision: 4,
        extra: { orderByFields: 'objectid', maxAllowableOffset: '0.0003' },
        fetchUpstream,
        signal,
        timeoutMs: 60_000,
      });
      const features = rows
        .map(({ properties: p, geometry }) => {
          const mapped = map(p || {});
          return marineFeature({
            id: sourceId(id, p?.objectid),
            geometry,
            geometryOptions: AREA_SHAPE,
            ...mapped,
          });
        })
        .filter(Boolean);
      if (!features.length) throw new Error(`${label}: no features`);
      return features;
    },
  };
}

export const usRoutingMeasures = cadastreAreas({
  id: 'us-routing-measures',
  label: 'US vessel routing measures',
  layer: 'VesselRoutingMeasures',
  outFields: 'objectid,routetype,location,cfrsection,citation',
  maxFeatures: 2000,
  map: (p) => ({
    kind: routingKind(p.routetype),
    name: [text(p.routetype, 60), text(p.location, 90)]
      .filter(Boolean)
      .join(' · '),
    props: {
      type: text(p.routetype, 60),
      location: text(p.location, 120),
      rule: text(p.cfrsection, 80),
      citation: text(p.citation, 160),
      country: 'United States',
    },
  }),
});

export const usAnchorages = cadastreAreas({
  id: 'us-anchorages',
  label: 'US anchorage areas',
  layer: 'Anchorages',
  outFields:
    'objectid,anchoragename,anchoragetype,codefederalregulations,effectivedate,location',
  maxFeatures: 3000,
  map: (p) => ({
    kind: 'anchorage',
    name: text(p.anchoragename) || text(p.location),
    time: parseTime(p.effectivedate),
    props: {
      type: text(p.anchoragetype, 80),
      location: text(p.location, 120),
      rule: text(p.codefederalregulations, 80),
      country: 'United States',
    },
  }),
});

export const usPilotBoarding = cadastreAreas({
  id: 'us-pilot-boarding',
  label: 'US pilot boarding areas',
  layer: 'PilotBoardingAreas',
  outFields: 'objectid,stationname,description',
  maxFeatures: 1000,
  map: (p) => ({
    kind: 'pilot',
    name: text(p.stationname),
    props: {
      note: text(p.description, 320),
      country: 'United States',
    },
  }),
});

export const usDangerZones = cadastreAreas({
  id: 'us-danger-zones',
  label: 'US danger zones and restricted areas',
  layer: 'DangerZonesRestrictedAreas',
  outFields: 'objectid,boundaryname,boundarytype,agencyofuse,state',
  maxFeatures: 2000,
  map: (p) => ({
    kind: /danger/i.test(String(p.boundarytype || ''))
      ? 'danger'
      : 'restricted',
    name: text(p.boundaryname),
    props: {
      use: text(p.boundarytype, 80),
      agency: text(p.agencyofuse, 120),
      country: 'United States',
      state: text(p.state, 40),
      source: 'NOAA Marine Cadastre',
    },
  }),
});

// ── Lifeboat stations ─────────────────────────────────────────────────────

/** An RNLI station's boats as one of the layer's kinds. */
export function lifeboatKind(type) {
  const value = String(type || '').toUpperCase();
  if (value.includes('ALB')) return 'all-weather';
  if (value.includes('ILB')) return 'inshore';
  return 'other';
}

export const rnliStations = {
  id: 'rnli-lifeboat-stations',
  label: 'RNLI lifeboat stations',
  attribution: 'RNLI Open Data',
  refreshMs: 30 * DAY_MS,
  staleMaxMs: 365 * DAY_MS,
  persist: true,
  async load({ fetchUpstream, signal }) {
    const rows = await fetchArcgisFeatures(RNLI_STATIONS, {
      outFields:
        'OBJECTID,Station,StationType,County,Region,Country,ALBType,ILBType,URL',
      pageSize: 1000,
      maxFeatures: 2000,
      fetchUpstream,
      signal,
    });
    const features = rows
      .map(({ properties: p, geometry }) =>
        marineFeature({
          id: sourceId('rnli', p.OBJECTID),
          kind: lifeboatKind(p.StationType),
          name: text(p.Station) ? `${text(p.Station)} lifeboat station` : null,
          lat: geometry?.coordinates?.[1],
          lon: geometry?.coordinates?.[0],
          url: text(p.URL, 400),
          props: {
            allWeatherBoat: text(p.ALBType, 80),
            inshoreBoat: text(p.ILBType, 80),
            county: text(p.County, 60),
            region: text(p.Region, 60),
            operator: 'RNLI',
          },
        }),
      )
      .filter(Boolean);
    if (!features.length) throw new Error('RNLI: no stations');
    return features;
  },
};
