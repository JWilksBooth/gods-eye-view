import { isRecognizedAisEnvelope } from '../../../src/data/aisStreamAdapter.js';
export const AISSTREAM_CACHE_MAX = 50000;
export const AISSTREAM_STALE_MS = 30 * 60 * 1000;
// Per-MMSI recent-path ring buffers (PRD WS-F F3). Float32 lat/lon (~1m
// precision, fine for 25m thinning) + Uint32 epoch seconds ≈ 12B/sample;
// 64 samples × 50k MMSIs worst case ≈ 38MB. Tracks exist only while the dev
// server runs — this is "recent path", not voyage history.
const AIS_TRACK_SAMPLES = 64;
const AIS_TRACK_MIN_GAP_SEC = 30;
const AIS_TRACK_MIN_MOVE_M = 25;
// Static data outlives the live row (a name is broadcast every six minutes, a
// position every few seconds), but a long-running server must not keep an
// entry for every vessel it ever heard.
const AIS_STATIC_CACHE_MAX = AISSTREAM_CACHE_MAX * 2;
// Reads skip stale rows themselves, so the sweep that frees them walks the
// whole cache at most this often instead of once per report.
const AIS_SWEEP_INTERVAL_MS = 1000;
// A full cache is cut to a little under its limit, so a feed that delivers
// thousands of new vessels in one response sorts it once per batch of them,
// not once per vessel.
const AIS_CACHE_EVICT_TO = Math.floor(AISSTREAM_CACHE_MAX * 0.98);
// ITU-R M.1371 field limits, used to reject values a feed did not decode.
const AIS_MAX_LENGTH_M = 1022;
const AIS_MAX_BEAM_M = 126;
const AIS_MAX_DRAUGHT_M = 25.5;
// The position report a vessel sends names its AIS class; a static report is
// only a hint, since any station may send Class B's name report.
const AIS_POSITION_CLASS = Object.freeze({
  PositionReport: 'A',
  LongRangeAisBroadcastMessage: 'A',
  StandardClassBPositionReport: 'B',
  ExtendedClassBPositionReport: 'B',
});
const AIS_STATIC_CLASS = Object.freeze({
  ShipStaticData: 'A',
  StaticDataReport: 'B',
});
/** @type {Map<string,object>} */
const _aisStreamVessels = new Map();
/** @type {Map<string,object>} */
const _aisStreamStatic = new Map();
/** @type {Map<string,{lats:Float32Array,lons:Float32Array,times:Uint32Array,head:number,len:number}>} mmsi -> track ring buffer */
const _aisStreamTracks = new Map();
/** @type {Map<string,{lat:number,lon:number,epochSec:number}>} mmsi -> first fix awaiting second (lazy buffer allocation) */
const _aisStreamTrackPending = new Map();
let _lastSweepAt = 0;

/**
 * Whether a latitude and longitude place a vessel: both finite, in range, and
 * not exactly 0, 0. AIS says "not available" with latitude 91 and longitude
 * 181, and a transponder or a feed without a fix also sends plain zeros, a
 * spot off West Africa that no vessel reports to the last digit.
 * @param {number|null} lat
 * @param {number|null} lon
 * @returns {boolean}
 */
export function isUsablePosition(lat, lon) {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lon) <= 180 &&
    (lat !== 0 || lon !== 0)
  );
}

/**
 * Where an AISStream envelope places its vessel, or null when it does not: a
 * static message may come without a position, and a report sent without a fix
 * carries one that is no place.
 * @param {Object} envelope
 * @returns {{lat: number, lon: number}|null}
 */
export function aisStreamPosition(envelope) {
  const message = envelope?.Message?.[envelope?.MessageType] || {};
  const metadata = envelope?.MetaData || envelope?.Metadata || {};
  const lat = numberValue(
    metadata.latitude ?? metadata.Latitude ?? message.Latitude,
  );
  const lon = numberValue(
    metadata.longitude ?? metadata.Longitude ?? message.Longitude,
  );
  return isUsablePosition(lat, lon) ? { lat, lon } : null;
}

/**
 * Store one parsed AIS envelope.
 *
 * The return value is the feed's ONLY liveness proof, so it is true strictly
 * when the envelope carried a real AIS record. Malformed frames and error
 * envelopes never reach here — the adapter classifies those — and a JSON
 * object without an MMSI proves nothing about the feed.
 *
 * @param {Object} envelope Parsed, non-error AIS envelope.
 * @returns {boolean} True when an AIS record was recognised.
 */
export function ingestAisStreamEnvelope(envelope) {
  // Single shared recognition rule (also used by the adapter's tests), so the
  // liveness predicate that ships is the one under test. An envelope carrying
  // only an MMSI is not proof the feed works.
  if (!isRecognizedAisEnvelope(envelope)) return false;

  const messageType = envelope?.MessageType;
  const message = envelope?.Message?.[messageType] || {};
  const metadata = envelope?.MetaData || envelope?.Metadata || {};
  const mmsi = stringValue(
    metadata.MMSI ?? message.UserID ?? message.UserId ?? message.Mmsi,
  );
  if (!mmsi) return false;

  const isStatic = Object.hasOwn(AIS_STATIC_CLASS, messageType);
  const staticFields = aisStreamStaticFields(messageType, message);
  if (staticFields) {
    // Static reports may be partial (including Class B's separate A/B parts).
    // Keep known values in the cache as well as in the current live row. The
    // envelope repeats a cached name even on Class B's type-only part, so it
    // is only the last resort: an actual static name report replaces a known
    // live name, the envelope's copy does not.
    rememberAisStatic(mmsi, staticFields, aisText(metadata.ShipName));
    // AISStream repeats the last known position in a static message's
    // MetaData, but the message has no speed, course or heading and is not a
    // new fix. Rebuilding a tracked vessel from it would blank its motion and
    // restamp its position time, so only merge the static fields.
    if (isStatic && _aisStreamVessels.has(mmsi)) return true;
  }

  const position = aisStreamPosition(envelope);
  // A well-formed record that places nothing (static data, or a report sent
  // without a fix) is still the feed delivering AIS traffic, so it counts as
  // liveness.
  if (!position) return true;
  const { lat, lon } = position;

  // Use the AIS message's own report time, not server ingest wall-clock —
  // trail spacing and dead reckoning depend on true fix epochs.
  const reportedAt = normalizeAisTimestamp(
    metadata.time_utc ?? metadata.TimeUtc,
  );
  const reportedMs = Date.parse(reportedAt);
  const now = Date.now();
  // Other feeds write the same rows, so a fix older than the one held is not
  // a new position. It is still AIS traffic, hence still liveness.
  const fixMs = Math.min(reportedMs, now);
  if (isOlderAisFix(mmsi, fixMs)) return true;

  writeAisLiveRow(mmsi, {
    lat,
    lon,
    // A static message's own name is already in the cache; the envelope's
    // copy leads only on position reports, which carry no name themselves.
    name: isStatic ? '' : aisText(metadata.ShipName),
    speed: normalizedSpeedOverGround(message.Sog ?? message.SOG),
    course: normalizedCourseOverGround(message.Cog ?? message.COG),
    heading: normalizedHeading(message.TrueHeading ?? message.Heading),
    navStatus: navigationalStatus(numberValue(message.NavigationalStatus)),
    aisClass: AIS_POSITION_CLASS[messageType] || '',
    source: 'AISStream',
    positionUtc: reportedAt,
    epochSec: Math.floor(reportedMs / 1000),
    updatedAt: now,
    fixMs,
  });

  appendAisTrackSample(mmsi, lat, lon, Math.floor(reportedMs / 1000));

  pruneAisStreamCache();
  return true;
}

/**
 * Store one vessel report from any AIS feed, already decoded.
 *
 * It writes the same live rows, static cache and track buffers as
 * `ingestAisStreamEnvelope`, so `aisStreamRows()` and `readAisTrack()` serve
 * every feed together. Callers pass null (or '' for text) where the feed says
 * "not available"; out-of-range values are dropped the same way.
 *
 * A position is stored when its fix is no older than the one the row holds
 * and no older than `AISSTREAM_STALE_MS`: a row is live by its fix time here,
 * not by when the feed was polled. A fix older than the row's own is ignored
 * but still returns true, since the vessel is tracked. Static fields merge
 * like AISStream's: a partial report never erases a known value.
 *
 * @param {Object} report
 * @param {string|number} report.mmsi Up to nine digits, positive.
 * @param {string} [report.source] Short feed label, kept on the live row.
 * @param {{lat:number, lon:number, speed?:number|null, course?:number|null,
 *   heading?:number|null, navStatus?:number|null, timeMs?:number,
 *   aisClass?:'A'|'B'|''}} [report.position] Speed in knots, angles in degrees,
 *   `timeMs` the fix's epoch milliseconds (default: now).
 * @param {{name?:string, callsign?:string, imo?:string|number,
 *   type?:string|number, destination?:string, length?:number|null,
 *   beam?:number|null, draught?:number|null, eta?:string}} [report.static]
 *   Metres; `type` an AIS code or text; `eta` as 'MM-DD HH:MM' UTC.
 * @returns {boolean} True when something was stored or the vessel already
 *   holds a newer fix; false for a bad MMSI or a report with nothing usable.
 */
export function ingestVesselReport({
  mmsi,
  source,
  position,
  static: staticData,
} = {}) {
  const id = reportMmsi(mmsi);
  if (!id) return false;
  const now = Date.now();
  const fix = reportFix(position, now);
  const staticFields = reportStaticFields(staticData);
  let stored = false;

  // Static first, so the row the position builds already carries it.
  if (staticFields) {
    rememberAisStatic(id, { ...staticFields, aisClass: fix?.aisClass || '' });
    stored = true;
  }
  if (!fix) return stored;
  if (isOlderAisFix(id, fix.fixMs)) return true;
  if (fix.fixMs < now - AISSTREAM_STALE_MS) return stored;

  const epochSec = Math.floor(fix.fixMs / 1000);
  writeAisLiveRow(id, {
    ...fix,
    name: '',
    source: aisText(source),
    positionUtc: new Date(fix.fixMs).toISOString(),
    epochSec,
    updatedAt: fix.fixMs,
  });
  appendAisTrackSample(id, fix.lat, fix.lon, epochSec);
  pruneAisStreamCache();
  return true;
}

/** Whether the live row already holds a fix newer than `fixMs`. */
function isOlderAisFix(mmsi, fixMs) {
  const existing = _aisStreamVessels.get(mmsi);
  return Boolean(existing) && fixMs < existing._fixMs;
}

/**
 * Replace a vessel's live row with a new fix. Static fields come from what is
 * already known (the row it replaces, then the static cache); `fix.name`
 * leads the name when the report's envelope carried one.
 */
function writeAisLiveRow(mmsi, fix) {
  const known = knownAisStatic(mmsi);
  _aisStreamVessels.set(mmsi, {
    lat: fix.lat,
    lon: fix.lon,
    name: fix.name || known.name || `MMSI ${mmsi}`,
    mmsi,
    imo: known.imo,
    type: known.type,
    destination: known.destination,
    speed: fix.speed,
    course: fix.course,
    heading: fix.heading,
    last_position_UTC: fix.positionUtc,
    last_position_epoch: fix.epochSec,
    callsign: known.callsign,
    nav_status: fix.navStatus,
    length: known.length,
    beam: known.beam,
    draught: known.draught,
    eta: known.eta,
    ais_class: fix.aisClass || known.aisClass,
    source: fix.source,
    _updatedAt: fix.updatedAt,
    _fixMs: fix.fixMs,
  });
}

/** A decoded report's position, or null when it has no usable fix. */
function reportFix(position, now) {
  if (!position || typeof position !== 'object') return null;
  const lat = reportNumber(position.lat);
  const lon = reportNumber(position.lon);
  if (!isUsablePosition(lat, lon)) return null;
  const speed = reportNumber(position.speed);
  const course = reportNumber(position.course);
  const heading = reportNumber(position.heading);
  const timeMs = reportNumber(position.timeMs);
  return {
    lat,
    lon,
    speed: speed !== null && speed >= 0 && speed <= 102.2 ? speed : null,
    course: course !== null && course >= 0 && course < 360 ? course : null,
    heading: heading !== null && heading >= 0 && heading < 360 ? heading : null,
    navStatus: navigationalStatus(reportNumber(position.navStatus)),
    aisClass: aisClassValue(position.aisClass),
    // A clock running ahead must not hold later, correctly timed fixes off.
    fixMs: timeMs !== null && timeMs > 0 ? Math.min(timeMs, now) : now,
  };
}

/** A decoded report's static fields, or null when none of them is known. */
function reportStaticFields(staticData) {
  if (!staticData || typeof staticData !== 'object') return null;
  const fields = {
    name: aisText(staticData.name),
    type: vesselTypeValue(staticData.type),
    destination: aisText(staticData.destination),
    imo: staticCode(aisText(staticData.imo).replace(/^IMO\s*/i, '')),
    callsign: aisText(staticData.callsign),
    length: metres(reportNumber(staticData.length), AIS_MAX_LENGTH_M),
    beam: metres(reportNumber(staticData.beam), AIS_MAX_BEAM_M),
    draught: metres(reportNumber(staticData.draught), AIS_MAX_DRAUGHT_M),
    eta: etaFromText(staticData.eta),
  };
  return Object.values(fields).some((value) => value !== '' && value !== null)
    ? fields
    : null;
}

/** The static fields an AISStream message carries, or null when it has none. */
function aisStreamStaticFields(messageType, message) {
  if (messageType === 'ShipStaticData') {
    return {
      name: aisText(message.Name ?? message.ShipName),
      type: vesselTypeValue(message.Type ?? message.ShipType),
      destination: aisText(message.Destination),
      imo: staticCode(message.ImoNumber ?? message.IMO),
      callsign: aisText(message.CallSign),
      ...aisDimensions(message.Dimension),
      draught: metres(
        numberValue(message.MaximumStaticDraught),
        AIS_MAX_DRAUGHT_M,
      ),
      eta: etaFromAis(message.Eta),
      aisClass: AIS_STATIC_CLASS[messageType],
    };
  }
  if (messageType === 'StaticDataReport') {
    // AISStream carries both Class B parts; the unused one has Valid: false.
    const partA = message.ReportA?.Valid === false ? null : message.ReportA;
    const partB = message.ReportB?.Valid === false ? null : message.ReportB;
    return {
      name: aisText(partA?.Name),
      type: vesselTypeValue(partB?.ShipType),
      callsign: aisText(partB?.CallSign),
      ...aisDimensions(partB?.Dimension),
      aisClass: AIS_STATIC_CLASS[messageType],
    };
  }
  if (messageType === 'ExtendedClassBPositionReport') {
    // Class B's extended position report repeats the vessel's name, type and
    // size; later standard reports carry none of them.
    return {
      name: aisText(message.Name),
      type: vesselTypeValue(message.Type),
      ...aisDimensions(message.Dimension),
    };
  }
  return null;
}

/**
 * Everything known about a vessel that a position report does not carry: the
 * live row first (it may hold newer values than the cache), then the cache.
 */
function knownAisStatic(mmsi) {
  const cached = _aisStreamStatic.get(mmsi) || {};
  const live = _aisStreamVessels.get(mmsi);
  const liveName = live?.name === `MMSI ${mmsi}` ? '' : live?.name;
  return {
    name: liveName || cached.name || '',
    type: vesselTypeValue(live?.type) || vesselTypeValue(cached.type),
    destination: live?.destination || cached.destination || '',
    imo: staticCode(live?.imo) || staticCode(cached.imo),
    callsign: live?.callsign || cached.callsign || '',
    length: live?.length ?? cached.length ?? null,
    beam: live?.beam ?? cached.beam ?? null,
    draught: live?.draught ?? cached.draught ?? null,
    eta: live?.eta || cached.eta || '',
    aisClass: live?.ais_class || cached.aisClass || '',
  };
}

/**
 * Merge static fields into the cache and the live row. Each field keeps its
 * known value when the report leaves it out or sends "not available".
 * @param {string} mmsi
 * @param {Object} fields Cleaned fields; '' and null mean unknown.
 * @param {string} [fallbackName] Used only when no name is known at all.
 */
function rememberAisStatic(mmsi, fields, fallbackName = '') {
  const known = knownAisStatic(mmsi);
  const staticData = {
    name: fields.name || known.name || fallbackName,
    type: fields.type || known.type,
    destination: fields.destination || known.destination,
    imo: fields.imo || known.imo,
    callsign: fields.callsign || known.callsign,
    length: fields.length ?? known.length,
    beam: fields.beam ?? known.beam,
    draught: fields.draught ?? known.draught,
    eta: fields.eta || known.eta,
    // A class learned from a position report outranks a static report's hint.
    aisClass: known.aisClass || fields.aisClass || '',
  };
  // Re-inserting keeps the cache ordered oldest first for trimAisStaticCache.
  _aisStreamStatic.delete(mmsi);
  _aisStreamStatic.set(mmsi, staticData);
  mergeAisStaticIntoLiveVessel(mmsi, staticData);
  if (_aisStreamStatic.size > AIS_STATIC_CACHE_MAX) trimAisStaticCache();
}

/**
 * Appends a thinned position sample to a vessel's track ring buffer.
 * Buffers allocate lazily on the second fix (most MMSIs are seen once);
 * samples are kept only when >=AIS_TRACK_MIN_GAP_SEC and
 * >=AIS_TRACK_MIN_MOVE_M from the previous stored sample, so anchored
 * vessels collapse to a single point.
 */
function appendAisTrackSample(mmsi, lat, lon, epochSec) {
  let track = _aisStreamTracks.get(mmsi);
  if (!track) {
    const pending = _aisStreamTrackPending.get(mmsi);
    if (!pending) {
      _aisStreamTrackPending.set(mmsi, { lat, lon, epochSec });
      return;
    }
    if (epochSec - pending.epochSec < AIS_TRACK_MIN_GAP_SEC) return;
    if (
      approxMetersBetween(pending.lat, pending.lon, lat, lon) <
      AIS_TRACK_MIN_MOVE_M
    )
      return;
    track = {
      lats: new Float32Array(AIS_TRACK_SAMPLES),
      lons: new Float32Array(AIS_TRACK_SAMPLES),
      times: new Uint32Array(AIS_TRACK_SAMPLES),
      head: 0,
      len: 0,
    };
    _aisStreamTracks.set(mmsi, track);
    _aisStreamTrackPending.delete(mmsi);
    writeAisTrackSample(track, pending.lat, pending.lon, pending.epochSec);
    writeAisTrackSample(track, lat, lon, epochSec);
    return;
  }

  const lastIdx = (track.head - 1 + AIS_TRACK_SAMPLES) % AIS_TRACK_SAMPLES;
  const lastEpoch = track.times[lastIdx];
  if (epochSec - lastEpoch < AIS_TRACK_MIN_GAP_SEC) return;
  if (
    approxMetersBetween(track.lats[lastIdx], track.lons[lastIdx], lat, lon) <
    AIS_TRACK_MIN_MOVE_M
  )
    return;
  writeAisTrackSample(track, lat, lon, epochSec);
}

function writeAisTrackSample(track, lat, lon, epochSec) {
  track.lats[track.head] = lat;
  track.lons[track.head] = lon;
  track.times[track.head] = epochSec;
  track.head = (track.head + 1) % AIS_TRACK_SAMPLES;
  track.len = Math.min(track.len + 1, AIS_TRACK_SAMPLES);
}

/**
 * Reads a vessel's accumulated track in chronological order.
 * @returns {Array<{lat:number,lon:number,t:number}>}
 */
export function readAisTrack(mmsi) {
  const track = _aisStreamTracks.get(mmsi);
  if (!track || !track.len) return [];
  const samples = [];
  const start =
    (track.head - track.len + AIS_TRACK_SAMPLES) % AIS_TRACK_SAMPLES;
  for (let i = 0; i < track.len; i++) {
    const idx = (start + i) % AIS_TRACK_SAMPLES;
    samples.push({
      lat: track.lats[idx],
      lon: track.lons[idx],
      t: track.times[idx],
    });
  }
  return samples;
}

/** Equirectangular distance approximation — plenty for 25m thinning. */
function approxMetersBetween(lat1, lon1, lat2, lon2) {
  const dLat = (lat2 - lat1) * 111320;
  const dLon =
    (lon2 - lon1) * 111320 * Math.cos(((lat1 + lat2) / 2) * (Math.PI / 180));
  return Math.hypot(dLat, dLon);
}

function mergeAisStaticIntoLiveVessel(mmsi, staticData) {
  const existing = _aisStreamVessels.get(mmsi);
  if (!existing) return;
  if (staticData.name) existing.name = staticData.name;
  if (staticData.type) existing.type = staticData.type;
  if (staticData.destination) existing.destination = staticData.destination;
  if (staticData.imo) existing.imo = staticData.imo;
  if (staticData.callsign) existing.callsign = staticData.callsign;
  if (staticData.length !== null) existing.length = staticData.length;
  if (staticData.beam !== null) existing.beam = staticData.beam;
  if (staticData.draught !== null) existing.draught = staticData.draught;
  if (staticData.eta) existing.eta = staticData.eta;
  if (!existing.ais_class && staticData.aisClass)
    existing.ais_class = staticData.aisClass;
}

/**
 * The vessels heard recently, newest first, at most `maxRows` of them.
 *
 * When there are more than that, the ones inside `area` are kept before any
 * others: a page looking at one strait must not lose ships there to newer
 * reports from the other side of the world.
 * @param {number} maxRows
 * @param {{west: number, south: number, east: number, north: number}|null} [area]
 */
export function aisStreamRows(maxRows, area = null) {
  const cutoff = Date.now() - AISSTREAM_STALE_MS;
  const rows = [];
  for (const row of _aisStreamVessels.values()) {
    if (row._updatedAt >= cutoff) rows.push(row);
  }
  rows.sort((a, b) => b._updatedAt - a._updatedAt);
  const kept =
    area && rows.length > maxRows
      ? withoutCrowdingOut(rows, maxRows, area)
      : rows;
  return kept.slice(0, maxRows).map(({ _updatedAt, _fixMs, ...row }) => row);
}

/** `rows` in their order, less the surplus from outside `area`. */
function withoutCrowdingOut(rows, maxRows, area) {
  const inside = new Set(
    rows.filter(
      (row) =>
        row.lat >= area.south &&
        row.lat <= area.north &&
        row.lon >= area.west &&
        row.lon <= area.east,
    ),
  );
  let roomElsewhere = maxRows - inside.size;
  return rows.filter((row) => inside.has(row) || roomElsewhere-- > 0);
}

function pruneAisStreamCache() {
  const now = Date.now();
  // A clock that stepped backwards must not postpone the sweep.
  if (now < _lastSweepAt || now - _lastSweepAt >= AIS_SWEEP_INTERVAL_MS) {
    _lastSweepAt = now;
    sweepStaleAisRows(now - AISSTREAM_STALE_MS);
  }
  if (_aisStreamVessels.size <= AISSTREAM_CACHE_MAX) return;
  const ordered = [..._aisStreamVessels.entries()].sort(
    (a, b) => a[1]._updatedAt - b[1]._updatedAt,
  );
  for (const [mmsi] of ordered.slice(
    0,
    _aisStreamVessels.size - AIS_CACHE_EVICT_TO,
  )) {
    _aisStreamVessels.delete(mmsi);
    _aisStreamTracks.delete(mmsi);
    _aisStreamTrackPending.delete(mmsi);
  }
}

function sweepStaleAisRows(cutoff) {
  for (const [mmsi, row] of _aisStreamVessels) {
    if (row._updatedAt < cutoff) {
      _aisStreamVessels.delete(mmsi);
      _aisStreamTracks.delete(mmsi);
      _aisStreamTrackPending.delete(mmsi);
    }
  }
  // Pending single-fix entries for vessels never seen again must not leak
  const pendingCutoffSec = Math.floor(cutoff / 1000);
  for (const [mmsi, pending] of _aisStreamTrackPending) {
    if (pending.epochSec < pendingCutoffSec)
      _aisStreamTrackPending.delete(mmsi);
  }
}

/**
 * Drop the longest-unreported static entries of vessels that have no live
 * row. It trims a tenth below the limit so the walk is not repeated for
 * every new vessel.
 */
function trimAisStaticCache() {
  const target = Math.floor(AIS_STATIC_CACHE_MAX * 0.9);
  for (const mmsi of _aisStreamStatic.keys()) {
    if (_aisStreamStatic.size <= target) break;
    if (!_aisStreamVessels.has(mmsi)) _aisStreamStatic.delete(mmsi);
  }
}

export function newestAisPositionAt(rows) {
  return rows[0]?.last_position_UTC || null;
}

function stringValue(value) {
  if (value === undefined || value === null) return '';
  return String(value).trim();
}

/**
 * An AIS text field as written. Names, call signs and destinations are fixed
 * width, padded with spaces or '@' (the six-bit zero), and a field that is all
 * padding means "not available".
 */
function aisText(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  return String(value).replace(/^[@\s]+|[@\s]+$/g, '');
}

// AIS uses zero for unavailable ship type and IMO, not as a replacement value.
function staticCode(value) {
  const number = numberValue(value);
  return Number.isInteger(number) && number > 0 ? String(number) : '';
}

/**
 * A ship type: an ITU-R M.1371 code as a string (zero is "not available"), or
 * the text of a feed that sends the type already named.
 */
function vesselTypeValue(value) {
  const text = aisText(value);
  if (!text) return '';
  return Number.isFinite(Number(text)) ? staticCode(text) : text;
}

function numberValue(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/** A number from a decoded report: a finite number or numeric text, else null. */
function reportNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string' || !value.trim()) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/** An MMSI as the store keys it (digits, no leading zeros), or '' when bad. */
function reportMmsi(value) {
  const text =
    typeof value === 'number' && Number.isInteger(value)
      ? String(value)
      : typeof value === 'string'
        ? value.trim()
        : '';
  if (!/^\d{1,9}$/.test(text)) return '';
  const number = Number(text);
  return number > 0 ? String(number) : '';
}

function aisClassValue(value) {
  const text = aisText(value).toUpperCase();
  return text === 'A' || text === 'B' ? text : '';
}

/** Navigational status 0 to 14, or null: 15 is AIS's "not defined". */
function navigationalStatus(status) {
  return Number.isInteger(status) && status >= 0 && status <= 14
    ? status
    : null;
}

/** A size in metres to AIS's 0.1 m, or null when zero, negative or too big. */
function metres(value, max) {
  if (value === null || !(value > 0) || value > max) return null;
  return Math.round(value * 10) / 10;
}

/**
 * Length and beam from AIS's distances to bow, stern, port and starboard.
 * A zero sum means the size was not entered.
 */
function aisDimensions(dimension) {
  const side = (value) => Math.max(0, numberValue(value) ?? 0);
  return {
    length: metres(side(dimension?.A) + side(dimension?.B), AIS_MAX_LENGTH_M),
    beam: metres(side(dimension?.C) + side(dimension?.D), AIS_MAX_BEAM_M),
  };
}

/**
 * An arrival time as 'MM-DD HH:MM' (UTC, no year: AIS does not send one), or
 * '' when any part is out of range. AIS marks an unset part with month 0,
 * day 0, hour 24 or minute 60.
 */
function etaText(month, day, hour, minute) {
  const within = (value, min, max) =>
    Number.isInteger(value) && value >= min && value <= max;
  if (
    !within(month, 1, 12) ||
    !within(day, 1, 31) ||
    !within(hour, 0, 23) ||
    !within(minute, 0, 59)
  )
    return '';
  const two = (value) => String(value).padStart(2, '0');
  return `${two(month)}-${two(day)} ${two(hour)}:${two(minute)}`;
}

function etaFromAis(eta) {
  if (!eta || typeof eta !== 'object') return '';
  return etaText(
    numberValue(eta.Month),
    numberValue(eta.Day),
    numberValue(eta.Hour),
    numberValue(eta.Minute),
  );
}

function etaFromText(value) {
  const match = /^(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(aisText(value));
  if (!match) return '';
  return etaText(
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
    Number(match[4]),
  );
}

function normalizedHeading(value) {
  const heading = numberValue(value);
  return heading !== null && heading >= 0 && heading <= 360 ? heading : null;
}

/**
 * Speed over ground in knots, or null when the report carries AIS's "not
 * available" code. ITU-R M.1371 encodes SOG in 0.1-knot units where 1022 means
 * "102.2 knots or higher" and 1023 means unavailable, so 102.3 is a sentinel
 * and not a reading. It is finite, so every consumer would otherwise treat it
 * as a genuine speed.
 */
function normalizedSpeedOverGround(value) {
  const speed = numberValue(value);
  return speed !== null && speed >= 0 && speed < 102.3 ? speed : null;
}

/**
 * Course over ground in degrees, or null when the report carries AIS's "not
 * available" code (3600 in 0.1-degree units, i.e. 360). Valid courses stop at
 * 359.9; heading keeps its own separate sentinel of 511.
 */
function normalizedCourseOverGround(value) {
  const course = numberValue(value);
  return course !== null && course >= 0 && course < 360 ? course : null;
}

function normalizeAisTimestamp(value) {
  const text = stringValue(value);
  if (!text) return new Date().toISOString();
  const normalized = text.replace(' +0000 UTC', 'Z').replace(' UTC', 'Z');
  const date = new Date(normalized);
  return Number.isNaN(date.getTime())
    ? new Date().toISOString()
    : date.toISOString();
}
