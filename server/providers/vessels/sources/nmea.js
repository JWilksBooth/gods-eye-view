/**
 * AIS over NMEA 0183: a decoder for the `!AIVDM` / `!AIVDO` sentences an AIS
 * receiver prints, and a source that reads them from TCP or UDP.
 *
 * The decoder is pure and exported on its own (`parseAisSentence`,
 * `AisAssembler`, `decodeAisBits`, `decodeAisSentence`). It reads the vessel
 * messages the map draws: position reports 1, 2, 3, 18, 19 and 27, and static
 * data 5 and 24. Bit offsets follow ITU-R M.1371; every "not available" code
 * comes out as null (or '' for text) so no consumer mistakes one for a
 * reading.
 *
 * The source starts nothing unless the operator lists endpoints in
 * `AIS_NMEA_SOURCES`: `tcp://host:port` is dialled (and redialled with a
 * backoff), `udp://address:port` is listened on.
 */
import dgram from 'node:dgram';
import net from 'node:net';
import { ingestVesselReport } from '../ais-store.js';
import {
  createSourceHealth,
  failureText,
  noteSourceFailure,
  noteSourceStart,
  noteSourceSuccess,
  sourceStatus,
  systemTimers,
} from './common.js';

const NMEA_LABEL = 'NMEA receiver';
/** A receiver in a quiet anchorage can go this long between sentences. */
const NMEA_STALE_MS = 180_000;
const NMEA_RECONNECT_MS = Object.freeze([5_000, 15_000, 60_000, 300_000]);
/**
 * An endpoint silent this long is reported. A TCP feed is also redialled: a
 * half-open socket never errors. A UDP listener can only keep listening.
 */
const NMEA_SILENCE_MS = 300_000;
/** No AIS sentence is longer than 82 characters; a TAG block adds a little. */
const NMEA_LINE_MAX = 512;
const NMEA_DATAGRAM_LINES_MAX = 64;
const NMEA_HEARD_MAX = 20_000;
/** Multi-sentence messages kept waiting for their next part. */
const ASSEMBLER_PENDING_MAX = 32;

// ---------------------------------------------------------------------------
// Sentence layer
// ---------------------------------------------------------------------------

/** XOR of the characters between a sentence's lead-in and `*`, as two hex digits. */
export function nmeaChecksum(body) {
  let sum = 0;
  for (let index = 0; index < body.length; index += 1)
    sum ^= body.charCodeAt(index);
  return sum.toString(16).toUpperCase().padStart(2, '0');
}

/**
 * `c:` in a TAG block is Unix time: seconds by the standard, milliseconds from
 * some receivers. Anything from 1e11 up can only be milliseconds.
 */
function tagTimeMs(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return null;
  return number >= 1e11 ? number : number * 1000;
}

/**
 * `g:` in a TAG block is `number-total-id`: this sentence's place among the
 * sentences sent together under that id. Null when it is not that.
 */
function tagGroup(value) {
  const match = /^(\d{1,2})-(\d{1,2})-(\w{1,20})$/.exec(value || '');
  if (!match) return null;
  const number = Number(match[1]);
  const total = Number(match[2]);
  return number >= 1 && number <= total
    ? { number, total, id: match[3] }
    : null;
}

/** What a sentence without a TAG block, or with a damaged one, is known by. */
const NO_TAG = Object.freeze({ source: '', timeMs: null, group: null });

/**
 * The source, time and group a TAG block
 * (`\g:1-2-34,s:station,c:1700000000*hh\`) names. A block that fails its own
 * checksum is ignored, not trusted; the sentence after it carries a checksum
 * of its own and is still read.
 */
function parseTagBlock(block) {
  const star = block.lastIndexOf('*');
  const body = star < 0 ? block : block.slice(0, star);
  if (star >= 0 && nmeaChecksum(body) !== block.slice(star + 1).toUpperCase())
    return NO_TAG;
  const fields = {};
  for (const part of body.split(',')) {
    const colon = part.indexOf(':');
    if (colon > 0) fields[part.slice(0, colon)] = part.slice(colon + 1);
  }
  return {
    source: fields.s || '',
    timeMs: tagTimeMs(fields.c),
    group: tagGroup(fields.g),
  };
}

/**
 * Parse one line into an AIS sentence, or null when it is not one: another
 * NMEA sentence, a malformed line, or a checksum that does not match.
 * @param {string} line
 * @returns {{talker: string, own: boolean, total: number, number: number,
 *   sequence: string, channel: string, payload: string, fillBits: number,
 *   source: string, timeMs: number|null,
 *   group: {number: number, total: number, id: string}|null}|null} `own`
 *   marks `VDO`, the receiver's own transponder; `source`, `timeMs` and
 *   `group` come from a TAG block.
 */
export function parseAisSentence(line) {
  let rest = String(line ?? '').trim();
  let tag = NO_TAG;
  if (rest.startsWith('\\')) {
    const end = rest.indexOf('\\', 1);
    if (end < 0) return null;
    tag = parseTagBlock(rest.slice(1, end));
    rest = rest.slice(end + 1);
  }
  const star = rest.lastIndexOf('*');
  if (rest[0] !== '!' || star < 0) return null;
  const body = rest.slice(1, star);
  if (nmeaChecksum(body) !== rest.slice(star + 1).toUpperCase()) return null;
  const fields = body.split(',');
  if (fields.length !== 7 || !/^[A-Z0-9]{2}VD[MO]$/.test(fields[0]))
    return null;
  const total = Number(fields[1]);
  const number = Number(fields[2]);
  if (!/^[1-9]$/.test(fields[1]) || !/^[1-9]$/.test(fields[2])) return null;
  if (number > total) return null;
  // The payload alphabet: ASCII 48 to 87 and 96 to 119, six bits each.
  if (!/^[0-W`-w]+$/.test(fields[5]) || !/^[0-5]?$/.test(fields[6]))
    return null;
  return {
    talker: fields[0].slice(0, 2),
    own: fields[0].endsWith('O'),
    total,
    number,
    sequence: fields[3],
    channel: fields[4],
    payload: fields[5],
    fillBits: Number(fields[6]) || 0,
    source: tag.source,
    timeMs: tag.timeMs,
    group: tag.group,
  };
}

/** A payload's bits, one per element: each character carries six. */
function payloadBits(payload, fillBits) {
  const bits = new Uint8Array(payload.length * 6);
  for (let index = 0; index < payload.length; index += 1) {
    let value = payload.charCodeAt(index) - 48;
    if (value > 40) value -= 8;
    for (let bit = 0; bit < 6; bit += 1)
      bits[index * 6 + bit] = (value >> (5 - bit)) & 1;
  }
  return bits.subarray(0, Math.max(0, bits.length - fillBits));
}

/**
 * Joins the sentences of a multi-sentence message (a type 5 takes two).
 *
 * Parts are matched on talker, channel and sequence number, plus the TAG
 * block's source and the caller's `origin`: two stations relayed down one
 * connection reuse the same sequence numbers, and without the source their
 * halves would be stitched into one corrupt message. A part that arrives out
 * of order drops its message; AIS repeats static data every six minutes.
 *
 * Sentences sent as a TAG block group name their source and time once, on the
 * group's first sentence, so that one is remembered for the later ones.
 */
export class AisAssembler {
  #pending = new Map();
  /** @type {Map<string, {source: string, timeMs: number|null, total: number}>} */
  #groups = new Map();
  #maxPending;

  constructor({ maxPending = ASSEMBLER_PENDING_MAX } = {}) {
    this.#maxPending = maxPending;
  }

  /** How many messages are waiting for a later part. */
  get pending() {
    return this.#pending.size;
  }

  /**
   * Take one parsed sentence.
   * @param {NonNullable<ReturnType<typeof parseAisSentence>>} sentence
   * @param {string} [origin] Who sent it, when one socket hears several senders.
   * @returns {{bits: Uint8Array, timeMs: number|null}|null} The message once
   *   it is complete, with the time its TAG block or its group's gives.
   */
  push(sentence, origin = '') {
    const { source, timeMs } = this.#tagOf(sentence, origin);
    if (sentence.total === 1)
      return { bits: payloadBits(sentence.payload, sentence.fillBits), timeMs };
    const key = [
      origin,
      source,
      sentence.talker,
      sentence.channel,
      sentence.sequence,
    ].join('|');
    if (sentence.number === 1) {
      // Re-inserting keeps the map ordered oldest first for the cap below.
      this.#pending.delete(key);
      this.#pending.set(key, {
        total: sentence.total,
        next: 2,
        payload: sentence.payload,
      });
      if (this.#pending.size > this.#maxPending)
        this.#pending.delete(this.#pending.keys().next().value);
      return null;
    }
    const held = this.#pending.get(key);
    if (
      !held ||
      held.next !== sentence.number ||
      held.total !== sentence.total
    ) {
      this.#pending.delete(key);
      return null;
    }
    held.payload += sentence.payload;
    held.next += 1;
    if (sentence.number < sentence.total) return null;
    this.#pending.delete(key);
    return { bits: payloadBits(held.payload, sentence.fillBits), timeMs };
  }

  /**
   * The source and time of a sentence: what its own TAG block says, else what
   * the first sentence of its group said. Every sender numbers its groups by
   * itself, so they are kept apart by `origin`, and a later sentence that
   * names another source than the group's first is not of that group.
   */
  #tagOf({ source, timeMs, group }, origin) {
    const own = { source, timeMs };
    if (!group) return own;
    const key = `${origin}|${group.id}`;
    if (group.number === 1) {
      // A new group takes over its id, and the oldest unfinished one makes
      // room: a group can end in a sentence that is not AIS, so is never
      // handed in here.
      this.#groups.delete(key);
      if (group.total > 1)
        this.#groups.set(key, { ...own, total: group.total });
      if (this.#groups.size > this.#maxPending)
        this.#groups.delete(this.#groups.keys().next().value);
      return own;
    }
    const first = this.#groups.get(key);
    if (!first || first.total !== group.total) return own;
    if (source && source !== first.source) return own;
    if (group.number === group.total) this.#groups.delete(key);
    return { source: first.source, timeMs: timeMs ?? first.timeMs };
  }
}

// ---------------------------------------------------------------------------
// Message layer
// ---------------------------------------------------------------------------

/** Bits past the end read as zero: a type 5 often arrives a few bits short. */
function uint(bits, start, length) {
  let value = 0;
  for (let index = 0; index < length; index += 1)
    value = value * 2 + (bits[start + index] || 0);
  return value;
}

function sint(bits, start, length) {
  const value = uint(bits, start, length);
  return bits[start] ? value - 2 ** length : value;
}

/**
 * Six-bit text: 0 to 31 are `@` to `_`, 32 to 63 are space to `?`. `@` ends
 * the text and trailing spaces are padding.
 */
function text(bits, start, length) {
  let out = '';
  for (let index = 0; index + 6 <= length; index += 6) {
    const value = uint(bits, start + index, 6);
    if (value === 0) break;
    out += String.fromCharCode(value < 32 ? value + 64 : value);
  }
  return out.trim();
}

/** Degrees from 1/10000 minute; 181 (longitude) and 91 (latitude) mean unknown. */
function degrees(bits, start, length, limit, unitsPerDegree) {
  const value = sint(bits, start, length) / unitsPerDegree;
  return Math.abs(value) <= limit ? value : null;
}

/** Knots from 1/10 knot; 1023 means unknown, 1022 means 102.2 or more. */
function speedTenths(bits, start) {
  const value = uint(bits, start, 10);
  return value === 1023 ? null : value / 10;
}

/** Degrees from 1/10 degree; 3600 means unknown. */
function courseTenths(bits, start) {
  const value = uint(bits, start, 12);
  return value >= 3600 ? null : value / 10;
}

/** Whole degrees; 511 means unknown. */
function heading(bits, start) {
  const value = uint(bits, start, 9);
  return value >= 360 ? null : value;
}

/** A fix, or null when the message carries no usable position. */
function fix(lat, lon, rest) {
  return lat === null || lon === null ? null : { lat, lon, ...rest };
}

/**
 * Length and beam from the distances to bow, stern, port and starboard. A
 * zero sum means the size was never entered.
 */
function dimensions(bits, start) {
  const length = uint(bits, start, 9) + uint(bits, start + 9, 9);
  const beam = uint(bits, start + 18, 6) + uint(bits, start + 24, 6);
  return { length: length || null, beam: beam || null };
}

/**
 * An arrival time as 'MM-DD HH:MM' UTC, or '' when any part is unset (month
 * 0, day 0, hour 24, minute 60): half an arrival time is not one.
 */
function etaText(month, day, hour, minute) {
  if (month < 1 || month > 12 || day < 1 || day > 31) return '';
  if (hour > 23 || minute > 59) return '';
  const two = (value) => String(value).padStart(2, '0');
  return `${two(month)}-${two(day)} ${two(hour)}:${two(minute)}`;
}

/** Types 1, 2 and 3: the Class A position report. */
function classAPosition(bits) {
  const status = uint(bits, 38, 4);
  return fix(
    degrees(bits, 89, 27, 90, 600_000),
    degrees(bits, 61, 28, 180, 600_000),
    {
      speed: speedTenths(bits, 50),
      course: courseTenths(bits, 116),
      heading: heading(bits, 128),
      navStatus: status === 15 ? null : status,
      aisClass: 'A',
    },
  );
}

/** Types 18 and 19: the Class B position report, which has no status. */
function classBPosition(bits) {
  return fix(
    degrees(bits, 85, 27, 90, 600_000),
    degrees(bits, 57, 28, 180, 600_000),
    {
      speed: speedTenths(bits, 46),
      course: courseTenths(bits, 112),
      heading: heading(bits, 124),
      navStatus: null,
      aisClass: 'B',
    },
  );
}

/**
 * Type 27: the long-range broadcast a satellite hears. Its fields are
 * coarser: position in 1/10 minute, whole knots (63 unknown), whole degrees
 * (511 unknown), and no heading.
 */
function longRangePosition(bits) {
  const status = uint(bits, 40, 4);
  const speed = uint(bits, 79, 6);
  const course = uint(bits, 85, 9);
  return fix(degrees(bits, 62, 17, 90, 600), degrees(bits, 44, 18, 180, 600), {
    speed: speed === 63 ? null : speed,
    course: course >= 360 ? null : course,
    heading: null,
    navStatus: status === 15 ? null : status,
    aisClass: 'A',
  });
}

/** Type 5: Class A static and voyage data. */
function classAStatic(bits) {
  const draught = uint(bits, 294, 8);
  return {
    imo: uint(bits, 40, 30) || null,
    callsign: text(bits, 70, 42),
    name: text(bits, 112, 120),
    type: uint(bits, 232, 8) || null,
    ...dimensions(bits, 240),
    eta: etaText(
      uint(bits, 274, 4),
      uint(bits, 278, 5),
      uint(bits, 283, 5),
      uint(bits, 288, 6),
    ),
    draught: draught ? draught / 10 : null,
    destination: text(bits, 302, 120),
  };
}

/**
 * Type 24: Class B static data, sent as two separate messages. Part A is the
 * name; part B the type, call sign and size. An auxiliary craft (MMSI
 * 98xxxxxxx) puts its mother ship's MMSI where the size would be.
 */
function classBStatic(bits, mmsi) {
  const part = uint(bits, 38, 2);
  if (part === 0 && bits.length >= 160) return { name: text(bits, 40, 120) };
  if (part !== 1 || bits.length < 162) return null;
  return {
    type: uint(bits, 40, 8) || null,
    callsign: text(bits, 90, 42),
    ...(Math.floor(mmsi / 1e7) === 98 ? {} : dimensions(bits, 132)),
  };
}

/**
 * Decode a complete message's bits.
 *
 * A message shorter than its position fields is refused: reading the missing
 * bits as zero would place the vessel at 0°, 0°.
 * @param {Uint8Array} bits One bit per element.
 * @returns {{type: number, mmsi: number,
 *   position: {lat: number, lon: number, speed: number|null,
 *     course: number|null, heading: number|null, navStatus: number|null,
 *     aisClass: 'A'|'B'}|null,
 *   static: object|null}|null} Null for a type this decoder leaves alone.
 *   Units are the store's: knots, degrees, metres, `eta` as 'MM-DD HH:MM'.
 */
export function decodeAisBits(bits) {
  const type = uint(bits, 0, 6);
  const mmsi = uint(bits, 8, 30);
  if (!mmsi) return null;
  const message = (position, staticData) => ({
    type,
    mmsi,
    position,
    static: staticData,
  });
  switch (type) {
    case 1:
    case 2:
    case 3:
      return bits.length >= 168 ? message(classAPosition(bits), null) : null;
    case 5:
      return bits.length >= 240 ? message(null, classAStatic(bits)) : null;
    case 18:
      return bits.length >= 168 ? message(classBPosition(bits), null) : null;
    case 19:
      return bits.length >= 301
        ? message(classBPosition(bits), {
            name: text(bits, 143, 120),
            type: uint(bits, 263, 8) || null,
            ...dimensions(bits, 271),
          })
        : null;
    case 24: {
      const staticData = classBStatic(bits, mmsi);
      return staticData ? message(null, staticData) : null;
    }
    case 27:
      return bits.length >= 94 ? message(longRangePosition(bits), null) : null;
    default:
      return null;
  }
}

/**
 * Decode one line of NMEA.
 *
 * Pass an `AisAssembler` to read multi-sentence messages; without one only
 * single-sentence messages decode.
 * @param {string} line
 * @param {AisAssembler|null} [assembler]
 * @param {string} [origin] See `AisAssembler.push`.
 * @returns {(NonNullable<ReturnType<typeof decodeAisBits>> &
 *   {own: boolean, timeMs: number|null})|null} Null for a line that is not
 *   AIS, fails its checksum, is an earlier part of a longer message, or
 *   carries a type this decoder leaves alone.
 */
export function decodeAisSentence(line, assembler = null, origin = '') {
  const sentence = parseAisSentence(line);
  if (!sentence) return null;
  // A new assembler has no earlier parts, so it completes only a message
  // that is one sentence long.
  const complete = (assembler ?? new AisAssembler()).push(sentence, origin);
  const message = complete ? decodeAisBits(complete.bits) : null;
  return message
    ? { ...message, own: sentence.own, timeMs: complete.timeMs }
    : null;
}

/**
 * A decoded message as the store's `ingestVesselReport` takes it.
 * @param {NonNullable<ReturnType<typeof decodeAisBits>>} message
 * @param {string} source The label kept on the live row.
 * @param {number} timeMs The fix time: a TAG block's, else when it arrived.
 */
export function aisVesselReport(message, source, timeMs) {
  return {
    mmsi: message.mmsi,
    source,
    ...(message.position ? { position: { ...message.position, timeMs } } : {}),
    ...(message.static ? { static: message.static } : {}),
  };
}

// ---------------------------------------------------------------------------
// Listener
// ---------------------------------------------------------------------------

/**
 * Read `AIS_NMEA_SOURCES`: a comma list of `tcp://host:port` (dialled) and
 * `udp://address:port` (listened on). Entries that are neither are returned
 * in `invalid` so the status line can name them instead of dropping them.
 * @param {string|undefined|null} value
 * @returns {{endpoints: Array<{protocol: 'tcp'|'udp', host: string, port: number, name: string}>, invalid: string[]}}
 */
export function parseNmeaEndpoints(value) {
  const endpoints = [];
  const invalid = [];
  for (const entry of String(value ?? '').split(',')) {
    const textValue = entry.trim();
    if (!textValue) continue;
    let url = null;
    try {
      url = new URL(textValue);
    } catch {
      /* reported below */
    }
    const protocol = url?.protocol.slice(0, -1);
    const port = Number(url?.port);
    const host = String(url?.hostname || '').replace(/^\[|\]$/g, '');
    const plain =
      url && !url.username && !url.password && !url.search && !url.hash;
    if (
      !plain ||
      (protocol !== 'tcp' && protocol !== 'udp') ||
      !host ||
      !Number.isInteger(port) ||
      port < 1 ||
      !['', '/'].includes(url.pathname)
    ) {
      invalid.push(textValue.slice(0, 80));
      continue;
    }
    endpoints.push({ protocol, host, port, name: `${protocol}://${url.host}` });
  }
  return { endpoints, invalid };
}

/** Split text into whole lines and hand each on; returns the unfinished rest. */
function takeLines(buffered, onLine) {
  const lines = buffered.split(/\r?\n/);
  const rest = lines.pop();
  for (const line of lines) if (line) onLine(line);
  // An endless line is not NMEA; holding on to it would only grow.
  return rest.length > NMEA_LINE_MAX ? '' : rest;
}

/**
 * The NMEA source: one link per configured endpoint, each with its own
 * assembler so two receivers' multi-sentence messages never mix.
 * @param {{endpoints?: ReturnType<typeof parseNmeaEndpoints>['endpoints'],
 *   invalid?: string[], ingest?: (report: object) => boolean,
 *   now?: () => number, timers?: typeof systemTimers,
 *   netImpl?: {connect: Function}, dgramImpl?: {createSocket: Function}}} [options]
 */
export function createNmeaSource({
  endpoints = [],
  invalid = [],
  ingest = ingestVesselReport,
  now = () => Date.now(),
  timers = systemTimers,
  netImpl = net,
  dgramImpl = dgram,
} = {}) {
  const source = {
    id: 'nmea',
    label: NMEA_LABEL,
    // The operator's own receiver needs no credit; a third party's feed read
    // this way keeps whatever credit its publisher asks for.
    attribution: '',
  };
  const health = createSourceHealth(NMEA_STALE_MS);
  const counters = { sentences: 0, invalid: 0 };
  /** @type {Map<number, number>} mmsi -> when it was last heard */
  const heard = new Map();
  let links = [];

  /** Vessels heard within the stale window. */
  function heardCount(nowMs) {
    let count = 0;
    for (const [mmsi, at] of heard) {
      if (nowMs - at > NMEA_STALE_MS) heard.delete(mmsi);
      else count += 1;
    }
    return count;
  }

  function onLine(line, assembler, origin) {
    const sentence =
      line.length <= NMEA_LINE_MAX ? parseAisSentence(line) : null;
    if (!sentence) {
      // Other NMEA talkers share the wire; only a damaged AIS line counts.
      if (/VD[MO],/.test(line)) counters.invalid += 1;
      return;
    }
    counters.sentences += 1;
    const complete = assembler.push(sentence, origin);
    const message = complete ? decodeAisBits(complete.bits) : null;
    if (!message) return;
    const nowMs = now();
    if (!ingest(aisVesselReport(message, NMEA_LABEL, complete.timeMs ?? nowMs)))
      return;
    if (heard.size >= NMEA_HEARD_MAX) heardCount(nowMs);
    if (heard.has(message.mmsi) || heard.size < NMEA_HEARD_MAX)
      heard.set(message.mmsi, nowMs);
    noteSourceSuccess(health, nowMs);
  }

  /** One endpoint's connection: open, read, and reopen after a failure. */
  function createLink(endpoint) {
    const assembler = new AisAssembler();
    const link = { name: endpoint.name, error: null, stopped: false };
    let socket = null;
    let retryTimer = null;
    let silenceTimer = null;
    let attempts = 0;

    function clearSilenceWatch() {
      if (silenceTimer !== null) timers.clearTimeout(silenceTimer);
      silenceTimer = null;
    }

    /**
     * (Re)start the wait for a UDP sender. A listener cannot tell a quiet
     * sender from one that was never pointed here, so after long enough with
     * nothing heard the status line says so, and listening carries on.
     */
    function watchSilence() {
      clearSilenceWatch();
      silenceTimer = timers.setTimeout(() => {
        silenceTimer = null;
        link.error = `${endpoint.name}: no data received`;
        // Nothing is retried here, so another link's pending redial stays
        // the next attempt on record.
        noteSourceFailure(health, link.error, health.nextAttemptAt);
      }, NMEA_SILENCE_MS);
      silenceTimer?.unref?.();
    }

    function retry(error) {
      if (link.stopped || retryTimer !== null) return;
      const delayMs =
        NMEA_RECONNECT_MS[Math.min(attempts, NMEA_RECONNECT_MS.length - 1)];
      attempts += 1;
      link.error = `${endpoint.name}: ${failureText(error)}`;
      noteSourceFailure(health, link.error, now() + delayMs);
      retryTimer = timers.setTimeout(() => {
        retryTimer = null;
        open();
      }, delayMs);
      retryTimer?.unref?.();
    }

    function openTcp() {
      let buffered = '';
      const tcp = netImpl.connect({ host: endpoint.host, port: endpoint.port });
      socket = tcp;
      tcp.setEncoding?.('latin1');
      tcp.setKeepAlive?.(true, 30_000);
      tcp.setTimeout?.(NMEA_SILENCE_MS);
      tcp.on('connect', () => {
        link.error = null;
      });
      tcp.on('data', (chunk) => {
        attempts = 0;
        buffered = takeLines(buffered + chunk, (line) =>
          onLine(line, assembler, ''),
        );
      });
      tcp.on('timeout', () => tcp.destroy(new Error('no data received')));
      // 'close' always follows 'error'; remembering the error here lets the
      // one retry below say why.
      let failure = null;
      tcp.on('error', (error) => {
        failure = error;
      });
      tcp.on('close', () => {
        if (socket === tcp) socket = null;
        retry(failure || new Error('connection closed'));
      });
    }

    function openUdp() {
      const udp = dgramImpl.createSocket({
        type: endpoint.host.includes(':') ? 'udp6' : 'udp4',
        reuseAddr: true,
      });
      socket = udp;
      udp.on('listening', () => {
        attempts = 0;
        link.error = null;
        watchSilence();
      });
      udp.on('message', (message, remote) => {
        link.error = null;
        watchSilence();
        const lines = message
          .toString('latin1')
          .split(/\r?\n/)
          .slice(0, NMEA_DATAGRAM_LINES_MAX);
        for (const line of lines)
          if (line) onLine(line, assembler, remote?.address || '');
      });
      udp.on('error', (error) => {
        if (socket === udp) socket = null;
        clearSilenceWatch();
        try {
          udp.close();
        } catch {
          /* already closed */
        }
        retry(error);
      });
      udp.bind(endpoint.port, endpoint.host);
    }

    function open() {
      if (link.stopped) return;
      try {
        if (endpoint.protocol === 'tcp') openTcp();
        else openUdp();
      } catch (error) {
        retry(error);
      }
    }

    link.open = open;
    link.close = () => {
      link.stopped = true;
      if (retryTimer !== null) timers.clearTimeout(retryTimer);
      retryTimer = null;
      clearSilenceWatch();
      const held = socket;
      socket = null;
      try {
        if (endpoint.protocol === 'tcp') held?.destroy();
        else held?.close();
      } catch {
        /* already closed */
      }
    };
    return link;
  }

  return {
    ...source,
    start() {
      if (health.started) return;
      noteSourceStart(health);
      links = endpoints.map(createLink);
      for (const link of links) link.open();
    },
    stop() {
      health.started = false;
      for (const link of links) link.close();
      links = [];
    },
    status() {
      const nowMs = now();
      const count = heardCount(nowMs);
      const problems = [
        ...links.map((link) => link.error).filter(Boolean),
        ...invalid.map((entry) => `${entry}: not a tcp:// or udp:// endpoint`),
      ];
      // Waiting for a first sentence is not a failure. A link in trouble,
      // nothing to open, or a receiver that spoke and went quiet is.
      const attempted =
        problems.length > 0 || links.length === 0 || health.lastAt !== null;
      const status = sourceStatus(
        source,
        { ...health, count, attempted },
        nowMs,
        { ...counters },
      );
      return { ...status, error: problems.join('; ') || null };
    },
  };
}
