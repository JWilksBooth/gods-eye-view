import { coordinates, epoch, finite, LiveSourceError } from './contract.js';

/** A size in metres, or null when the row has none (AIS sends zero for unset). */
function metres(value) {
  const number = finite(value);
  return number != null && number > 0 ? number : null;
}

/** AIS navigational status 0 to 14, or null; 15 is "not defined". */
function navigationalStatus(value) {
  const status = finite(value);
  return Number.isInteger(status) && status >= 0 && status <= 14
    ? status
    : null;
}

/** An arrival time as the server writes it, 'MM-DD HH:MM' UTC, or ''. */
function etaText(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  return /^\d{2}-\d{2} \d{2}:\d{2}$/.test(text) ? text : '';
}

function aisClass(value) {
  const text = String(value || '').toUpperCase();
  return text === 'A' || text === 'B' ? text : '';
}

/**
 * AIS positions are sea-surface observations; heading and course are distinct.
 * The static details (call sign, size, ETA, AIS class) and the navigational
 * status are unknown, '' or null, on rows from a server that does not send them.
 * `feed` names the provider this vessel's row came from when the server runs
 * more than one ('' otherwise).
 */
export function normalizeVesselObservation(row, reference = null) {
  const id = String(row?.mmsi || row?.input_identifier || '').trim();
  const latitude = finite(row?.lat),
    longitude = finite(row?.lon);
  if (!id || !coordinates(latitude, longitude)) return null;
  const speedKts = finite(row.speed);
  return {
    id,
    reference: reference ?? id,
    latitude,
    longitude,
    name: String(row.name || row.input_name || id),
    imo: String(row.imo || ''),
    type: String(row.type_specific || row.type || ''),
    destination: String(row.destination || ''),
    speedMps: speedKts == null ? null : speedKts * 0.514444,
    courseDeg: finite(row.course),
    headingDeg: finite(row.heading),
    observedAtMs:
      epoch(row.last_position_epoch, 1000) ??
      epoch(Date.parse(row.last_position_UTC)),
    altitudeDatum: 'sea-surface',
    callsign: String(row.callsign || ''),
    navStatus: navigationalStatus(row.nav_status),
    lengthM: metres(row.length),
    beamM: metres(row.beam),
    draughtM: metres(row.draught),
    eta: etaText(row.eta),
    aisClass: aisClass(row.ais_class),
    feed: feedName(row.source),
  };
}

/** A provider's name as a server row carries it, bounded for a card line. */
function feedName(value) {
  return typeof value === 'string' ? value.trim().slice(0, 48) : '';
}

export function vesselSnapshot(
  payload,
  {
    source = 'AISStream',
    coverage = 'received AIS positions',
    referenceFor = (row) => String(row.mmsi || row.input_identifier || ''),
  } = {},
) {
  if (!Array.isArray(payload?.rows))
    throw new LiveSourceError('malformed', 'Malformed vessel response');
  const rows = payload.rows;
  const records = [],
    ids = new Set();
  for (const row of rows) {
    const record = normalizeVesselObservation(row);
    if (record) record.reference = referenceFor(row);
    if (record && !ids.has(record.id)) {
      records.push(record);
      ids.add(record.id);
    }
  }
  const observedAtMs =
    epoch(payload?.newestPositionAt) ??
    epoch(Date.parse(payload?.newestPositionAt)) ??
    records.reduce(
      (newest, row) => Math.max(newest || 0, row.observedAtMs || 0) || null,
      null,
    );
  return {
    records,
    source,
    coverage,
    complete: records.length === rows.length && !payload?.refreshing,
    rejectedCount: rows.length - records.length,
    observedAtMs,
    freshness: payload?.refreshing
      ? 'stale'
      : observedAtMs == null
        ? 'unknown'
        : 'current',
    stale: Boolean(payload?.refreshing),
    // Connection state is distinct from receipt of a usable position.
    transportStatus:
      typeof payload?.status === 'string' ? payload.status : null,
    lastMessageAt: payload?.lastMessageAt ?? null,
    nextAttemptAt: finite(payload?.nextAttemptAt),
    // In how long more vessels are due, from a server that knows; else null.
    askAgainMs: finite(payload?.askAgainMs),
    silentForMs: finite(payload?.silentForMs),
    reconnectAttempt: finite(payload?.reconnectAttempt),
    rawRowCount: rows.length,
  };
}

export function normalizeVesselTrack(samples) {
  if (!Array.isArray(samples)) return [];
  return samples.flatMap((sample) => {
    const latitude = finite(sample?.lat),
      longitude = finite(sample?.lon);
    if (!coordinates(latitude, longitude)) return [];
    return [
      {
        latitude,
        longitude,
        observedAtMs: epoch(sample?.t, 1000),
        altitudeDatum: 'sea-surface',
      },
    ];
  });
}
