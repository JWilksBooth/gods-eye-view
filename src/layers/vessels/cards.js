import {
  accentForVessel,
  displayVesselType,
  normalizeVesselType,
} from '../../data/vesselLabels.js';
import { isSeaEdition } from '../../edition/index.js';
import { formatNumber, msg, t } from '../../i18n/index.js';

// AIS navigational status (ITU-R M.1371) in words. The codes left out are
// reserved or "not defined" and add nothing to a card.
const NAV_STATUS_TEXT = Object.freeze({
  0: msg('Under way using engine'),
  1: msg('At anchor'),
  2: msg('Not under command'),
  3: msg('Restricted manoeuvrability'),
  4: msg('Constrained by draught'),
  5: msg('Moored'),
  6: msg('Aground'),
  7: msg('Engaged in fishing'),
  8: msg('Under way sailing'),
  11: msg('Towing astern'),
  12: msg('Pushing ahead or towing alongside'),
  14: msg('AIS-SART active'),
});

export function createCards({
  vesselState,
  services,
  parts: components,
  layer,
  options,
}) {
  // Only the sea edition's server runs several vessel sources, so only its
  // cards say which one a vessel was heard through. Its selected card also
  // moves clear of the HUD as its other sea cards do.
  const seaEdition = isSeaEdition();

  function updateSelectedVesselHud(record) {
    const el = document.getElementById('hud-ais-vessel');
    if (!el) return;

    // Pinned vessels missing from recent refreshes get a stale marker
    const stale = (record.missedRefreshes || 0) > 0;
    el.classList.add('active');
    el.textContent = [
      t('AIS: {name}', { name: trimHudValue(record.name, 32) }),
      t('{type}  SPD: {speed}  HDG: {heading}', {
        // The type in words, as the card has it: a feed's bare AIS code ("79")
        // says nothing here.
        type: trimHudValue(vesselTypeShort(record) || t('VESSEL'), 24),
        speed: formatSpeed(record.speed),
        heading: formatHeading(record.heading ?? record.course),
      }),
      `MMSI: ${record.mmsi || '--'}  ${formatPositionTime(record)}${stale ? `  · ${t('STALE')}` : ''}`,
    ].join('\n');
  }

  function resetSelectedVesselHud() {
    const el = document.getElementById('hud-ais-vessel');
    if (!el) return;
    el.classList.remove('active');
    el.textContent = t('AIS: --');
  }

  function trimHudValue(value, maxLength) {
    const text = String(value || '--').trim() || '--';
    return text.length > maxLength
      ? `${text.slice(0, maxLength - 3)}...`
      : text;
  }

  /**
   * Card model for an ambient (decluttered-in) vessel — name title plus one
   * compact type/speed/heading detail line, anchored at the record's current
   * rendered position (height-datum caveat: no datum work here). Pure —
   * exported for unit tests.
   * @param {Object} record - Vessel record.
   * @returns {Object} vesselLabels entry.
   */

  function buildVesselCard(record) {
    const parts = [];
    const type = vesselTypeShort(record);
    if (type) parts.push(type);
    if (record.speed !== null && record.speed !== undefined)
      parts.push(formatSpeed(record.speed));
    const direction = record.heading ?? record.course;
    if (Number.isFinite(direction)) parts.push(`${Math.round(direction)}°`);
    return {
      id: vesselOverlayEntryId(record),
      actionable: Boolean(record?.mmsi),
      position:
        components.rendering.getVisual(record).billboard?.position ||
        components.rendering.getVisual(record).position,
      gapPx: 10,
      accent: accentForVessel(record),
      title: trimHudValue(displayVesselName(record), 26),
      details: parts.length ? [parts.join(' · ')] : [],
      selected: false,
      priority: components.rendering.labelPriority(record, null),
    };
  }

  /**
   * Card model for the click-selected vessel — the full-detail card, drawn last
   * (on top) and never distance-faded by the overlay. Pinned-but-vanished
   * vessels carry a STALE marker (mirrors the HUD readout). Whatever else AIS
   * says of the vessel (status, size, call sign, class, ETA) adds a line each
   * when known, so a vessel that reports none of it keeps the short card.
   * Pure — exported for unit tests.
   * @param {Object} record - Selected vessel record.
   * @returns {Object} vesselLabels entry.
   */

  function buildSelectedVesselCard(record) {
    const direction = record.heading ?? record.course;
    const details = [
      [
        vesselTypeShort(record) || t('VESSEL'),
        formatSpeed(record.speed),
        Number.isFinite(direction) ? `${Math.round(direction)}°` : '--°',
      ].join(' · '),
    ];
    const status = NAV_STATUS_TEXT[record.navStatus];
    if (status) details.push(t(status));
    const size = vesselSizeLine(record);
    if (size) details.push(size);
    // The two shortest facts share a line, which keeps the card to seven
    // lines when a vessel reports everything.
    const identity = [];
    const callsign = String(record.callsign || '').trim();
    if (callsign)
      identity.push(
        t('Callsign {callsign}', { callsign: trimHudValue(callsign, 12) }),
      );
    if (record.aisClass)
      identity.push(t('AIS class {class}', { class: record.aisClass }));
    if (identity.length) details.push(identity.join(' · '));
    const destination = String(record.destination || '').trim();
    if (destination) details.push(`→ ${trimHudValue(destination, 24)}`);
    const eta = String(record.eta || '').trim();
    if (eta) details.push(t('ETA {eta} UTC', { eta }));
    const stale = (record.missedRefreshes || 0) > 0;
    details.push(
      `MMSI ${record.mmsi || '--'} · ${formatPositionTime(record)}${stale ? ` · ${t('STALE')}` : ''}`,
    );
    // The sea edition hears vessels from several providers: name this one's.
    const feed = String(record.feed || '').trim();
    if (feed && seaEdition) details.push(trimHudValue(feed, 40));
    return {
      id: vesselOverlayEntryId(record),
      actionable: Boolean(record?.mmsi),
      position:
        components.rendering.getVisual(record).billboard?.position ||
        components.rendering.getVisual(record).position,
      gapPx: 12,
      accent: accentForVessel(record),
      title: trimHudValue(displayVesselName(record), 32),
      details,
      selected: true,
      priority: 100000,
      ...(seaEdition ? { slides: true } : undefined),
    };
  }

  /**
   * "LOA 180 m · beam 26 m · draught 7.8 m" from the parts AIS reported, or ''
   * when it reported none.
   */

  function vesselSizeLine(record) {
    const metres = (value) =>
      Number.isFinite(value) && value > 0
        ? formatNumber(value, { maximumFractionDigits: 1, useGrouping: false })
        : null;
    const length = metres(record.lengthM);
    const beam = metres(record.beamM);
    const draught = metres(record.draughtM);
    const parts = [];
    if (length) parts.push(t('LOA {length} m', { length }));
    if (beam) parts.push(t('beam {beam} m', { beam }));
    if (draught) parts.push(t('draught {draught} m', { draught }));
    return parts.join(' · ');
  }

  /** Stable overlay identity for MMSI-keyed and source-retained unkeyed rows. */

  function vesselOverlayEntryId(record) {
    const mmsi = String(record?.mmsi || '').trim();
    if (mmsi) return `vessel:${mmsi}`;
    const name = String(record?.name || 'VESSEL').trim() || 'VESSEL';
    const lat = Number.isFinite(record?.lat) ? record.lat.toFixed(5) : 'x';
    const lon = Number.isFinite(record?.lon) ? record.lon.toFixed(5) : 'x';
    return `vessel:unkeyed:${name}:${lat}:${lon}`;
  }

  /**
   * Uppercased AIS type for the card (empty string when unknown). Free feed
   * text is bounded to the card width; a translated type token is a short
   * catalog word and shows whole, never cut mid-word ("AUXILIAR DE PUERTO").
   */

  function vesselTypeShort(record) {
    const feedType = normalizeVesselType(record.type);
    const shown = displayVesselType(record.type);
    return shown === feedType
      ? feedType.toUpperCase().slice(0, 14)
      : shown.toUpperCase();
  }

  /**
   * True when `screen` is at least `minSepPx` away from every accepted screen
   * position (greedy card-declutter accept test, mirroring the FIRMS pass).
   * Exported for unit tests.
   * @param {Array<{x: number, y: number}>} accepted - Accepted card positions.
   * @param {{x: number, y: number}} screen - Candidate window coordinates.
   * @param {number} minSepPx - Minimum separation in pixels.
   * @returns {boolean}
   */

  function cardScreenSeparated(accepted, screen, minSepPx) {
    const minSq = minSepPx * minSepPx;
    for (let i = 0; i < accepted.length; i += 1) {
      const dx = screen.x - accepted[i].x;
      const dy = screen.y - accepted[i].y;
      if (dx * dx + dy * dy < minSq) return false;
    }
    return true;
  }

  function displayVesselName(record) {
    const name = String(record.name || '').trim();
    if (name && name !== 'VESSEL' && name !== record.mmsi) return name;
    return record.mmsi ? `MMSI ${record.mmsi}` : t('VESSEL');
  }

  function formatSpeed(speed) {
    return t('{speed}KT', {
      speed:
        speed === null
          ? '--'
          : formatNumber(speed, {
              minimumFractionDigits: 1,
              maximumFractionDigits: 1,
              useGrouping: false,
            }),
    });
  }

  function formatHeading(heading) {
    return t('{heading}DEG', {
      heading: Number.isFinite(heading) ? Math.round(heading) : '--',
    });
  }

  function formatPositionTime(record) {
    if (!record.lastPositionUtc) return t('POS: LIVE');
    const date = new Date(record.lastPositionUtc);
    if (Number.isNaN(date.getTime())) return t('POS: LIVE');
    return t('POS: {time}Z', { time: date.toISOString().slice(11, 19) });
  }
  return {
    updateSelectedVesselHud,
    resetSelectedVesselHud,
    trimHudValue,
    buildVesselCard,
    buildSelectedVesselCard,
    vesselSizeLine,
    vesselOverlayEntryId,
    vesselTypeShort,
    cardScreenSeparated,
    displayVesselName,
    formatSpeed,
    formatHeading,
    formatPositionTime,
  };
}
