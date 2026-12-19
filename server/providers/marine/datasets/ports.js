/**
 * Ports and trade: the NGA World Port Index (every port's size, depths and
 * facilities) and IMF PortWatch (which ports and chokepoints ships actually
 * used, day by day, from AIS).
 */
import {
  cleanText,
  csvObjects,
  distinctFeatures,
  fetchArcgisFeatures,
  finite,
  marineFeature,
  parseTime,
  sourceId,
  unzipEntry,
} from '../common.js';

// NGA publishes these files beside its maintenance notice, so they answer
// even while the Maritime Safety Information API does not.
const WPI_ARCHIVE = 'https://msi.nga.mil/apology_objects/WPI.zip';
const PORTWATCH =
  'https://services9.arcgis.com/weJ1QsnbMYJlCHdG/arcgis/rest/services';

const HARBOR_SIZE_KIND = Object.freeze({
  large: 'large',
  medium: 'medium',
  small: 'small',
  'very small': 'verysmall',
});

/** A Pub 150 number: blank and zero both mean "not reported". */
const reported = (value) => {
  const number = finite(String(value ?? '').trim());
  return number !== null && number > 0 ? number : null;
};
const word = (value) => {
  const text = cleanText(value, 80);
  return text && !/^unknown$/i.test(text) ? text : null;
};

/** Facilities a port reports as present, as one short line. */
function facilities(row) {
  const present = [];
  for (const [column, label] of [
    ['Facilities - Container', 'container'],
    ['Facilities - Ro-Ro', 'ro-ro'],
    ['Facilities - Solid Bulk', 'solid bulk'],
    ['Facilities - Liquid Bulk', 'liquid bulk'],
    ['Facilities - Oil Terminal', 'oil terminal'],
    ['Facilities - LNG Terminal', 'LNG terminal'],
    ['Dry Dock', 'dry dock'],
    ['Railway', 'rail'],
  ]) {
    const value = String(row[column] ?? '').trim();
    if (value && !/^(no|none|unknown)$/i.test(value)) present.push(label);
  }
  return present.join(', ') || null;
}

export function worldPortIndexFeatures(csvText) {
  const features = [];
  for (const row of csvObjects(csvText)) {
    const number = String(row['World Port Index Number'] ?? '')
      .trim()
      .replace(/\.0$/, '');
    const name = cleanText(row['Main Port Name'], 120);
    if (!number || !name) continue;
    const size = String(row['Harbor Size'] ?? '')
      .trim()
      .toLowerCase();
    const link = String(row['Publication Link'] ?? '').trim();
    features.push(
      marineFeature({
        id: sourceId('wpi', number),
        kind: HARBOR_SIZE_KIND[size] || 'other',
        name,
        lat: row.Latitude,
        lon: row.Longitude,
        url: /^https:\/\//i.test(link) ? link : null,
        props: {
          country: word(row['Country Code']),
          locode: word(row['UN/LOCODE']),
          waterBody: word(row['World Water Body']),
          harborSize: word(row['Harbor Size']),
          harborType: word(row['Harbor Type']),
          harborUse: word(row['Harbor Use']),
          shelter: word(row['Shelter Afforded']),
          channelDepth: reported(row['Channel Depth (m)']),
          anchorageDepth: reported(row['Anchorage Depth (m)']),
          cargoPierDepth: reported(row['Cargo Pier Depth (m)']),
          oilTerminalDepth: reported(row['Oil Terminal Depth (m)']),
          tidalRange: reported(row['Tidal Range (m)']),
          maxVesselLength: reported(row['Maximum Vessel Length (m)']),
          maxVesselDraft: reported(row['Maximum Vessel Draft (m)']),
          facilities: facilities(row),
          pilotage: word(row['Pilotage - Compulsory']),
          tugs: word(row['Tugs - Assistance']),
          repairs: word(row.Repairs),
          fuel: word(row['Supplies - Fuel Oil']),
          navarea: word(row.NAVAREA),
          wpiNumber: number,
        },
      }),
    );
  }
  // The index gives a few numbers to two ports: 46135 is Escravos and Lekki.
  return distinctFeatures(features);
}

export const worldPortIndex = {
  id: 'nga-wpi',
  label: 'NGA World Port Index',
  attribution: 'NGA World Port Index (Pub 150)',
  refreshMs: 7 * 24 * 60 * 60_000,
  staleMaxMs: 365 * 24 * 60 * 60_000,
  persist: true,
  async load({ fetchUpstream, signal }) {
    const archive = await fetchUpstream(WPI_ARCHIVE, {
      bytes: true,
      signal,
      timeoutMs: 60_000,
    });
    const csv = unzipEntry(archive, /UpdatedPub150\.csv$/i);
    if (!csv) throw new Error('World Port Index file missing from archive');
    const features = worldPortIndexFeatures(csv.toString('utf8'));
    if (features.length < 500)
      throw new Error('World Port Index answer too small');
    return features;
  },
};

function portActivityKind(total) {
  if (!Number.isFinite(total)) return 'other';
  if (total >= 10_000) return 'major';
  if (total >= 2_500) return 'busy';
  if (total >= 500) return 'regular';
  return 'minor';
}

export const portwatchPorts = {
  id: 'portwatch-ports',
  label: 'IMF PortWatch ports',
  attribution: 'IMF PortWatch (UN Global Platform; AIS-derived)',
  refreshMs: 24 * 60 * 60_000,
  staleMaxMs: 60 * 24 * 60 * 60_000,
  persist: true,
  async load({ fetchUpstream, signal }) {
    const rows = await fetchArcgisFeatures(
      `${PORTWATCH}/PortWatch_ports_database/FeatureServer/0`,
      {
        pageSize: 1000,
        maxFeatures: 5000,
        extra: { orderByFields: 'ObjectId' },
        fetchUpstream,
        signal,
      },
    );
    return rows
      .map(({ properties: p, geometry }) =>
        marineFeature({
          id: sourceId('portwatch', p.portid),
          kind: portActivityKind(finite(p.vessel_count_total)),
          name: p.portname,
          lat: p.lat ?? geometry?.coordinates?.[1],
          lon: p.lon ?? geometry?.coordinates?.[0],
          url: p.pageid
            ? `https://portwatch.imf.org/pages/${encodeURIComponent(p.pageid)}`
            : null,
          props: {
            country: p.country,
            locode: p.LOCODE,
            vessels: finite(p.vessel_count_total),
            container: finite(p.vessel_count_container),
            dryBulk: finite(p.vessel_count_dry_bulk),
            generalCargo: finite(p.vessel_count_general_cargo),
            roro: finite(p.vessel_count_RoRo),
            tanker: finite(p.vessel_count_tanker),
            topIndustry: p.industry_top1,
            secondIndustry: p.industry_top2,
            importShare: finite(p.share_country_maritime_import),
            exportShare: finite(p.share_country_maritime_export),
            portId: p.portid,
          },
        }),
      )
      .filter(Boolean);
  },
};

const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

/**
 * Each chokepoint's latest day of transits and its average over the days
 * before it, from PortWatch's daily table.
 * @param {object[]} rows Daily rows, newest first.
 */
export function chokepointTransits(rows) {
  const byPort = new Map();
  for (const row of rows) {
    const list = byPort.get(row.portid) || [];
    list.push(row);
    byPort.set(row.portid, list);
  }
  const summary = new Map();
  for (const [portid, list] of byPort) {
    list.sort((a, b) => String(b.date).localeCompare(String(a.date)));
    const [latest, ...earlier] = list;
    const week = earlier.slice(0, 7);
    const average = week.length
      ? week.reduce((sum, row) => sum + (finite(row.n_total) ?? 0), 0) /
        week.length
      : null;
    summary.set(portid, {
      date: latest.date,
      total: finite(latest.n_total),
      tanker: finite(latest.n_tanker),
      container: finite(latest.n_container),
      dryBulk: finite(latest.n_dry_bulk),
      cargo: finite(latest.n_cargo),
      capacity: finite(latest.capacity),
      average,
    });
  }
  return summary;
}

export const portwatchChokepoints = {
  id: 'portwatch-chokepoints',
  label: 'IMF PortWatch chokepoints',
  attribution: 'IMF PortWatch (UN Global Platform; AIS-derived)',
  refreshMs: 6 * 60 * 60_000,
  staleMaxMs: 30 * 24 * 60 * 60_000,
  persist: true,
  async load({ fetchUpstream, now, signal }) {
    const since = isoDay(now() - 21 * 24 * 60 * 60_000);
    const dailyParams = new URLSearchParams({
      where: `date >= DATE '${since}'`,
      outFields:
        'date,portid,n_total,n_tanker,n_container,n_dry_bulk,n_cargo,capacity',
      orderByFields: 'date DESC',
      resultRecordCount: '1000',
      f: 'json',
    });
    const [points, daily] = await Promise.all([
      fetchArcgisFeatures(
        `${PORTWATCH}/PortWatch_chokepoints_database/FeatureServer/0`,
        {
          maxFeatures: 200,
          pageSize: 200,
          fetchUpstream,
          signal,
        },
      ),
      // The transit table only adds today's counts: a miss costs those lines.
      fetchUpstream(
        `${PORTWATCH}/Daily_Chokepoints_Data/FeatureServer/0/query?${dailyParams}`,
        { signal },
      ).catch(() => null),
    ]);
    const days = Array.isArray(daily?.features) ? daily.features : null;
    const transits = chokepointTransits(
      (days ?? []).map((feature) => feature.attributes || {}),
    );
    const features = points
      .map(({ properties: p, geometry }) => {
        const day = transits.get(p.portid);
        const change =
          day && Number.isFinite(day.average) && day.average > 0
            ? ((day.total - day.average) / day.average) * 100
            : null;
        return marineFeature({
          id: sourceId('chokepoint', p.portid),
          kind: 'chokepoint',
          name: p.portname,
          lat: p.lat ?? geometry?.coordinates?.[1],
          lon: p.lon ?? geometry?.coordinates?.[0],
          time: day?.date ? Date.parse(`${day.date}T00:00:00Z`) : null,
          url: p.pageid
            ? `https://portwatch.imf.org/pages/${encodeURIComponent(p.pageid)}`
            : null,
          props: {
            transits: day?.total,
            weekAverage: Number.isFinite(day?.average)
              ? Math.round(day.average * 10) / 10
              : null,
            change: Number.isFinite(change) ? Math.round(change) : null,
            tanker: day?.tanker,
            container: day?.container,
            dryBulk: day?.dryBulk,
            capacity: day?.capacity,
            day: day?.date,
            yearVessels: finite(p.vessel_count_total),
            topIndustry: p.industry_top1,
          },
        });
      })
      .filter(Boolean);
    return { features, partial: days === null };
  },
};

const ALERT_KIND = Object.freeze({
  red: 'red',
  orange: 'orange',
  green: 'green',
});
const EVENT_TYPE = Object.freeze({
  EQ: 'Earthquake',
  TC: 'Tropical cyclone',
  FL: 'Flood',
  VO: 'Volcano',
  DR: 'Drought',
  WF: 'Wildfire',
  TS: 'Tsunami',
});

export const portwatchDisruptions = {
  id: 'portwatch-disruptions',
  label: 'IMF PortWatch disruptions',
  attribution: 'IMF PortWatch · GDACS',
  refreshMs: 3 * 60 * 60_000,
  staleMaxMs: 14 * 24 * 60 * 60_000,
  async load({ fetchUpstream, now, signal }) {
    // Port-affecting events are rare: a year of them is still a short list.
    const since = isoDay(now() - 365 * 24 * 60 * 60_000);
    const rows = await fetchArcgisFeatures(
      `${PORTWATCH}/portwatch_disruptions_database/FeatureServer/0`,
      {
        where: `todate >= DATE '${since}'`,
        pageSize: 80,
        maxFeatures: 80,
        geometryPrecision: 3,
        extra: { orderByFields: 'fromdate DESC' },
        fetchUpstream,
        signal,
      },
    );
    return rows
      .map(({ properties: p, geometry }) =>
        marineFeature({
          id: sourceId('disruption', p.eventid),
          kind: ALERT_KIND[String(p.alertlevel || '').toLowerCase()] || 'other',
          name: p.eventname,
          lat: p.lat,
          lon: p.long,
          geometry,
          geometryOptions: { maxVertices: 400, tolerance: 0.02 },
          time: parseTime(p.fromdate),
          props: {
            type: EVENT_TYPE[p.eventtype] || p.eventtype,
            alert: p.alertlevel,
            severity: p.severitytext,
            country: p.country,
            portsAffected: finite(p.n_affectedports),
            from: parseTime(p.fromdate),
            to: parseTime(p.todate),
          },
        }),
      )
      .filter(Boolean);
  },
};
