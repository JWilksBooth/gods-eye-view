/**
 * Helpers the sea datasets share: one bounded upstream read, the normalized
 * feature record every dataset answers with, and small parsers for the
 * formats the public marine feeds publish (CSV, fixed-width text, DMS).
 */
import zlib from 'node:zlib';
import {
  readResponseBytesCapped,
  readResponseJsonCapped,
  readResponseTextCapped,
} from '../common/http.js';

/** A generic client name: public feeds are asked as an application, not a person. */
export const MARINE_USER_AGENT = 'poseidon-marine/1.0';
export const MARINE_FETCH_TIMEOUT_MS = 25_000;
export const MARINE_MAX_RESPONSE_BYTES = 24 * 1024 * 1024;

/** Hard limits every dataset's answer is held to, whatever its source sends. */
export const MAX_FEATURES = 60_000;
export const MAX_TEXT = 400;
export const MAX_PROPS = 40;
const MAX_VERTICES_PER_FEATURE = 20_000;
/** No ArcGIS layer is asked for more pages than this in one read. */
const MAX_ARCGIS_PAGES = 100;

/**
 * One bounded upstream read: a fixed deadline over headers and body, no
 * redirects unless the dataset allows them, a byte cap, and the body released
 * on every path that will not read it. The URL is always a constant the
 * dataset built from validated numbers; nothing a client sends names a host.
 */
export async function fetchMarineUpstream(
  url,
  {
    fetchImpl = (...args) => globalThis.fetch(...args),
    headers = {},
    timeoutMs = MARINE_FETCH_TIMEOUT_MS,
    maxBytes = MARINE_MAX_RESPONSE_BYTES,
    redirect = 'error',
    json = true,
    bytes = false,
    method = 'GET',
    body = undefined,
    signal = null,
  } = {},
) {
  const deadline = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const response = await fetchImpl(url, {
    method,
    headers: {
      'User-Agent': MARINE_USER_AGENT,
      Accept: json ? 'application/json, */*;q=0.5' : '*/*',
      ...headers,
    },
    ...(body === undefined ? {} : { body }),
    redirect,
    signal: combined,
  });
  if (!response.ok) {
    try {
      await response.body?.cancel();
    } catch {
      /* no-op */
    }
    throw Object.assign(new Error(`HTTP ${response.status}`), {
      status: response.status,
      retryAfterMs: retryAfterMs(response.headers?.get?.('retry-after')),
    });
  }
  if (bytes) return readResponseBytesCapped(response, maxBytes, combined);
  return json
    ? readResponseJsonCapped(response, maxBytes, combined)
    : readResponseTextCapped(response, maxBytes, combined);
}

/** A Retry-After header, in seconds or as a date, as milliseconds or null. */
export function retryAfterMs(header, nowMs = Date.now()) {
  const text = String(header ?? '').trim();
  if (!text) return null;
  const wait = /^\d+$/.test(text)
    ? Number(text) * 1000
    : Date.parse(text) - nowMs;
  return Number.isFinite(wait) && wait > 0 ? wait : null;
}

const ZIP_END = 0x06054b50;
const ZIP_CENTRAL = 0x02014b50;
const ZIP_LOCAL = 0x04034b50;
/** No archive a sea dataset reads is larger than this once unpacked. */
const ZIP_MAX_ENTRY_BYTES = 64 * 1024 * 1024;

/**
 * Read one file out of a zip archive held in memory: the first entry whose
 * name matches `pattern`. Supports the two methods public data zips use
 * (stored and deflate); returns null when nothing matches.
 * @param {Uint8Array} archive
 * @param {RegExp} pattern
 * @returns {Buffer|null}
 */
export function unzipEntry(archive, pattern) {
  const buffer = Buffer.from(
    archive.buffer,
    archive.byteOffset,
    archive.byteLength,
  );
  let end = -1;
  for (
    let index = buffer.length - 22;
    index >= Math.max(0, buffer.length - 66_000);
    index -= 1
  ) {
    if (buffer.readUInt32LE(index) === ZIP_END) {
      end = index;
      break;
    }
  }
  if (end < 0) throw new Error('Not a zip archive');
  const count = buffer.readUInt16LE(end + 10);
  let offset = buffer.readUInt32LE(end + 16);
  for (let entry = 0; entry < count; entry += 1) {
    if (
      offset + 46 > buffer.length ||
      buffer.readUInt32LE(offset) !== ZIP_CENTRAL
    )
      throw new Error('Corrupt zip directory');
    const method = buffer.readUInt16LE(offset + 10);
    const packedSize = buffer.readUInt32LE(offset + 20);
    const size = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength);
    offset += 46 + nameLength + extraLength + commentLength;
    if (name.endsWith('/') || !pattern.test(name)) continue;
    if (size > ZIP_MAX_ENTRY_BYTES) throw new Error('Zip entry too large');
    if (
      localOffset + 30 > buffer.length ||
      buffer.readUInt32LE(localOffset) !== ZIP_LOCAL
    )
      throw new Error('Corrupt zip entry');
    const start =
      localOffset +
      30 +
      buffer.readUInt16LE(localOffset + 26) +
      buffer.readUInt16LE(localOffset + 28);
    const packed = buffer.subarray(start, start + packedSize);
    if (method === 0) return Buffer.from(packed);
    if (method === 8)
      return zlib.inflateRawSync(packed, {
        maxOutputLength: ZIP_MAX_ENTRY_BYTES,
      });
    throw new Error(`Unsupported zip method ${method}`);
  }
  return null;
}

/** A trimmed, length-capped string, or null for anything empty. */
export function cleanText(value, max = MAX_TEXT) {
  if (value === null || value === undefined) return null;
  const text = String(value)
    // Control characters never belong in a label or a card.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return null;
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/**
 * A finite number, or null. Blank text is null too: several feeds write an
 * empty cell as spaces, which `Number()` would read as zero.
 */
export function finite(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' && !value.trim()) return null;
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(number) ? number : null;
}

/**
 * A finite number between two bounds, or null: for readings passed on without
 * a quality check, where a failed sensor sends a number no sea or sky has.
 */
export function finiteWithin(value, low, high) {
  const number = finite(value);
  return number !== null && number >= low && number <= high ? number : null;
}

/**
 * A feature id: the dataset's prefix and the source's own identifier(s), or
 * null when the source gave none. `marineFeature` drops a record without an
 * id, where a template literal would keep it as "prefix:undefined".
 */
export function sourceId(prefix, ...parts) {
  const texts = parts.map((part) => cleanText(part, 80));
  return texts.length && texts.every(Boolean)
    ? `${prefix}:${texts.join(':')}`
    : null;
}

export function validLatLon(lat, lon) {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180
  );
}

/** Longitude folded into [-180, 180]. */
export function wrapLon(lon) {
  // In range already: folding would only add rounding noise.
  if (!Number.isFinite(lon) || (lon >= -180 && lon < 180)) return lon;
  return ((((lon + 180) % 360) + 360) % 360) - 180;
}

const round = (value, digits) => {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
};

function cleanRing(ring, tolerance = 0) {
  if (!Array.isArray(ring)) return null;
  const points = [];
  let lastLon = Number.NaN;
  let lastLat = Number.NaN;
  for (let index = 0; index < ring.length; index += 1) {
    const lon = finite(ring[index]?.[0]);
    const lat = finite(ring[index]?.[1]);
    if (!validLatLon(lat, lon)) continue;
    // Drop vertices closer than the tolerance to the last one kept; the
    // final vertex always stays so a line still reaches its end.
    if (
      tolerance > 0 &&
      index !== ring.length - 1 &&
      Math.abs(lon - lastLon) < tolerance &&
      Math.abs(lat - lastLat) < tolerance
    )
      continue;
    lastLon = lon;
    lastLat = lat;
    points.push([round(lon, 5), round(lat, 5)]);
  }
  return points.length >= 2 ? points : null;
}

/** How much of the map a part covers, for ranking parts against each other. */
function partExtent(part) {
  let west = Infinity;
  let east = -Infinity;
  let south = Infinity;
  let north = -Infinity;
  for (const [lon, lat] of part) {
    if (lon < west) west = lon;
    if (lon > east) east = lon;
    if (lat < south) south = lat;
    if (lat > north) north = lat;
  }
  return east - west + north - south;
}

/**
 * Hold a shape to its vertex budget by leaving out the parts that show least.
 * Thinning keeps both ends of every part, so a shape of many short parts is
 * still over after it. The largest part always stays.
 */
function holdToBudget(parts, budget) {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  if (total <= budget || parts.length === 1) return parts;
  const ranked = parts
    .map((part, index) => ({ index, part, extent: partExtent(part) }))
    .sort((a, b) => b.extent - a.extent);
  const kept = new Set([ranked[0].index]);
  let used = ranked[0].part.length;
  for (const { index, part } of ranked.slice(1)) {
    if (used + part.length > budget) continue;
    used += part.length;
    kept.add(index);
  }
  return parts.filter((_, index) => kept.has(index));
}

/**
 * Keep a GeoJSON line or polygon geometry as bounded lists of [lon, lat]:
 * `{type: 'lines', paths}` or `{type: 'areas', rings}` (outer rings only).
 * `tolerance` (degrees) drops vertices that add no visible detail.
 * Returns null for a geometry with nothing drawable.
 */
export function cleanGeometry(
  geometry,
  { maxVertices = 4_000, tolerance = 0 } = {},
) {
  const type = geometry?.type;
  const coordinates = geometry?.coordinates;
  let raw;
  let kind;
  if (type === 'LineString') [raw, kind] = [[coordinates], 'lines'];
  else if (type === 'MultiLineString') [raw, kind] = [coordinates, 'lines'];
  else if (type === 'Polygon') [raw, kind] = [[coordinates?.[0]], 'areas'];
  else if (type === 'MultiPolygon')
    [raw, kind] = [(coordinates || []).map((polygon) => polygon?.[0]), 'areas'];
  else return null;
  const budget = Math.min(maxVertices, MAX_VERTICES_PER_FEATURE);
  const total = (raw || []).reduce(
    (sum, ring) => sum + (Array.isArray(ring) ? ring.length : 0),
    0,
  );
  // Thin evenly when a shape is denser than its budget; ends are kept.
  const step = total > budget ? Math.ceil(total / budget) : 1;
  const cleanedParts = [];
  for (const ring of raw || []) {
    if (!Array.isArray(ring)) continue;
    const thinned =
      step === 1
        ? ring
        : ring.filter(
            (_, index) => index % step === 0 || index === ring.length - 1,
          );
    const cleaned = cleanRing(thinned, tolerance);
    if (cleaned) cleanedParts.push(cleaned);
  }
  if (!cleanedParts.length) return null;
  const parts = holdToBudget(cleanedParts, budget);
  return kind === 'lines'
    ? { type: 'lines', paths: parts }
    : { type: 'areas', rings: parts };
}

/**
 * The longitudes of a run of [lon, lat] points, each taken on the side nearest
 * the one before it: a run across the antimeridian goes on past 180 instead of
 * jumping to the far side of the world. `from` is where the first one starts.
 */
export function unwrappedLons(points, from = points?.[0]?.[0]) {
  let previous = from;
  return (points || []).map(([lon]) => {
    previous += wrapLon(lon - previous);
    return previous;
  });
}

/** The mean of a run of [lon, lat] points as `{lon, lat}`, or null for none. */
export function meanPosition(points) {
  if (!points?.length) return null;
  const sum = (values) => values.reduce((total, value) => total + value, 0);
  return {
    lon: wrapLon(sum(unwrappedLons(points)) / points.length),
    lat: sum(points.map(([, lat]) => lat)) / points.length,
  };
}

/** The middle vertex of a geometry's longest part: where its label sits. */
export function geometryAnchor(geometry) {
  const parts = geometry?.paths || geometry?.rings;
  if (!parts?.length) return null;
  const longest = parts.reduce((a, b) => (b.length > a.length ? b : a));
  if (geometry.type === 'areas') return meanPosition(longest);
  const [lon, lat] = longest[Math.floor(longest.length / 2)];
  return { lon, lat };
}

/**
 * What sources write in a cell they have nothing for. "None" is not among
 * them: that a harbor has no shelter is worth saying.
 */
const NOTHING_SAID =
  /^(?:n\/a|n\.a\.|unknown|undefined|null|<null>|not applicable|[-?.]+)$/i;

/**
 * Build one normalized feature, or null when it has no usable position.
 *
 * `{id, kind, name, lat, lon, geometry?, time?, url?, props}` where `props` is
 * a flat record of short strings and numbers for cards and tools.
 */
export function marineFeature({
  id,
  kind,
  name = null,
  lat = null,
  lon = null,
  geometry = null,
  geometryOptions = undefined,
  time = null,
  url = null,
  props = {},
}) {
  const shape = geometry ? cleanGeometry(geometry, geometryOptions) : null;
  let latitude = finite(lat);
  let longitude = finite(lon);
  if ((latitude === null || longitude === null) && shape) {
    const anchor = geometryAnchor(shape);
    latitude = anchor?.lat ?? null;
    longitude = anchor?.lon ?? null;
  }
  if (latitude === null || longitude === null) return null;
  longitude = wrapLon(longitude);
  if (!validLatLon(latitude, longitude)) return null;
  const identity = cleanText(id, 120);
  if (!identity) return null;
  const cleanProps = {};
  let kept = 0;
  for (const [key, value] of Object.entries(props || {})) {
    if (kept >= MAX_PROPS) break;
    if (value === null || value === undefined || value === '') continue;
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) continue;
      cleanProps[key] = value;
    } else if (typeof value === 'boolean') {
      cleanProps[key] = value;
    } else {
      const text = cleanText(value);
      if (!text || NOTHING_SAID.test(text)) continue;
      cleanProps[key] = text;
    }
    kept += 1;
  }
  const link = cleanText(url, 500);
  return {
    id: identity,
    kind: cleanText(kind, 40) || 'other',
    name: cleanText(name, 160),
    lat: round(latitude, 5),
    lon: round(longitude, 5),
    ...(shape ? { geometry: shape } : {}),
    ...(Number.isFinite(time) ? { time } : {}),
    ...(link && /^https:\/\//i.test(link) ? { url: link } : {}),
    props: cleanProps,
  };
}

/**
 * A text answer that shows `mark`, the sign of what was asked for. A page
 * about an outage is answered with a 200 too, and must not pass for a list
 * with nothing in it.
 */
export function expectText(text, mark, source) {
  if (!mark.test(String(text ?? '')))
    throw new Error(`${source} answered without its data`);
  return text;
}

/**
 * Several sources' `Promise.allSettled` answers as one load's. `from(feature,
 * index)` tells whether a feature is the source's at `index`, so that the
 * cache can keep what a silent one said last. All of them silent is a failure.
 */
export function joinSources(answers, from) {
  const silent = [...answers.keys()].filter(
    (index) => answers[index].status === 'rejected',
  );
  if (silent.length === answers.length) throw answers[0].reason;
  return {
    features: answers.flatMap((answer) =>
      answer.status === 'fulfilled' ? answer.value : [],
    ),
    partial: silent.length > 0,
    ...(silent.length
      ? { keep: (feature) => silent.some((index) => from(feature, index)) }
      : {}),
  };
}

/**
 * A dataset's features: the usable ones, each under an id of its own. Sources
 * give one number to several records (the structures of a platform complex,
 * the segments of a pipeline) and the page draws one feature per id, so every
 * record after the first is numbered in the source's order ("…:20084:2").
 */
export function distinctFeatures(features) {
  const seen = new Map();
  const kept = [];
  for (const feature of features) {
    if (!feature) continue;
    const count = (seen.get(feature.id) || 0) + 1;
    seen.set(feature.id, count);
    kept.push(
      count === 1 ? feature : { ...feature, id: `${feature.id}:${count}` },
    );
  }
  return kept;
}

/**
 * Parse RFC 4180 CSV into rows of strings. Quoted fields may hold commas,
 * doubled quotes and line breaks; a quote opens one only at a field's start,
 * so the inch mark in `6" chain` is text. Stops at `maxRows`.
 */
export function parseCsv(text, { maxRows = 200_000, delimiter = ',' } = {}) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const source = String(text ?? '');
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') {
          field += '"';
          index += 1;
        } else quoted = false;
      } else field += char;
      continue;
    }
    if (char === '"' && !field.trim()) quoted = true;
    else if (char === delimiter) {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[index + 1] === '\n') index += 1;
      row.push(field);
      field = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
      if (rows.length >= maxRows) return rows;
    } else field += char;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/** CSV rows as objects keyed by the header row (headers trimmed). */
export function csvObjects(text, options) {
  const rows = parseCsv(text, options);
  if (!rows.length) return [];
  const headers = rows[0].map((header) => header.trim().replace(/^\ufeff/, ''));
  return rows.slice(1).map((cells) => {
    const record = {};
    for (let index = 0; index < headers.length; index += 1)
      record[headers[index]] = cells[index] ?? '';
    return record;
  });
}

/**
 * Degrees-minutes(-seconds) with a hemisphere letter to decimal degrees:
 * `12-34.5N`, `12°34'N`, `12°34'56"S`, `123-45.67W`, `12 34 N`. Returns null
 * for anything else, a position off the globe included.
 */
export function parseDms(text) {
  const match =
    /^\s*(\d{1,3})[-°\s:]\s*(\d{1,2}(?:\.\d+)?)(?:['′\s:-]\s*(\d{1,2}(?:\.\d+)?)|\s*['′])?\s*["″]?\s*([NSEW])\s*$/i.exec(
      String(text ?? ''),
    );
  if (!match) return null;
  const degrees = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = match[3] === undefined ? 0 : Number(match[3]);
  if (minutes >= 60 || seconds >= 60) return null;
  const value = degrees + minutes / 60 + seconds / 3600;
  if (value > (/[NS]/i.test(match[4]) ? 90 : 180)) return null;
  return /[SW]/i.test(match[4]) ? -value : value;
}

/**
 * ArcGIS REST epoch-ms or ISO text to epoch ms, or null. A negative epoch is a
 * date before 1970 (an old platform, an old anchorage); zero is how feeds
 * write "no date".
 */
export function parseTime(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number')
    return Number.isFinite(value) && value !== 0 ? value : null;
  const ms = Date.parse(String(value));
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Query one ArcGIS REST layer for every feature, following its paging, and
 * return GeoJSON features. `where`, `outFields` and the layer URL are
 * constants a dataset supplies; nothing from a client reaches the query but a
 * validated bounding box. Pass the store's `fetchUpstream` so tests can
 * substitute the network. An array cut at `maxFeatures` with more to come
 * carries `truncated: true`, which is not listed among its elements.
 */
export async function fetchArcgisFeatures(
  layerUrl,
  {
    where = '1=1',
    outFields = '*',
    pageSize = 2000,
    maxFeatures = 20_000,
    geometryPrecision = 5,
    bbox = null,
    extra = {},
    fetchUpstream = fetchMarineUpstream,
    signal = null,
    timeoutMs = undefined,
  } = {},
) {
  const features = [];
  let offset = 0;
  let unread = false;
  for (
    let pages = 0;
    offset < maxFeatures && pages < MAX_ARCGIS_PAGES;
    pages += 1
  ) {
    const params = new URLSearchParams({
      where,
      outFields,
      outSR: '4326',
      f: 'geojson',
      resultOffset: String(offset),
      resultRecordCount: String(pageSize),
      geometryPrecision: String(geometryPrecision),
      ...extra,
    });
    if (bbox) {
      params.set('geometry', bbox.join(','));
      params.set('geometryType', 'esriGeometryEnvelope');
      params.set('inSR', '4326');
      params.set('spatialRel', 'esriSpatialRelIntersects');
    }
    const page = await fetchUpstream(`${layerUrl}/query?${params}`, {
      signal,
      ...(timeoutMs ? { timeoutMs } : {}),
    });
    if (page?.error)
      throw Object.assign(
        new Error(
          `ArcGIS ${page.error.code ?? ''} ${page.error.message ?? ''}`.trim(),
        ),
        // Its refusals come with a 200 as well.
        { status: page.error.code },
      );
    // An answer without a list is a fault, not a layer with nothing in it.
    if (!Array.isArray(page?.features))
      throw new Error('ArcGIS answered without a feature list');
    const batch = page.features;
    features.push(...batch);
    const more =
      page.exceededTransferLimit === true ||
      page.properties?.exceededTransferLimit === true;
    unread = more && batch.length > 0;
    if (!unread) break;
    // A server may cap its pages below the size asked for: go on from what
    // came, not from what was asked.
    offset += batch.length;
  }
  const answer = features.slice(0, maxFeatures);
  if (unread || features.length > maxFeatures)
    Object.defineProperty(answer, 'truncated', { value: true });
  return answer;
}

/**
 * A feature's extent as [west, south, east, north], from its shape or its
 * point. A shape across the antimeridian has an edge past 180 degrees, which
 * `boundsIntersect` understands.
 */
export function featureBounds(feature) {
  const parts = feature?.geometry?.paths || feature?.geometry?.rings;
  if (!parts?.length)
    return [feature.lon, feature.lat, feature.lon, feature.lat];
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  const from = parts[0][0][0];
  for (const part of parts) {
    const lons = unwrappedLons(part, from);
    part.forEach(([, lat], index) => {
      if (lons[index] < west) west = lons[index];
      if (lons[index] > east) east = lons[index];
      if (lat < south) south = lat;
      if (lat > north) north = lat;
    });
  }
  return [west, south, east, north];
}

/** A shape's drawn length in degrees: enough to rank lines against each other. */
export function shapeLength(feature) {
  let total = 0;
  for (const part of feature?.geometry?.paths || feature?.geometry?.rings || [])
    for (let index = 1; index < part.length; index += 1)
      total += Math.hypot(
        part[index][0] - part[index - 1][0],
        part[index][1] - part[index - 1][1],
      );
  return total;
}

/**
 * The `limit` longest shapes of a dense line dataset: a wide view keeps the
 * trunk lines and a close one, holding fewer lines, keeps them all.
 */
export function keepLongest(features, limit) {
  if (features.length <= limit) return features;
  return features
    .map((feature) => ({ feature, length: shapeLength(feature) }))
    .sort((a, b) => b.length - a.length)
    .slice(0, limit)
    .map((entry) => entry.feature);
}

/**
 * True when two [west, south, east, north] boxes overlap. Either may run past
 * the antimeridian (an edge beyond 180), so a whole turn apart is together.
 */
export function boundsIntersect(a, b) {
  if (a[1] > b[3] || a[3] < b[1]) return false;
  return [0, 360, -360].some(
    (turn) => a[0] + turn <= b[2] && a[2] + turn >= b[0],
  );
}

/**
 * `w,s,e,n` in degrees from a query string, or null when absent or invalid.
 * With `crossing`, a west edge east of the east one is a box across the
 * antimeridian, and its east edge comes back past 180.
 */
export function parseBbox(text, { crossing = false } = {}) {
  if (!text) return null;
  const parts = String(text).split(',').map(finite);
  if (parts.length !== 4 || parts.includes(null)) return null;
  const [west, south, east, north] = parts;
  if (south < -90 || north > 90 || south >= north) return null;
  if (Math.abs(west) > 180 || Math.abs(east) > 180 || west === east)
    return null;
  if (west > east) return crossing ? [west, south, east + 360, north] : null;
  return [west, south, east, north];
}
