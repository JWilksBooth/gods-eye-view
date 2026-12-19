/**
 * @module hudLocality
 * @description The locality half of the HUD summary line — either "NEAR <landmark>"
 * or the "SECTOR <lat/lon>" fallback.
 *
 * Split out of `hud.js` purely so it is unit-testable: `hud.js` pulls in the `mgrs`
 * CommonJS package, which Vite resolves but plain Node cannot import by named export.
 */

/**
 * Maximum distance to a curated POI that still reads as "NEAR" it.
 *
 * The 2026-08-20 QA hunt found the HUD announcing NEAR SACRE-COEUR (PARIS) 2470KM
 * while parked over Moscow, and NEAR LINCOLN MEMORIAL 962KM over Chicago — the old
 * bound was 2,500 km, roughly a continent. The POI catalogue only covers eight
 * cities, so anywhere else on Earth matched whichever landmark happened to be
 * closest and reported an absurd distance as if it were a locality.
 *
 * 150 km is metro scale: a camera over San Francisco still reads NEAR ALCATRAZ, a
 * camera over DC still reads NEAR its monuments, and Chicago (962 km from the
 * nearest catalogued POI) correctly falls through to the SECTOR readout that
 * already worked for Honolulu and Rio.
 */
export const NEAR_POI_MAX_KM = 150;

/** The English locality line; the HUD passes hudLocalityFormat.js instead. */
const ENGLISH_LOCALITY = Object.freeze({
  near: ({ poi, city, distKm }) =>
    `NEAR ${poi.toUpperCase()} (${city.toUpperCase()}) ${Math.round(distKm)}KM`,
  sector: ({ latDeg, lonDeg }) =>
    `SECTOR ${coordinateTag(latDeg, 'N', 'S')} ${coordinateTag(lonDeg, 'E', 'W')}`,
});

/**
 * Format one hemisphere-tagged coordinate, e.g. `21.33N` / `157.80W`.
 * @param {number} value Signed decimal degrees.
 * @param {string} positive Suffix when the value is >= 0.
 * @param {string} negative Suffix when the value is < 0.
 * @returns {string}
 */
function coordinateTag(value, positive, negative) {
  return `${Math.abs(value).toFixed(2)}${value >= 0 ? positive : negative}`;
}

/**
 * Build the locality tag for the HUD summary line.
 *
 * @param {{poi: string, city: string, distKm: number}|{water: string}|null|undefined} nearest
 *   Closest catalogued POI with its great-circle distance, or null when the
 *   catalogue is empty; in the sea edition the water the camera is over
 *   (`waterAt`).
 * @param {number} latDeg Camera latitude in decimal degrees.
 * @param {number} lonDeg Camera longitude in decimal degrees.
 * @param {{near: Function, sector: Function}} [format] Builds the line from
 *   `{ poi, city, distKm }` or `{ latDeg, lonDeg }`; names arrive as
 *   catalogued (`Tokyo`), not upper-cased.
 * @returns {string} `NEAR <POI> (<CITY>) <N>KM` within the bound (inclusive),
 *   the water's name when there is one, otherwise `SECTOR <lat> <lon>`.
 */
export function composeLocalityTag(
  nearest,
  latDeg,
  lonDeg,
  format = ENGLISH_LOCALITY,
) {
  if (nearest?.water) return nearest.water.toUpperCase();
  const distKm = Number(nearest?.distKm);
  if (nearest && Number.isFinite(distKm) && distKm <= NEAR_POI_MAX_KM) {
    return format.near({
      poi: String(nearest.poi),
      city: String(nearest.city),
      distKm,
    });
  }
  return format.sector({ latDeg, lonDeg });
}

/**
 * A box wider or taller than this names an ocean, not where the camera is: it
 * takes in whole continents, so the coordinates say more.
 */
const WATER_MAX_DEG = 45;

/**
 * The named water the camera is over, for the sea edition, which has no use
 * for the city landmarks above: the smallest named box that holds the point.
 * The boxes take in the shores as well, so inland this is the sea nearby.
 *
 * @param {number} latDeg Camera latitude in decimal degrees.
 * @param {number} lonDeg Camera longitude in decimal degrees.
 * @param {ReadonlyArray<{name: string, bounds: {west: number, south: number,
 *   east: number, north: number}}>} places Named waters. A box whose west edge
 *   exceeds its east edge crosses the antimeridian.
 * @returns {{water: string}|null} Its name without the article, or null where
 *   no such box reaches.
 */
export function waterAt(latDeg, lonDeg, places) {
  let best = null;
  for (const { name, bounds } of places) {
    const { west, south, east, north } = bounds;
    const width = east >= west ? east - west : east - west + 360;
    const height = north - south;
    if (width > WATER_MAX_DEG || height > WATER_MAX_DEG) continue;
    if (latDeg < south || latDeg > north) continue;
    const inside =
      east >= west
        ? lonDeg >= west && lonDeg <= east
        : lonDeg >= west || lonDeg <= east;
    if (inside && (!best || width * height < best.size))
      best = { name, size: width * height };
  }
  return best && { water: best.name.replace(/^the /, '') };
}
