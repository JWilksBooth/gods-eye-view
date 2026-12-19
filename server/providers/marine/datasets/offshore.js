/**
 * Offshore oil, gas and wind structures outside Europe's EMODnet record: the
 * US Outer Continental Shelf (BOEM), the UK continental shelf (NSTA), Norway
 * (Sodir), US offshore wind turbines (Marine Cadastre) and the world's mobile
 * drilling units (NGA).
 */
import { queryError } from '../store.js';
import {
  cleanText,
  csvObjects,
  distinctFeatures,
  fetchArcgisFeatures,
  finite,
  finiteWithin,
  keepLongest,
  marineFeature,
  parseBbox,
  parseTime,
  sourceId,
  unzipEntry,
} from '../common.js';

const DAY_MS = 24 * 60 * 60_000;
const BOEM =
  'https://gis.boem.gov/arcgis/rest/services/BOEM_BSEE/MMC_Layers/MapServer';
const NSTA =
  'https://services-eu1.arcgis.com/OZMfUznmLTnWccBc/arcgis/rest/services';
const SODIR =
  'https://factmaps.sodir.no/api/rest/services/Factmaps/FactMapsWGS84/FeatureServer';
const TURBINES =
  'https://coast.noaa.gov/arcgis/rest/services/Hosted/OffshoreWindTurbines/FeatureServer/0';
const WIND_LEASES =
  'https://services7.arcgis.com/G5Ma95RzqJRPKsWL/arcgis/rest/services/Wind_Lease_Boundaries__BOEM_/FeatureServer/8';
const MODU_ARCHIVE = 'https://msi.nga.mil/apology_objects/MODU_csv.zip';

/** A view never draws more seabed lines than this; the longest are kept. */
const MAX_VIEW_LINES = 2500;
/** What Sodir calls the places on land its pipelines run to. */
const SODIR_ON_LAND = /^(?:onshore facility|landfall)$/i;

const text = (value, max = 160) => cleanText(value, max);
const yearOf = (ms) =>
  Number.isFinite(ms) ? new Date(ms).getUTCFullYear() : null;

/**
 * A width in millimetres as inches, to a tenth, like the other registers give
 * it. Null for one no pipeline has: a few rows hold a slip.
 */
const inches = (millimetres) => {
  const width = finiteWithin(millimetres, 6, 1830);
  return width === null ? null : Math.round((width / 25.4) * 10) / 10;
};

/** The view a dense line dataset is asked for. */
function viewQuery(maxSpanDeg) {
  return (params) => {
    const bbox = parseBbox(params.get('bbox'));
    if (!bbox) throw queryError('bbox_required');
    if (bbox[2] - bbox[0] > maxSpanDeg || bbox[3] - bbox[1] > maxSpanDeg)
      throw queryError('bbox_too_large');
    return { key: bbox.join(','), bbox };
  };
}

/**
 * A view's lines as its answer, saying so when there are more: the service
 * stopped before the last one, or the view draws only the longest.
 */
function viewLines(rows, lines) {
  const distinct = distinctFeatures(lines);
  const cut = rows.truncated === true || distinct.length > MAX_VIEW_LINES;
  return {
    features: keepLongest(distinct, MAX_VIEW_LINES),
    meta: cut ? { truncated: true } : null,
  };
}

export const boemPlatforms = {
  id: 'boem-platforms',
  label: 'BOEM platforms',
  attribution: 'US BOEM / BSEE',
  refreshMs: 7 * DAY_MS,
  staleMaxMs: 120 * DAY_MS,
  persist: true,
  async load({ fetchUpstream, signal }) {
    const rows = await fetchArcgisFeatures(`${BOEM}/0`, {
      pageSize: 5000,
      maxFeatures: 10_000,
      extra: { orderByFields: 'OBJECTID' },
      fetchUpstream,
      signal,
    });
    const platforms = rows.map(({ properties: p, geometry }) => {
      const removed = parseTime(p.REMOVAL_DATE);
      return marineFeature({
        id: sourceId('boem-platform', p.COMPLEX_ID_NUM ?? p.OBJECTID),
        kind: removed ? 'decommissioned' : 'platform',
        name: p.COMPLEX_ID_NUM ? `Complex ${p.COMPLEX_ID_NUM}` : null,
        lat: geometry?.coordinates?.[1],
        lon: geometry?.coordinates?.[0],
        props: {
          country: 'United States',
          status: removed ? 'Removed' : 'In place',
          since: yearOf(parseTime(p.INSTALL_DATE)),
          removed: yearOf(removed),
          source: 'BOEM / BSEE',
        },
      });
    });
    return distinctFeatures(platforms);
  },
};

export const boemPipelines = {
  id: 'boem-pipelines',
  label: 'BOEM pipelines',
  attribution: 'US BOEM / BSEE',
  refreshMs: 7 * DAY_MS,
  staleMaxMs: 120 * DAY_MS,
  maxEntries: 24,
  query: viewQuery(30),
  async load({ args, fetchUpstream, signal }) {
    const rows = await fetchArcgisFeatures(`${BOEM}/2`, {
      bbox: args.bbox,
      pageSize: 5000,
      maxFeatures: 10_000,
      geometryPrecision: 4,
      extra: { orderByFields: 'OBJECTID', maxAllowableOffset: '0.001' },
      fetchUpstream,
      signal,
      timeoutMs: 60_000,
    });
    const lines = rows.map(({ properties: p, geometry }) =>
      marineFeature({
        id: sourceId('boem-pipeline', p.SEGMENT_NUM ?? p.OBJECTID),
        kind: 'pipeline',
        name: p.SEGMENT_NUM ? `Segment ${p.SEGMENT_NUM}` : null,
        geometry,
        geometryOptions: { maxVertices: 200, tolerance: 0.002 },
        props: { country: 'United States', source: 'BOEM / BSEE' },
      }),
    );
    return viewLines(rows, lines);
  },
};

/** NSTA's layer names carry a release date, so the layer id is looked up. */
async function nstaLayerUrl(service, fetchUpstream, signal) {
  const base = `${NSTA}/${encodeURIComponent(service)}/FeatureServer`;
  const meta = await fetchUpstream(`${base}?f=json`, { signal });
  const layer = (meta?.layers || [])[0];
  if (!layer || !Number.isInteger(layer.id))
    throw new Error('NSTA layer not found');
  return `${base}/${layer.id}`;
}

const nstaKind = (type, status) => {
  if (/removed|decommission|abandon/i.test(String(status || '')))
    return 'decommissioned';
  if (/fpso|fso|floating/i.test(String(type || ''))) return 'floating';
  return 'platform';
};

export const nstaSurface = {
  id: 'nsta-surface',
  label: 'UK NSTA offshore infrastructure',
  attribution: 'UK North Sea Transition Authority (OGL v3)',
  refreshMs: 7 * DAY_MS,
  staleMaxMs: 120 * DAY_MS,
  persist: true,
  async load({ fetchUpstream, signal }) {
    const layer = await nstaLayerUrl(
      'UKCS offshore infrastructure surface points WGS84',
      fetchUpstream,
      signal,
    );
    const rows = await fetchArcgisFeatures(layer, {
      pageSize: 2000,
      maxFeatures: 6000,
      extra: { orderByFields: 'OBJECTID' },
      fetchUpstream,
      signal,
    });
    return rows
      .map(({ properties: p, geometry }) =>
        marineFeature({
          id: sourceId('nsta-surface', p.FEATURE_ID ?? p.OBJECTID),
          kind: nstaKind(p.INF_TYPE, p.STATUS),
          name: text(p.NAME),
          lat: geometry?.coordinates?.[1],
          lon: geometry?.coordinates?.[0],
          props: {
            country: 'United Kingdom',
            status: text(p.STATUS),
            structure: text(p.INF_TYPE),
            operator: text(p.REP_GROUP),
            function: text(p.DESCRIPTIO, 200),
            system: text(p.PIPE_SYS),
            source: 'UK NSTA',
          },
        }),
      )
      .filter(Boolean);
  },
};

const fluidKind = (fluid) => {
  const value = String(fluid || '').toLowerCase();
  if (/gas|condensate/.test(value) && !/oil/.test(value)) return 'gas';
  if (/oil|crude/.test(value)) return 'oil';
  if (/water|chemical|methanol|hydraulic|glycol/.test(value)) return 'service';
  return 'pipeline';
};

export const nstaPipelines = {
  id: 'nsta-pipelines',
  label: 'UK NSTA pipelines',
  attribution: 'UK North Sea Transition Authority (OGL v3)',
  refreshMs: 7 * DAY_MS,
  staleMaxMs: 120 * DAY_MS,
  maxEntries: 24,
  query: viewQuery(30),
  async load({ args, fetchUpstream, signal }) {
    const layer = await nstaLayerUrl(
      'UKCS_offshore_infrastructure_pipeline_linear_(WGS84)',
      fetchUpstream,
      signal,
    );
    // Most of the 9,000 lines are metres-long well jumpers: a wide view asks
    // only for lines long enough to see at that scale.
    const span = Math.max(
      args.bbox[2] - args.bbox[0],
      args.bbox[3] - args.bbox[1],
    );
    const minLengthM =
      span > 12 ? 20_000 : span > 4 ? 5000 : span > 1.5 ? 1000 : 0;
    const rows = await fetchArcgisFeatures(layer, {
      bbox: args.bbox,
      where: minLengthM ? `LENGTH_M >= ${minLengthM}` : '1=1',
      pageSize: 2000,
      maxFeatures: 6000,
      geometryPrecision: 4,
      // Without an offset the service returns every survey vertex: megabytes
      // for a few hundred lines.
      extra: {
        orderByFields: 'OBJECTID',
        maxAllowableOffset: span > 4 ? '0.002' : '0.0005',
      },
      fetchUpstream,
      signal,
      timeoutMs: 60_000,
    });
    const lines = rows.map(({ properties: p, geometry }) =>
      marineFeature({
        id: sourceId('nsta-pipeline', p.NSTAPIPNO ?? p.OBJECTID),
        kind: fluidKind(p.FLUID),
        name: text(p.PIPE_NAME),
        geometry,
        geometryOptions: { maxVertices: 200, tolerance: 0.001 },
        props: {
          country: 'United Kingdom',
          status: text(p.STATUS),
          medium: text(p.FLUID),
          diameterIn: inches(p.DIAMETERMM),
          lengthKm: finite(p.LENGTH_M) ? finite(p.LENGTH_M) / 1000 : null,
          since: yearOf(parseTime(p.START_DATE)),
          note: text(p.DESCRIPTIO, 200),
          source: 'UK NSTA',
        },
      }),
    );
    return viewLines(rows, lines);
  },
};

const sodirKind = (phase, surface) => {
  if (/removed|decommission|abandon|disposal/i.test(String(phase || '')))
    return 'decommissioned';
  return surface === 'Y' ? 'platform' : 'subsea';
};

export const sodirFacilities = {
  id: 'sodir-facilities',
  label: 'Sodir facilities',
  attribution: 'Norwegian Offshore Directorate (NLOD)',
  refreshMs: 7 * DAY_MS,
  staleMaxMs: 120 * DAY_MS,
  persist: true,
  async load({ fetchUpstream, signal }) {
    const rows = await fetchArcgisFeatures(`${SODIR}/304`, {
      pageSize: 1000,
      maxFeatures: 5000,
      outFields:
        'OBJECTID,fclNpdidFacility,fclName,fclKind,fclPhase,fclFunctions,fclWaterDepth,fclStartupDate,fclSurface,fclBelongsToName,fclCurrentOperatorName,fclFactPageUrl',
      extra: { orderByFields: 'OBJECTID' },
      fetchUpstream,
      signal,
    });
    return rows
      .filter(({ properties: p }) => !SODIR_ON_LAND.test(text(p.fclKind) ?? ''))
      .map(({ properties: p, geometry }) =>
        marineFeature({
          id: sourceId('sodir-facility', p.fclNpdidFacility ?? p.OBJECTID),
          kind: sodirKind(p.fclPhase, p.fclSurface),
          name: text(p.fclName),
          lat: geometry?.coordinates?.[1],
          lon: geometry?.coordinates?.[0],
          url: p.fclFactPageUrl,
          props: {
            country: 'Norway',
            status: text(p.fclPhase),
            structure: text(p.fclKind),
            function: text(p.fclFunctions, 200),
            operator: text(p.fclCurrentOperatorName),
            field: text(p.fclBelongsToName),
            waterDepth: finite(p.fclWaterDepth) || null,
            since: yearOf(parseTime(p.fclStartupDate)),
            source: 'Sodir',
          },
        }),
      )
      .filter(Boolean);
  },
};

export const sodirPipelines = {
  id: 'sodir-pipelines',
  label: 'Sodir pipelines',
  attribution: 'Norwegian Offshore Directorate (NLOD)',
  refreshMs: 7 * DAY_MS,
  staleMaxMs: 120 * DAY_MS,
  persist: true,
  async load({ fetchUpstream, signal }) {
    const rows = await fetchArcgisFeatures(`${SODIR}/311`, {
      pageSize: 1000,
      maxFeatures: 2000,
      geometryPrecision: 4,
      extra: { orderByFields: 'OBJECTID', maxAllowableOffset: '0.002' },
      fetchUpstream,
      signal,
      timeoutMs: 60_000,
    });
    const lines = rows.map(({ properties: p, geometry }) =>
      marineFeature({
        id: sourceId('sodir-pipeline', p.pplNpdidPipeline ?? p.OBJECTID),
        kind: fluidKind(p.pplMedium),
        name: text(p.pplMapLabel || p.pplName),
        geometry,
        geometryOptions: { maxVertices: 400, tolerance: 0.003 },
        url: p.pplFactPageUrl,
        props: {
          country: 'Norway',
          status: text(p.pplCurrentPhase),
          medium: text(p.pplMedium),
          operator: text(p.cmpLongName),
          diameterIn: finite(p.pplDimension) || null,
          waterDepth: finite(p.pplWaterDepth) || null,
          from: text(p.fclNameFrom),
          to: text(p.fclNameTo),
          system: text(p.pplBelongsToName),
          source: 'Sodir',
        },
      }),
    );
    return distinctFeatures(lines);
  },
};

const turbineKind = (status) => {
  const value = String(status || '').toLowerCase();
  if (/operat|install|complete/.test(value)) return 'operational';
  if (/construct/.test(value)) return 'construction';
  if (/decommission|removed/.test(value)) return 'decommissioned';
  return 'planned';
};

export const usWindTurbines = {
  id: 'us-wind-turbines',
  label: 'US offshore wind turbines',
  attribution: 'NOAA / BOEM Marine Cadastre',
  refreshMs: 7 * DAY_MS,
  staleMaxMs: 120 * DAY_MS,
  persist: true,
  async load({ fetchUpstream, signal }) {
    const rows = await fetchArcgisFeatures(TURBINES, {
      pageSize: 2000,
      maxFeatures: 6000,
      extra: { orderByFields: 'objectid' },
      fetchUpstream,
      signal,
    });
    return rows
      .map(({ properties: p, geometry }) =>
        marineFeature({
          id: sourceId('us-turbine', p.objectid),
          kind: turbineKind(p.facilitystatus),
          name: [p.sitename, p.facilityname].filter(Boolean).join(' · '),
          lat: geometry?.coordinates?.[1],
          lon: geometry?.coordinates?.[0],
          props: {
            country: 'United States',
            status: text(p.facilitystatus),
            foundation:
              p.facilitytype === 'OSS'
                ? 'Offshore substation'
                : p.facilitytype === 'WTG'
                  ? 'Wind turbine'
                  : text(p.facilitytype),
            turbines: 1,
            source: 'Marine Cadastre',
          },
        }),
      )
      .filter(Boolean);
  },
};

/** A cell of BOEM's lease table, where "<Null>" can be the text of an empty one. */
const leaseText = (value) => {
  const cell = text(value);
  return cell === '<Null>' ? null : cell;
};

export const usWindLeases = {
  id: 'us-wind-leases',
  label: 'BOEM wind leases',
  attribution: 'US BOEM',
  refreshMs: 7 * DAY_MS,
  staleMaxMs: 120 * DAY_MS,
  persist: true,
  async load({ fetchUpstream, signal }) {
    // The outline service draws one boundary per lease, not one per block.
    const rows = await fetchArcgisFeatures(WIND_LEASES, {
      pageSize: 1000,
      maxFeatures: 2000,
      geometryPrecision: 4,
      fetchUpstream,
      signal,
      timeoutMs: 60_000,
    });
    return rows
      .map(({ properties: p, geometry }, index) =>
        marineFeature({
          id: `us-wind-lease:${p.LEASE_NUMBER ?? p.OBJECTID ?? index}:${index}`,
          kind: 'planned',
          // The wind farm, where the lease has come to be one.
          name:
            leaseText(p.PROJECT_NAME_1) ??
            leaseText(p.COMPANY) ??
            leaseText(p.LEASE_NUMBER_COMPANY) ??
            leaseText(p.LEASE_NUMBER),
          geometry,
          geometryOptions: { maxVertices: 160, tolerance: 0.004 },
          props: {
            country: 'United States',
            status:
              leaseText(p.LEASE_TYPE) ?? leaseText(p.INFO) ?? 'Lease area',
            lease: leaseText(p.LEASE_NUMBER),
            operator: leaseText(p.COMPANY),
            state: leaseText(p.STATE),
            since: yearOf(usDay(p.LEASE_DATE)),
            source: 'BOEM',
          },
        }),
      )
      .filter(Boolean);
  },
};

const MODU_STATUS = Object.freeze({
  1: 'Active',
  2: 'Inactive',
  3: 'Active',
});

/**
 * The day in "1/29/2026 0:00:00", as NGA and BOEM write it, as UTC midnight,
 * or null. `Date.parse` would read it as midnight wherever the server happens
 * to be.
 */
function usDay(value) {
  const match = /^\s*(\d{1,2})\/(\d{1,2})\/(\d{4})(?!\d)/.exec(
    String(value ?? ''),
  );
  if (!match) return null;
  const [month, day, year] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day
    ? date.getTime()
    : null;
}

export function moduFeatures(csvText) {
  const features = [];
  for (const row of csvObjects(csvText)) {
    const name = text(row['MODU Name'], 100);
    if (!name) continue;
    const dated = usDay(row['Source Date']);
    features.push(
      marineFeature({
        id: `modu:${String(row.globalid || name).replace(/[{}]/g, '')}`,
        kind: 'mobile',
        name,
        lat: row.Latitude,
        lon: row.Longitude,
        time: dated,
        props: {
          structure: 'Mobile offshore drilling unit',
          status: MODU_STATUS[String(row.status ?? '').trim()] ?? null,
          mmsi: /^\d{9}$/.test(String(row.mmsi || '').trim())
            ? String(row.mmsi).trim()
            : null,
          navarea: text(row['Navigation Area'], 20),
          reported: dated,
          source: 'NGA',
        },
      }),
    );
  }
  return features.filter(Boolean);
}

export const ngaModu = {
  id: 'nga-modu',
  label: 'NGA mobile drilling units',
  attribution: 'NGA Maritime Safety Information',
  refreshMs: DAY_MS,
  staleMaxMs: 60 * DAY_MS,
  persist: true,
  async load({ fetchUpstream, signal }) {
    const archive = await fetchUpstream(MODU_ARCHIVE, {
      bytes: true,
      signal,
      timeoutMs: 60_000,
    });
    const csv = unzipEntry(archive, /MODU\.csv$/i);
    if (!csv) throw new Error('MODU file missing from archive');
    return moduFeatures(csv.toString('utf8'));
  },
};
