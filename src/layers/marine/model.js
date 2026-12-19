/** Presentation model for sea feature layers. Pure: no Cesium, no DOM. */
import { msg } from '../../i18n/marker.js';

const FALLBACK_STYLE = Object.freeze({
  label: msg('Other'),
  color: '#9aa4ad',
  size: 7,
  priority: 0,
});

/** A kind's style from the descriptor, or the neutral fallback. */
export function featureKindStyle(descriptor, kind) {
  return descriptor.kinds[kind] || descriptor.kinds.other || FALLBACK_STYLE;
}

/** The ambient label for a feature: its name unless the descriptor says otherwise. */
export function featureLabel(descriptor, feature) {
  if (typeof descriptor.labelOf === 'function')
    return descriptor.labelOf(feature) || null;
  return feature.name || null;
}

/**
 * Which features win the label budget: the descriptor's own ranking when it
 * has one, then the kind's priority, then recency.
 */
export function featurePriority(descriptor, feature) {
  const own =
    typeof descriptor.priorityOf === 'function'
      ? Number(descriptor.priorityOf(feature))
      : Number.NaN;
  if (Number.isFinite(own)) return own;
  const kind = featureKindStyle(descriptor, feature.kind).priority ?? 0;
  const recency = Number.isFinite(feature.time)
    ? Math.min(0.999, feature.time / 4e12)
    : 0;
  return kind + recency;
}

const UNIT_SUFFIX = Object.freeze({
  m: ' m',
  km: ' km',
  km2: ' km²',
  kmh: ' km/h',
  nm: ' nm',
  ft: ' ft',
  kn: ' kn',
  mps: ' m/s',
  s: ' s',
  deg: '°',
  degC: ' °C',
  hPa: ' hPa',
  mw: ' MW',
  kv: ' kV',
  gbps: ' Gbps',
  psu: ' PSU',
  pct: '%',
  in: ' in',
  bbl: ' bbl',
  mm: ' mm',
});

/**
 * Formats that show a reading in the unit a mariner expects when the feed
 * reports it in another: `knFromMps` reads metres per second, shows knots.
 */
const UNIT_CONVERSION = Object.freeze({
  knFromMps: Object.freeze({ factor: 3600 / 1852, unit: 'kn' }),
});

const COMPASS = Object.freeze([
  'N',
  'NNE',
  'NE',
  'ENE',
  'E',
  'ESE',
  'SE',
  'SSE',
  'S',
  'SSW',
  'SW',
  'WSW',
  'W',
  'WNW',
  'NW',
  'NNW',
]);

/** A bearing as a 16-point compass word with its degrees: `SW 225°`. */
export function compassBearing(degrees) {
  if (!Number.isFinite(degrees)) return null;
  const wrapped = ((degrees % 360) + 360) % 360;
  return `${COMPASS[Math.round(wrapped / 22.5) % 16]} ${Math.round(wrapped)}°`;
}

/**
 * Format one value for a card line. `format` names a unit (see UNIT_SUFFIX),
 * a unit conversion (see UNIT_CONVERSION), `date`, `ago`, `bearing`,
 * `yesno`, or is omitted for plain text.
 * @returns {string|null} null when there is nothing worth a line.
 */
export function formatFieldValue(value, format, helpers = {}) {
  if (value === null || value === undefined || value === '') return null;
  const conversion = Object.hasOwn(UNIT_CONVERSION, format ?? '')
    ? UNIT_CONVERSION[format]
    : null;
  if (conversion)
    return formatFieldValue(
      typeof value === 'number' ? value * conversion.factor : value,
      conversion.unit,
      helpers,
    );
  const number = (digits) =>
    typeof helpers.formatNumber === 'function'
      ? helpers.formatNumber(value, { maximumFractionDigits: digits })
      : String(Math.round(value * 10 ** digits) / 10 ** digits);
  if (format === 'yesno') {
    const yes =
      value === true || /^(y|yes|true|1)$/i.test(String(value).trim());
    const no =
      value === false || /^(n|no|false|0)$/i.test(String(value).trim());
    if (!yes && !no) return String(value);
    const word = yes ? msg('Yes') : msg('No');
    return typeof helpers.t === 'function' ? helpers.t(word) : word;
  }
  if (format === 'date' || format === 'ago') {
    const ms = typeof value === 'number' ? value : Date.parse(String(value));
    if (!Number.isFinite(ms)) return String(value);
    if (format === 'ago' && typeof helpers.formatRelativeTime === 'function') {
      const delta = (helpers.nowMs ?? Date.now()) - ms;
      const minutes = Math.round(delta / 60_000);
      if (Math.abs(minutes) < 60)
        return helpers.formatRelativeTime(-minutes, 'minute');
      const hours = Math.round(minutes / 60);
      if (Math.abs(hours) < 48)
        return helpers.formatRelativeTime(-hours, 'hour');
      return helpers.formatRelativeTime(-Math.round(hours / 24), 'day');
    }
    return new Date(ms).toISOString().replace('T', ' ').slice(0, 16) + 'Z';
  }
  // A year or an identifier: digits as written, never grouped.
  if (format === 'year' || format === 'id') {
    const number = Number(value);
    return format === 'year' && Number.isFinite(number)
      ? String(Math.round(number))
      : String(value);
  }
  if (format === 'bearing')
    return typeof value === 'number' ? compassBearing(value) : String(value);
  if (format && Object.hasOwn(UNIT_SUFFIX, format)) {
    if (typeof value !== 'number' || !Number.isFinite(value))
      return String(value);
    const digits = Math.abs(value) >= 100 ? 0 : Math.abs(value) >= 10 ? 1 : 2;
    return `${number(digits)}${UNIT_SUFFIX[format]}`;
  }
  if (typeof value === 'number') return number(2);
  return String(value);
}

/** A card is as wide as its longest line, so long text is broken here. */
const CARD_LINE_CHARS = 62;
const CARD_LINES_PER_FIELD = 3;

/**
 * Break one card line at spaces into at most `maxLines` lines of about
 * `width` characters; what does not fit ends in an ellipsis. Continuation
 * lines are indented so they read as one entry.
 */
export function wrapCardLine(
  text,
  width = CARD_LINE_CHARS,
  maxLines = CARD_LINES_PER_FIELD,
) {
  const whole = String(text ?? '');
  if (whole.length <= width) return [whole];
  const lines = [];
  let line = '';
  for (const word of whole.split(/\s+/).filter(Boolean)) {
    const room = lines.length ? width - 2 : width;
    const next = line ? `${line} ${word}` : word;
    if (next.length <= room || !line) {
      line = next;
      continue;
    }
    lines.push(line);
    line = word;
  }
  if (line) lines.push(line);
  const cut = (value, room) =>
    value.length > room ? `${value.slice(0, room - 1).trimEnd()}…` : value;
  const kept = lines.slice(0, maxLines).map((value, index) => {
    const room = index ? width - 2 : width;
    const last = index === maxLines - 1 && lines.length > maxLines;
    const shown = last
      ? `${cut(value, room - 1).replace(/…$/, '')}…`
      : cut(value, room);
    return index ? `  ${shown}` : shown;
  });
  return kept;
}

/**
 * The selected feature's card lines, from the descriptor's `fields`: each
 * `{key, label, format?}` becomes `Label: value` when the feature has it.
 * `key: '@time'` reads the feature's own time. A field's `also` lists
 * companion values that share its line (`Waves: 2 m · 9 s · from SW 225°`),
 * which keeps a card short enough to fit between the HUD's keep-clear zones.
 */
export function featureDetailLines(descriptor, feature, helpers = {}) {
  const translate =
    typeof helpers.t === 'function' ? helpers.t : (text) => text;
  const lines = [];
  const cap = descriptor.maxCardLines ?? 9;
  for (const field of descriptor.fields || []) {
    const raw =
      field.key === '@time' ? feature.time : feature.props?.[field.key];
    let shown = formatFieldValue(raw, field.format, helpers);
    if (!shown) continue;
    for (const extra of field.also || []) {
      const more = formatFieldValue(
        feature.props?.[extra.key],
        extra.format,
        helpers,
      );
      if (!more) continue;
      shown += extra.label
        ? ` · ${translate(extra.label)} ${more}`
        : ` · ${more}`;
    }
    const entry = field.label
      ? `${translate(field.label)}: ${shown}`
      : String(shown);
    // The last field to fit takes the lines left and says if it was cut.
    const room = Math.min(CARD_LINES_PER_FIELD, cap - lines.length);
    if (room < 1) break;
    lines.push(...wrapCardLine(entry, CARD_LINE_CHARS, room));
  }
  const where = `${feature.lat.toFixed(4)}, ${feature.lon.toFixed(4)}`;
  // A layer that merges several feeds names the one this feature came from.
  const source =
    descriptor.sourceNames?.[feature.dataset] ?? descriptor.source ?? '';
  lines.push(source ? `${source} · ${where}` : where);
  return lines;
}

/**
 * JSON-safe analyst record for one sea feature (the analyst query engine
 * seam). Missing values are null, never undefined.
 */
export function mapMarineAnalystRecord(descriptor, feature) {
  return {
    id: feature.id,
    layer: descriptor.id,
    kind: feature.kind,
    name: feature.name ?? null,
    lat: feature.lat,
    lon: feature.lon,
    timeMs: Number.isFinite(feature.time) ? feature.time : null,
    ...Object.fromEntries(
      (descriptor.fields || [])
        .flatMap((field) => [field, ...(field.also || [])])
        .filter((field) => field.key !== '@time')
        .map((field) => [field.key, feature.props?.[field.key] ?? null]),
    ),
  };
}
