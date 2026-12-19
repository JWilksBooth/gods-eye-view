import {
  PARTIAL_RETENTION_MS,
  SELECTED_PIN_REFRESHES,
} from './recordPolicy.js';

/** Normalize AIS display fields without allocating scene resources. */
export function normalizeVessel(row) {
  const lat = Number(row.lat);
  const lon = Number(row.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return {
    lat,
    lon,
    name: String(row.name || row.mmsi || 'VESSEL'),
    mmsi: String(row.mmsi || '').trim(),
    reference: row.reference ?? String(row.mmsi || '').trim(),
    imo: String(row.imo || ''),
    type: String(row.type || ''),
    destination: String(row.destination || ''),
    speed: finiteNumber(row.speed),
    course: finiteNumber(row.course),
    heading: finiteNumber(row.heading),
    lastPositionUtc: String(row.last_position_UTC || ''),
    lastPositionEpoch: finiteNumber(row.last_position_epoch),
    // AIS detail a row may lack: '' or null then, never undefined.
    callsign: String(row.callsign || ''),
    navStatus: navigationalStatus(row.nav_status),
    lengthM: positiveNumber(row.length),
    beamM: positiveNumber(row.beam),
    draughtM: positiveNumber(row.draught),
    eta: String(row.eta || ''),
    aisClass: aisClass(row.ais_class),
    // The provider this row came from, when the server names one per vessel.
    feed: String(row.source || ''),
    missedRefreshes: 0,
  };
}

function finiteNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function positiveNumber(value) {
  const number = finiteNumber(value);
  return number !== null && number > 0 ? number : null;
}

/** AIS navigational status 0 to 14; 15 ("not defined") and anything else is null. */
function navigationalStatus(value) {
  const status = finiteNumber(value);
  return Number.isInteger(status) && status >= 0 && status <= 14
    ? status
    : null;
}

function aisClass(value) {
  const text = String(value || '').toUpperCase();
  return text === 'A' || text === 'B' ? text : '';
}

/** Own stable vessel records and bounded incomplete/selected retention. */
export class VesselRecords {
  constructor({ now = () => Date.now() } = {}) {
    this.now = now;
    this.byMmsi = new Map();
    this.unkeyed = [];
    this.all = [];
  }
  /**
   * Bring the store in line with one snapshot's rows.
   *
   * `admit(record)` is the display filter: a row it turns down is not stored
   * (`effects.rejected` hears of it), and a held vessel it turns down leaves at
   * once, selected or not, since the retention below is for vessels a snapshot
   * missed, not for ones switched off. `replay` re-applies rows the store has
   * already seen (the filter changed, the feed did not): nothing ages, so a
   * vessel absent from them is neither a miss nor closer to removal.
   */
  reconcile(
    rows,
    {
      complete = true,
      selectedRecord = null,
      cap = Infinity,
      admit = null,
      replay = false,
    },
    effects,
  ) {
    const receivedAtMs = this.now();
    for (const record of this.unkeyed) effects.remove(record, false);
    this.unkeyed = [];
    const seen = new Set();
    const rejected = new Set();
    for (const row of rows) {
      const next = normalizeVessel(row);
      if (!next) continue;
      if (next.mmsi && (seen.has(next.mmsi) || rejected.has(next.mmsi)))
        continue;
      if (admit && !admit(next)) {
        if (next.mmsi) rejected.add(next.mmsi);
        effects.rejected?.(next);
        continue;
      }
      next.receivedAtMs = receivedAtMs;
      if (!next.mmsi) {
        effects.add(next);
        this.unkeyed.push(next);
        continue;
      }
      seen.add(next.mmsi);
      const record = this.byMmsi.get(next.mmsi);
      if (record) {
        const before = effects.beforeUpdate(record);
        record.reference = next.reference;
        if (!replay) record.receivedAtMs = next.receivedAtMs;
        record.lat = next.lat;
        record.lon = next.lon;
        record.name = next.name;
        record.imo = next.imo;
        record.type = next.type;
        record.destination = next.destination;
        record.speed = next.speed;
        record.course = next.course;
        record.heading = next.heading;
        record.lastPositionUtc = next.lastPositionUtc;
        record.lastPositionEpoch = next.lastPositionEpoch;
        record.callsign = next.callsign;
        record.navStatus = next.navStatus;
        record.lengthM = next.lengthM;
        record.beamM = next.beamM;
        record.draughtM = next.draughtM;
        record.eta = next.eta;
        record.aisClass = next.aisClass;
        record.feed = next.feed;
        record.missedRefreshes = 0;

        effects.updated(record, before);
      } else {
        effects.add(next);
        this.byMmsi.set(next.mmsi, next);
      }
    }
    for (const [mmsi, record] of this.byMmsi) {
      if (seen.has(mmsi)) continue;
      const switchedOff = rejected.has(mmsi) || (admit && !admit(record));
      if (!switchedOff) {
        if (replay) continue;
        if (
          !complete &&
          Number.isFinite(record.receivedAtMs) &&
          receivedAtMs - record.receivedAtMs < PARTIAL_RETENTION_MS
        ) {
          if (record === selectedRecord) {
            record.missedRefreshes = Math.max(1, record.missedRefreshes || 0);
            effects.staleSelected(record);
          }
          continue;
        }
        if (record === selectedRecord) {
          record.missedRefreshes = (record.missedRefreshes || 0) + 1;
          if (complete && record.missedRefreshes <= SELECTED_PIN_REFRESHES) {
            effects.staleSelected(record);
            continue;
          }
        }
      }
      // Selection teardown still sees the record before its store entry is removed.
      effects.remove(record, record === selectedRecord);
      this.byMmsi.delete(mmsi);
      effects.removed(mmsi);
    }
    if (this.byMmsi.size + this.unkeyed.length > cap) {
      for (const [mmsi, record] of this.byMmsi) {
        if (this.byMmsi.size + this.unkeyed.length <= cap) break;
        if (seen.has(mmsi) || record === selectedRecord) continue;
        effects.remove(record, false);
        this.byMmsi.delete(mmsi);
        effects.removed(mmsi);
      }
    }
    this.all = [...this.byMmsi.values(), ...this.unkeyed];
  }
}
