import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

import {
  AisAssembler,
  aisVesselReport,
  createNmeaSource,
  decodeAisBits,
  decodeAisSentence,
  nmeaChecksum,
  parseAisSentence,
  parseNmeaEndpoints,
} from './nmea.js';
import { manualTimers } from './testing.mjs';

const NOW = Date.parse('2026-12-18T12:00:00Z');

// Sentences heard off the air in the Oslofjord, with the values a reference
// decoder gave for them.
const TYPE_1 = '!AIVDM,1,1,,B,13nR8j001M0hmJDR@qR8KVc`0<1t,0*50';
const TYPE_1_NO_MOTION = '!AIVDM,1,1,,A,13m@`i0P?w0gtBNQqfe>4?wV0000,0*30';
const TYPE_1_NO_STATUS = '!AIVDM,1,1,,A,13o0vkgP000hnJbR@Awf4?vH0000,0*38';
const TYPE_3 = '!AIVDM,1,1,,A,33n@Kv50000i77hRAuipqPe`0Dlb,0*20';
const TYPE_5 = [
  '!AIVDM,2,1,5,A,53o0BP`2GB50hLhr220u<htH`u8B0V222222220t1hE635s0:5SSklk8,0*63',
  '!AIVDM,2,2,5,A,888888888888880,2*21',
];
const TYPE_5_NO_ETA = [
  '!AIVDM,2,1,8,B,53n@Kv42@bwLh<@f22118Tq<Dr2222222222220t38I6640Ht7klk3sC,0*17',
  '!AIVDM,2,2,8,B,QDki11CcClk3p80,2*27',
];
const TYPE_18 = '!AIVDM,1,1,,A,B3m6OAP008<?pc8TOEigOwP5oP06,0*76';
const TYPE_18_NO_COURSE = '!AIVDM,1,1,,A,B3mo=oP01@<?FS`TOh7Q3wm1jE1J,0*39';
const TYPE_24_A = '!AIVDM,1,1,,A,H3nHpw0l58Tp400000000000000,2*3F';
// Published reference sentences for the types the capture did not include.
const TYPE_1_WEST = '!AIVDM,1,1,,B,177KQJ5000G?tO`K>RA1wUbN0TKH,0*5C';
const TYPE_19 =
  '!AIVDM,1,1,,B,C5N3SRgPEnJGEBT>NhWAwwo862PaLELTBJ:V00000000S0D:R220,0*0B';
const TYPE_24_B = '!AIVDM,1,1,,A,H42O55lti4hhhilD3nink000?050,0*40';
const TYPE_27 = '!AIVDM,1,1,,B,KC5E2b@U19PFdLbMuc5=ROv62<7m,0*16';
// A coastal network's relay format: a TAG block naming the station and time.
const TAGGED =
  '\\s:2573010,c:1787234980*03\\!BSVDM,1,1,,B,13noH:00000H@P@RSPEakGK@0D33,0*43';
const TAGGED_TYPE_5 = [
  '\\s:2573305,c:1787234981*05\\!BSVDM,2,1,9,A,53mT:f`0@cRG=THr221;21H4pMD58B222222221J88C97<0HtA`888888888,0*0F',
  '\\s:2573305,c:1787234981*05\\!BSVDM,2,2,9,A,88888888880,2*34',
];

const near = (actual, expected, tolerance = 1e-6) =>
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${actual} is not within ${tolerance} of ${expected}`,
  );

/** A sentence behind a TAG block that holds `fields`. */
const tagged = (fields, sentence) =>
  `\\${fields}*${nmeaChecksum(fields)}\\${sentence}`;
/** The same two halves without their TAG blocks: R0 VANGUARD, 257493690. */
const VANGUARD = TAGGED_TYPE_5.map((line) => line.slice(line.indexOf('!')));
/** Another ship's two halves, under the same talker, channel and sequence. */
const PRINSEN = TYPE_5_NO_ETA.map((line) => {
  const body = line
    .slice(1, line.lastIndexOf('*'))
    .replace(/^AIVDM,2,(\d),8,B/, 'BSVDM,2,$1,9,A');
  return `!${body}*${nmeaChecksum(body)}`;
});

/** Pack `[value, bitLength]` fields into a single-sentence AIVDM line. */
function encode(fields) {
  const bits = [];
  for (const [value, length] of fields) {
    const unsigned = value < 0 ? value + 2 ** length : value;
    for (let bit = length - 1; bit >= 0; bit -= 1)
      bits.push(Math.floor(unsigned / 2 ** bit) % 2);
  }
  const fillBits = (6 - (bits.length % 6)) % 6;
  bits.push(...new Array(fillBits).fill(0));
  let payload = '';
  for (let index = 0; index < bits.length; index += 6) {
    const value = bits
      .slice(index, index + 6)
      .reduce((sum, bit) => sum * 2 + bit, 0);
    payload += String.fromCharCode(value < 40 ? value + 48 : value + 56);
  }
  const body = `AIVDM,1,1,,A,${payload},${fillBits}`;
  return `!${body}*${nmeaChecksum(body)}`;
}

/** Six-bit text fields, padded with `@` to `chars` characters. */
function sixBit(text, chars) {
  return [...text.padEnd(chars, '@')].map((char) => {
    const code = char.charCodeAt(0);
    return [code >= 64 ? code - 64 : code, 6];
  });
}

/** A Class A position report (type 1, 2 or 3) with the given field values. */
function classAReport({
  type = 1,
  mmsi = 257000001,
  status = 0,
  sog = 123,
  lon,
  lat,
  cog = 900,
  heading = 90,
}) {
  return encode([
    [type, 6],
    [0, 2],
    [mmsi, 30],
    [status, 4],
    [-128, 8],
    [sog, 10],
    [1, 1],
    [Math.round(lon * 600_000), 28],
    [Math.round(lat * 600_000), 27],
    [cog, 12],
    [heading, 9],
    [30, 6],
    [0, 2],
    [0, 3],
    [0, 1],
    [0, 19],
  ]);
}

test('the checksum is the XOR of the sentence body', () => {
  assert.equal(nmeaChecksum('AIVDM,2,2,5,A,888888888888880,2'), '21');
  assert.equal(nmeaChecksum(''), '00');
});

test('a sentence parses into its fields', () => {
  assert.deepEqual(parseAisSentence(TYPE_5[0]), {
    talker: 'AI',
    own: false,
    total: 2,
    number: 1,
    sequence: '5',
    channel: 'A',
    payload: '53o0BP`2GB50hLhr220u<htH`u8B0V222222220t1hE635s0:5SSklk8',
    fillBits: 0,
    source: '',
    timeMs: null,
    group: null,
  });
  assert.equal(parseAisSentence(`  ${TYPE_1}\r`).payload.length, 28);
  assert.equal(parseAisSentence(TYPE_24_A).fillBits, 2);

  const body = 'AIVDO,1,1,,,13nR8j001M0hmJDR@qR8KVc`0<1t,0';
  const own = parseAisSentence(`!${body}*${nmeaChecksum(body)}`);
  assert.equal(own.own, true);
  assert.equal(own.channel, '');
});

test('a line that is not a sound AIS sentence is refused', () => {
  const refused = [
    '',
    null,
    '$GPRMC,120000,A,5954.0,N,01043.0,E,0.0,0.0,181226,,*00',
    TYPE_1.replace('*50', '*51'),
    TYPE_1.replace('*50', ''),
    TYPE_1.replace('13nR8j', '13nR8k'),
    TYPE_1.slice(1),
    '\\s:2573010,c:1787234980*03!BSVDM,1,1,,B,13noH:00000H@P@RSPEakGK@0D33,0*43',
  ];
  for (const line of refused)
    assert.equal(parseAisSentence(line), null, String(line));

  // A sound checksum over a broken layout is still refused.
  for (const body of [
    'AIVDM,1,1,,B,13nR8j001M0hmJDR@qR8KVc`0<1t',
    'AIVDM,1,2,,B,13nR8j001M0hmJDR@qR8KVc`0<1t,0',
    'AIVDM,0,1,,B,13nR8j001M0hmJDR@qR8KVc`0<1t,0',
    'AIVDM,1,1,,B,13nR8j001M0hmJDR@qR8KVc`0<1t,6',
    'AIVDM,1,1,,B,13nR8j001M0hm{DR@qR8KVc`0<1t,0',
    'AIVDM,1,1,,B,,0',
    'AIVDX,1,1,,B,13nR8j001M0hmJDR@qR8KVc`0<1t,0',
  ])
    assert.equal(parseAisSentence(`!${body}*${nmeaChecksum(body)}`), null);
});

test('a TAG block gives the station and the time, in seconds or milliseconds', () => {
  const sentence = parseAisSentence(TAGGED);
  assert.equal(sentence.talker, 'BS');
  assert.equal(sentence.source, '2573010');
  assert.equal(sentence.timeMs, 1_787_234_980_000);

  const millis = parseAisSentence(tagged('s:deck,c:1787234980123', TYPE_1));
  assert.equal(millis.source, 'deck');
  assert.equal(millis.timeMs, 1_787_234_980_123);

  // A block that fails its checksum is ignored; the sentence is still read.
  const distrusted = parseAisSentence(TAGGED.replace('*03\\', '*04\\'));
  assert.equal(distrusted.source, '');
  assert.equal(distrusted.timeMs, null);
  assert.equal(distrusted.payload, '13noH:00000H@P@RSPEakGK@0D33');
});

test('a TAG block gives its sentence its place in a group', () => {
  const group = (fields) => parseAisSentence(tagged(fields, TYPE_1)).group;
  assert.deepEqual(group('g:1-2-1746,s:2573305,c:1787234981'), {
    number: 1,
    total: 2,
    id: '1746',
  });
  assert.deepEqual(group('s:2573305,g:2-2-a7'), {
    number: 2,
    total: 2,
    id: 'a7',
  });
  for (const fields of [
    's:2573305',
    'g:',
    'g:1',
    'g:1-2',
    'g:0-2-7',
    'g:3-2-7',
    'g:1-2-',
    'g:one-two-7',
  ])
    assert.equal(group(fields), null, fields);
});

test('types 1 and 3 decode a Class A position', () => {
  const underway = decodeAisSentence(TYPE_1);
  assert.equal(underway.type, 1);
  assert.equal(underway.mmsi, 258509000);
  assert.equal(underway.static, null);
  assert.equal(underway.own, false);
  assert.equal(underway.timeMs, null);
  near(underway.position.lat, 59.88076);
  near(underway.position.lon, 10.66807);
  assert.equal(underway.position.speed, 9.3);
  assert.equal(underway.position.course, 215.8);
  assert.equal(underway.position.heading, 213);
  assert.equal(underway.position.navStatus, 0);
  assert.equal(underway.position.aisClass, 'A');

  const moored = decodeAisSentence(TYPE_3);
  assert.equal(moored.type, 3);
  assert.equal(moored.mmsi, 258219000);
  near(moored.position.lat, 59.90987833333334);
  near(moored.position.lon, 10.72852);
  assert.equal(moored.position.speed, 0);
  assert.equal(moored.position.course, 227.8);
  assert.equal(moored.position.heading, 22);
  assert.equal(moored.position.navStatus, 5);
});

test('type 2 shares the Class A layout', () => {
  const message = decodeAisSentence(
    classAReport({ type: 2, lon: 103.841035, lat: 1.257077, status: 1 }),
  );
  assert.equal(message.type, 2);
  assert.equal(message.mmsi, 257000001);
  near(message.position.lat, 1.257077);
  near(message.position.lon, 103.841035);
  assert.equal(message.position.speed, 12.3);
  assert.equal(message.position.course, 90);
  assert.equal(message.position.heading, 90);
  assert.equal(message.position.navStatus, 1);
  assert.equal(message.position.aisClass, 'A');
});

test('west and south positions keep their sign', () => {
  const west = decodeAisSentence(TYPE_1_WEST);
  assert.equal(west.mmsi, 477553000);
  near(west.position.lat, 47.5828333);
  near(west.position.lon, -122.3458333);

  const south = decodeAisSentence(
    classAReport({ lon: -43.1729, lat: -22.9068 }),
  );
  near(south.position.lat, -22.9068);
  near(south.position.lon, -43.1729);
});

test('"not available" codes decode as null, never as a reading', () => {
  // Speed 102.3, course 360 and heading 511 on a real report.
  const drifting = decodeAisSentence(TYPE_1_NO_MOTION).position;
  near(drifting.lat, 59.24808666666667);
  near(drifting.lon, 10.473091666666667);
  assert.equal(drifting.speed, null);
  assert.equal(drifting.course, null);
  assert.equal(drifting.heading, null);
  assert.equal(drifting.navStatus, 0);

  // Navigation status 15 is "not defined".
  const undefinedStatus = decodeAisSentence(TYPE_1_NO_STATUS).position;
  assert.equal(undefinedStatus.navStatus, null);
  assert.equal(undefinedStatus.speed, 0);

  // Latitude 91 and longitude 181 mean there is no position at all.
  const noFix = decodeAisSentence(classAReport({ lon: 181, lat: 91 }));
  assert.equal(noFix.mmsi, 257000001);
  assert.equal(noFix.position, null);
  assert.equal(
    decodeAisSentence(classAReport({ lon: 181, lat: 10 })).position,
    null,
  );
  assert.equal(
    decodeAisSentence(classAReport({ lon: 10, lat: 91 })).position,
    null,
  );

  // The highest real speed is 102.2 knots; one unit above is the code.
  const fast = decodeAisSentence(classAReport({ lon: 1, lat: 1, sog: 1022 }));
  assert.equal(fast.position.speed, 102.2);
});

test('type 5 joins two sentences into static and voyage data', () => {
  const assembler = new AisAssembler();
  assert.equal(decodeAisSentence(TYPE_5[0], assembler), null);
  assert.equal(assembler.pending, 1);
  const message = decodeAisSentence(TYPE_5[1], assembler);
  assert.equal(assembler.pending, 0);

  assert.equal(message.type, 5);
  assert.equal(message.mmsi, 259003010);
  assert.equal(message.position, null);
  assert.deepEqual(message.static, {
    imo: 9914448,
    callsign: 'LGLN',
    name: 'OSLOFJORD I',
    type: 60,
    length: 35,
    beam: 9,
    eta: '07-22 00:10',
    draught: 2.2,
    destination: 'NOOSL',
  });

  // Without an assembler only single-sentence messages decode.
  assert.equal(decodeAisSentence(TYPE_5[1]), null);
});

test('an arrival time with an unset part is empty', () => {
  const assembler = new AisAssembler();
  decodeAisSentence(TYPE_5_NO_ETA[0], assembler);
  const message = decodeAisSentence(TYPE_5_NO_ETA[1], assembler);

  assert.equal(message.static.name, 'PRINSEN');
  assert.equal(message.static.callsign, 'LCDK');
  assert.equal(message.static.imo, 9481207);
  assert.equal(message.static.eta, '');
  assert.equal(message.static.draught, 3.1);
  assert.equal(message.static.destination, 'OSLO-NESODDEN-OSLO');
  assert.equal(message.static.length, 50);
  assert.equal(message.static.beam, 12);
});

test('the assembler never stitches parts of different messages together', () => {
  // A second part with no first, and a part that arrives out of order.
  const assembler = new AisAssembler();
  assert.equal(decodeAisSentence(TYPE_5[1], assembler), null);
  assert.equal(decodeAisSentence(TYPE_5[0], assembler), null);
  assert.equal(decodeAisSentence(TYPE_5_NO_ETA[1], assembler), null);
  assert.equal(
    decodeAisSentence(TYPE_5[1], assembler).static.name,
    'OSLOFJORD I',
  );

  // Two stations relayed down one connection reuse sequence 9 on channel A.
  const otherStation = PRINSEN.map((sentence) =>
    tagged('s:2573999,c:1787234981', sentence),
  );
  const shared = new AisAssembler();
  assert.equal(decodeAisSentence(TAGGED_TYPE_5[0], shared), null);
  assert.equal(decodeAisSentence(otherStation[0], shared), null);
  assert.equal(shared.pending, 2);
  const first = decodeAisSentence(TAGGED_TYPE_5[1], shared);
  const second = decodeAisSentence(otherStation[1], shared);
  assert.equal(first.mmsi, 257493690);
  assert.equal(first.timeMs, 1_787_234_981_000);
  assert.equal(second.static.name, 'PRINSEN');

  // The same sequence from two senders on one socket, told apart by origin.
  const byOrigin = new AisAssembler();
  byOrigin.push(parseAisSentence(TYPE_5[0]), '192.0.2.1');
  assert.equal(byOrigin.push(parseAisSentence(TYPE_5[1]), '192.0.2.2'), null);
  assert.ok(byOrigin.push(parseAisSentence(TYPE_5[1]), '192.0.2.1'));
});

test('the assembler holds a bounded number of unfinished messages', () => {
  const assembler = new AisAssembler({ maxPending: 3 });
  for (let sequence = 0; sequence < 9; sequence += 1) {
    const body = `AIVDM,2,1,${sequence},A,53o0BP,0`;
    assembler.push(parseAisSentence(`!${body}*${nmeaChecksum(body)}`));
  }
  assert.equal(assembler.pending, 3);
});

test("a group's later sentences take the station and time its first one names", () => {
  // Two stations' messages, under the same sequence number and channel, with
  // their halves in turn: only the group says which half belongs to which.
  const assembler = new AisAssembler();
  const read = (fields, sentence, origin) =>
    decodeAisSentence(tagged(fields, sentence), assembler, origin);
  assert.equal(
    read('g:1-2-1746,s:2573305,c:1787234981', VANGUARD[0]),
    null,
    'the first half waits for the second',
  );
  assert.equal(read('g:1-2-1747,s:2573999,c:1787234985', PRINSEN[0]), null);
  const vanguard = read('g:2-2-1746', VANGUARD[1]);
  const prinsen = read('g:2-2-1747', PRINSEN[1]);

  assert.equal(vanguard.mmsi, 257493690);
  assert.equal(vanguard.static.name, 'R0 VANGUARD');
  assert.equal(vanguard.timeMs, 1_787_234_981_000);
  assert.equal(prinsen.static.name, 'PRINSEN');
  assert.equal(prinsen.static.destination, 'OSLO-NESODDEN-OSLO');
  assert.equal(prinsen.timeMs, 1_787_234_985_000);
  assert.equal(assembler.pending, 0);

  // A group may also hold whole messages, one to a sentence. What a later
  // sentence says about itself counts for more than what the first one said.
  assert.equal(read('g:1-3-8,s:deck,c:1787234990', TYPE_1).mmsi, 258509000);
  assert.equal(read('g:2-3-8', TYPE_3).timeMs, 1_787_234_990_000);
  assert.equal(read('g:3-3-8,c:1787234991', TYPE_18).timeMs, 1_787_234_991_000);

  // The last sentence ends the group: its id means nothing until it is used
  // again, and a half whose group's first sentence was lost has no partner.
  assert.equal(read('g:2-3-8', TYPE_3).timeMs, null);
  assert.equal(read('s:2573305,c:1787234981', VANGUARD[0]), null);
  assert.equal(read('g:2-2-1746', VANGUARD[1]), null);
});

test('groups that share an id do not lend each other a station or a time', () => {
  // Two senders on one socket number their groups alike.
  const assembler = new AisAssembler();
  const read = (fields, sentence, origin) =>
    decodeAisSentence(tagged(fields, sentence), assembler, origin);
  read('g:1-2-7,s:north,c:1787234981', VANGUARD[0], '192.0.2.1');
  read('g:1-2-7,s:south,c:1787234985', PRINSEN[0], '192.0.2.2');
  const north = read('g:2-2-7', VANGUARD[1], '192.0.2.1');
  const south = read('g:2-2-7', PRINSEN[1], '192.0.2.2');
  assert.equal(north.static.name, 'R0 VANGUARD');
  assert.equal(north.timeMs, 1_787_234_981_000);
  assert.equal(south.static.name, 'PRINSEN');
  assert.equal(south.timeMs, 1_787_234_985_000);

  // A sentence that names another station, or counts another total, is of
  // another group, whatever its id.
  read('g:1-3-7,s:north,c:1787234981', TYPE_1);
  assert.equal(read('g:2-3-7,s:south', TYPE_3).timeMs, null);
  assert.equal(read('g:2-2-7', TYPE_3).timeMs, null);
  assert.equal(read('g:2-3-7', TYPE_3).timeMs, 1_787_234_981_000);

  // A group that starts anew is not the one that went before under its id.
  read('g:1-2-7,s:north,c:1787234999', TYPE_1);
  assert.equal(read('g:2-2-7', TYPE_3).timeMs, 1_787_234_999_000);
});

test('the assembler remembers a bounded number of unfinished groups', () => {
  const assembler = new AisAssembler({ maxPending: 3 });
  const read = (fields) =>
    decodeAisSentence(tagged(fields, TYPE_1), assembler).timeMs;
  for (let id = 1; id <= 5; id += 1) read(`g:1-2-${id},s:deck,c:${1e9 + id}`);
  assert.deepEqual(
    [1, 2, 3, 4, 5].map((id) => read(`g:2-2-${id}`)),
    [null, null, 1_000_000_003_000, 1_000_000_004_000, 1_000_000_005_000],
  );
});

test('types 18 and 19 decode a Class B position', () => {
  const sailing = decodeAisSentence(TYPE_18);
  assert.equal(sailing.type, 18);
  assert.equal(sailing.mmsi, 257007430);
  near(sailing.position.lat, 59.9097);
  near(sailing.position.lon, 10.70265);
  assert.equal(sailing.position.speed, 0);
  assert.equal(sailing.position.course, 178.3);
  assert.equal(sailing.position.heading, null);
  assert.equal(sailing.position.navStatus, null);
  assert.equal(sailing.position.aisClass, 'B');

  const still = decodeAisSentence(TYPE_18_NO_COURSE).position;
  assert.equal(still.speed, 0.5);
  assert.equal(still.course, null);
  assert.equal(still.heading, null);

  const extended = decodeAisSentence(TYPE_19);
  assert.equal(extended.type, 19);
  assert.equal(extended.mmsi, 367059850);
  near(extended.position.lat, 29.543695);
  near(extended.position.lon, -88.8103916667);
  assert.equal(extended.position.speed, 8.7);
  assert.equal(extended.position.course, 335.9);
  assert.equal(extended.position.aisClass, 'B');
  assert.deepEqual(extended.static, {
    name: 'CAPT.J.RIMES',
    type: 70,
    length: 26,
    beam: 8,
  });
});

test('type 24 decodes each part of Class B static data on its own', () => {
  const partA = decodeAisSentence(TYPE_24_A);
  assert.equal(partA.type, 24);
  assert.equal(partA.mmsi, 258357500);
  assert.equal(partA.position, null);
  assert.deepEqual(partA.static, { name: 'MARINA' });

  const partB = decodeAisSentence(TYPE_24_B);
  assert.equal(partB.mmsi, 271041815);
  assert.deepEqual(partB.static, {
    type: 60,
    callsign: 'TC6163',
    length: 15,
    beam: 5,
  });
});

test('an auxiliary craft names its mother ship where the size would be', () => {
  const message = decodeAisSentence(
    encode([
      [24, 6],
      [0, 2],
      [982570001, 30],
      [1, 2],
      [37, 8],
      ...sixBit('', 3),
      [0, 4],
      [0, 20],
      ...sixBit('LK1234', 7),
      [257000001, 30],
      [0, 6],
    ]),
  );

  assert.equal(message.mmsi, 982570001);
  assert.deepEqual(message.static, { type: 37, callsign: 'LK1234' });
});

test('type 27 decodes the coarse long-range position', () => {
  const message = decodeAisSentence(TYPE_27);
  assert.equal(message.type, 27);
  assert.equal(message.mmsi, 206914217);
  near(message.position.lat, 4.84);
  near(message.position.lon, 137.0233333);
  assert.equal(message.position.speed, 57);
  assert.equal(message.position.course, 167);
  assert.equal(message.position.heading, null);
  assert.equal(message.position.navStatus, 2);
  assert.equal(message.position.aisClass, 'A');

  const longRange = (lon, lat, speed, course) =>
    decodeAisSentence(
      encode([
        [27, 6],
        [0, 2],
        [257000001, 30],
        [1, 1],
        [0, 1],
        [15, 4],
        [Math.round(lon * 600), 18],
        [Math.round(lat * 600), 17],
        [speed, 6],
        [course, 9],
        [0, 1],
        [0, 1],
      ]),
    );
  assert.equal(longRange(181, 91, 63, 511).position, null);
  const unknownMotion = longRange(-70.5, -33.25, 63, 511).position;
  near(unknownMotion.lat, -33.25);
  near(unknownMotion.lon, -70.5);
  assert.equal(unknownMotion.speed, null);
  assert.equal(unknownMotion.course, null);
  assert.equal(unknownMotion.navStatus, null);
});

test('a message too short for its position, or of another type, decodes to nothing', () => {
  // The same report cut short: the missing bits must not read as 0°, 0°.
  const full = parseAisSentence(TYPE_1);
  const body = `AIVDM,1,1,,B,${full.payload.slice(0, 20)},0`;
  assert.equal(decodeAisSentence(`!${body}*${nmeaChecksum(body)}`), null);

  // Type 4 (a base station) and type 21 (an aid to navigation) are not ships.
  const baseStation = encode([
    [4, 6],
    [0, 2],
    [2573010, 30],
    [0, 130],
  ]);
  assert.ok(parseAisSentence(baseStation));
  assert.equal(decodeAisSentence(baseStation), null);
  assert.equal(decodeAisBits(new Uint8Array(168)), null);
});

test('a decoded message becomes a store report', () => {
  assert.deepEqual(
    aisVesselReport(decodeAisSentence(TYPE_18), 'NMEA receiver', NOW),
    {
      mmsi: 257007430,
      source: 'NMEA receiver',
      position: {
        lat: 59.9097,
        lon: 10.70265,
        speed: 0,
        course: 178.3,
        heading: null,
        navStatus: null,
        aisClass: 'B',
        timeMs: NOW,
      },
    },
  );
  assert.deepEqual(
    aisVesselReport(decodeAisSentence(TYPE_24_A), 'NMEA receiver', NOW),
    { mmsi: 258357500, source: 'NMEA receiver', static: { name: 'MARINA' } },
  );
});

test('AIS_NMEA_SOURCES lists tcp and udp endpoints and names what it cannot read', () => {
  assert.deepEqual(
    parseNmeaEndpoints(
      ' tcp://192.0.2.10:10110 , udp://0.0.0.0:10111,tcp://[2001:db8::1]:5631, http://example.org:80, tcp://nohost, udp://0.0.0.0:0, tcp://user:pw@192.0.2.10:1, tcp://192.0.2.10:9/path ',
    ),
    {
      endpoints: [
        {
          protocol: 'tcp',
          host: '192.0.2.10',
          port: 10110,
          name: 'tcp://192.0.2.10:10110',
        },
        {
          protocol: 'udp',
          host: '0.0.0.0',
          port: 10111,
          name: 'udp://0.0.0.0:10111',
        },
        {
          protocol: 'tcp',
          host: '2001:db8::1',
          port: 5631,
          name: 'tcp://[2001:db8::1]:5631',
        },
      ],
      invalid: [
        'http://example.org:80',
        'tcp://nohost',
        'udp://0.0.0.0:0',
        'tcp://user:pw@192.0.2.10:1',
        'tcp://192.0.2.10:9/path',
      ],
    },
  );
  assert.deepEqual(parseNmeaEndpoints(undefined), {
    endpoints: [],
    invalid: [],
  });
});

/** A stand-in for `node:net` whose sockets the test drives by hand. */
function fakeNet() {
  const sockets = [];
  return {
    sockets,
    connect(options) {
      const socket = new EventEmitter();
      socket.options = options;
      socket.destroyed = false;
      socket.destroy = (error) => {
        if (socket.destroyed) return;
        socket.destroyed = true;
        if (error) socket.emit('error', error);
        socket.emit('close');
      };
      sockets.push(socket);
      return socket;
    },
  };
}

/** A stand-in for `node:dgram`. */
function fakeDgram() {
  const sockets = [];
  return {
    sockets,
    createSocket(options) {
      const socket = new EventEmitter();
      socket.options = options;
      socket.closed = false;
      socket.bind = (port, host) => {
        socket.bound = { port, host };
      };
      socket.close = () => {
        socket.closed = true;
      };
      sockets.push(socket);
      return socket;
    },
  };
}

test('the source starts nothing without endpoints', () => {
  const netImpl = fakeNet();
  const dgramImpl = fakeDgram();
  const source = createNmeaSource({ netImpl, dgramImpl, now: () => NOW });

  assert.equal(source.id, 'nmea');
  assert.equal(source.label, 'NMEA receiver');
  assert.equal(source.attribution, '');
  source.start();
  assert.equal(netImpl.sockets.length, 0);
  assert.equal(dgramImpl.sockets.length, 0);
  source.stop();
});

test('a TCP endpoint is dialled, read line by line and fed to the store', () => {
  const netImpl = fakeNet();
  const reports = [];
  let now = NOW;
  const source = createNmeaSource({
    ...parseNmeaEndpoints('tcp://192.0.2.10:10110'),
    netImpl,
    dgramImpl: fakeDgram(),
    timers: manualTimers(),
    now: () => now,
    ingest: (report) => {
      reports.push(report);
      return true;
    },
  });

  source.start();
  source.start();
  assert.equal(netImpl.sockets.length, 1, 'starting twice dials once');
  const [socket] = netImpl.sockets;
  assert.deepEqual(socket.options, { host: '192.0.2.10', port: 10110 });
  assert.equal(source.status().state, 'connecting');

  socket.emit('connect');
  assert.equal(
    source.status().state,
    'connecting',
    'connected and waiting for a first sentence is not a failure',
  );
  // A sentence split across two chunks, CRLF endings, another talker's line,
  // a damaged line, then a two-sentence message and a tagged one.
  socket.emit('data', TYPE_1.slice(0, 17));
  assert.equal(reports.length, 0);
  socket.emit(
    'data',
    `${TYPE_1.slice(17)}\r\n$GPGGA,120000,,,,,0,00,,,M,,M,,*66\r\n`,
  );
  socket.emit('data', `${TYPE_1.replace('*50', '*5F')}\n${TYPE_5[0]}\n`);
  now += 2_000;
  socket.emit('data', `${TYPE_5[1]}\n${TAGGED}\n`);

  assert.equal(reports.length, 3);
  assert.equal(reports[0].mmsi, 258509000);
  assert.equal(reports[0].source, 'NMEA receiver');
  assert.equal(
    reports[0].position.timeMs,
    NOW,
    'an untagged fix is timed on arrival',
  );
  assert.equal(reports[0].position.aisClass, 'A');
  assert.equal(reports[1].mmsi, 259003010);
  assert.equal(reports[1].static.name, 'OSLOFJORD I');
  assert.equal(reports[1].position, undefined);
  assert.equal(reports[2].mmsi, 258857000);
  assert.equal(
    reports[2].position.timeMs,
    1_787_234_980_000,
    'a TAG block times its fix',
  );

  const status = source.status();
  assert.equal(status.ok, true);
  assert.equal(status.state, 'live');
  assert.equal(status.count, 3);
  assert.equal(status.lastAt, now);
  assert.equal(status.error, null);
  assert.equal(status.sentences, 4);
  assert.equal(status.invalid, 1);

  // A group names its station and time once, for all of its sentences.
  socket.emit(
    'data',
    `${tagged('g:1-2-1746,s:2573305,c:1787234981', VANGUARD[0])}\r\n` +
      `${tagged('g:2-2-1746', VANGUARD[1])}\r\n` +
      `${tagged('g:1-2-1747,s:2573305,c:1787234982', TYPE_18)}\r\n` +
      `${tagged('g:2-2-1747', TYPE_3)}\r\n`,
  );
  assert.deepEqual(
    reports.slice(3).map((report) => report.mmsi),
    [257493690, 257007430, 258219000],
  );
  assert.equal(reports[3].static.name, 'R0 VANGUARD');
  assert.equal(reports[5].position.timeMs, 1_787_234_982_000);

  // Quiet for longer than the stale window: no longer delivering, and a
  // receiver that spoke before is not "connecting" again.
  now += 181_000;
  const quiet = source.status();
  assert.equal(quiet.ok, false);
  assert.equal(quiet.state, 'failing');
  assert.equal(quiet.count, 0);
  assert.equal(quiet.lastAt, now - 181_000);

  source.stop();
  assert.equal(socket.destroyed, true);
});

test('a dropped TCP connection is redialled with a growing wait, and stop cancels it', async () => {
  const netImpl = fakeNet();
  const timers = manualTimers();
  const source = createNmeaSource({
    ...parseNmeaEndpoints('tcp://192.0.2.10:10110'),
    netImpl,
    dgramImpl: fakeDgram(),
    timers,
    now: () => NOW,
    ingest: () => true,
  });

  source.start();
  netImpl.sockets[0].destroy(
    Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
  );
  assert.equal(timers.pending.length, 1);
  assert.equal(timers.pending[0].delayMs, 5_000);
  const failing = source.status();
  assert.equal(failing.ok, false);
  assert.equal(failing.state, 'failing');
  assert.equal(
    failing.error,
    'tcp://192.0.2.10:10110: connect ECONNREFUSED (ECONNREFUSED)',
  );
  assert.equal(failing.nextAttemptAt, NOW + 5_000);

  await timers.fire();
  assert.equal(netImpl.sockets.length, 2, 'the retry dials again');
  netImpl.sockets[1].destroy();
  assert.equal(timers.pending[0].delayMs, 15_000);
  assert.match(source.status().error, /connection closed$/);

  // Data resets the ladder: the next drop waits five seconds again.
  await timers.fire();
  netImpl.sockets[2].emit('connect');
  netImpl.sockets[2].emit('data', `${TYPE_1}\n`);
  assert.equal(source.status().error, null);
  netImpl.sockets[2].destroy();
  assert.equal(timers.pending[0].delayMs, 5_000);

  source.stop();
  assert.equal(timers.pending.length, 0, 'stop cancels the pending redial');
  assert.equal(netImpl.sockets.length, 3);
});

test('a silent TCP connection is closed so it can be redialled', () => {
  const netImpl = fakeNet();
  const timers = manualTimers();
  const source = createNmeaSource({
    ...parseNmeaEndpoints('tcp://192.0.2.10:10110'),
    netImpl,
    dgramImpl: fakeDgram(),
    timers,
    now: () => NOW,
    ingest: () => true,
  });

  source.start();
  netImpl.sockets[0].emit('timeout');

  assert.equal(netImpl.sockets[0].destroyed, true);
  assert.equal(timers.pending.length, 1);
  assert.match(source.status().error, /no data received$/);
  source.stop();
});

test('a UDP endpoint is listened on and keeps each sender apart', () => {
  const dgramImpl = fakeDgram();
  const timers = manualTimers();
  const reports = [];
  const source = createNmeaSource({
    ...parseNmeaEndpoints('udp://0.0.0.0:10111'),
    netImpl: fakeNet(),
    dgramImpl,
    timers,
    now: () => NOW,
    ingest: (report) => {
      reports.push(report);
      return true;
    },
  });

  source.start();
  const [socket] = dgramImpl.sockets;
  assert.deepEqual(socket.options, { type: 'udp4', reuseAddr: true });
  assert.deepEqual(socket.bound, { port: 10111, host: '0.0.0.0' });
  socket.emit('listening');

  const from = (address) => ({ address, port: 40000 });
  socket.emit('message', Buffer.from(`${TYPE_18}\r\n`), from('192.0.2.1'));
  // Two receivers interleave the halves of two different type 5 messages.
  socket.emit('message', Buffer.from(TYPE_5[0]), from('192.0.2.1'));
  socket.emit('message', Buffer.from(TYPE_5[1]), from('192.0.2.2'));
  socket.emit('message', Buffer.from(TYPE_5[1]), from('192.0.2.1'));

  assert.deepEqual(
    reports.map((report) => report.mmsi),
    [257007430, 259003010],
  );
  assert.equal(source.status().count, 2);

  // The same when both number their TAG block groups from one.
  const halves = [
    [tagged('g:1-2-1,s:north,c:1787234981', VANGUARD[0]), '192.0.2.1'],
    [tagged('g:1-2-1,s:south,c:1787234981', PRINSEN[0]), '192.0.2.2'],
    [tagged('g:2-2-1', VANGUARD[1]), '192.0.2.1'],
    [tagged('g:2-2-1', PRINSEN[1]), '192.0.2.2'],
  ];
  for (const [line, address] of halves)
    socket.emit('message', Buffer.from(line), from(address));
  assert.deepEqual(
    reports.slice(2).map((report) => report.static.name),
    ['R0 VANGUARD', 'PRINSEN'],
  );

  // A bind failure closes the socket and tries again later.
  socket.emit(
    'error',
    Object.assign(new Error('bind EADDRINUSE'), { code: 'EADDRINUSE' }),
  );
  assert.equal(socket.closed, true);
  assert.equal(timers.pending[0].delayMs, 5_000);
  assert.match(
    source.status().error,
    /^udp:\/\/0\.0\.0\.0:10111: bind EADDRINUSE/,
  );

  source.stop();
  assert.equal(timers.pending.length, 0);
});

test('a UDP listener that hears nothing says so after five minutes and keeps listening', async () => {
  const dgramImpl = fakeDgram();
  const timers = manualTimers();
  const source = createNmeaSource({
    ...parseNmeaEndpoints('udp://0.0.0.0:10111'),
    netImpl: fakeNet(),
    dgramImpl,
    timers,
    now: () => NOW,
    ingest: () => true,
  });

  source.start();
  const [socket] = dgramImpl.sockets;
  assert.equal(timers.pending.length, 0, 'nothing is timed before it listens');
  socket.emit('listening');
  assert.equal(source.status().state, 'connecting');
  assert.equal(source.status().error, null);
  assert.deepEqual(
    timers.pending.map((timer) => timer.delayMs),
    [300_000],
  );

  assert.equal(await timers.fire(), 300_000);
  const silent = source.status();
  assert.equal(silent.state, 'failing');
  assert.equal(silent.error, 'udp://0.0.0.0:10111: no data received');
  assert.equal(socket.closed, false, 'it goes on listening');
  assert.equal(dgramImpl.sockets.length, 1);
  assert.equal(timers.pending.length, 0, 'said once, not every five minutes');

  // The first datagram clears it and starts the wait again.
  socket.emit('message', Buffer.from(TYPE_18), { address: '192.0.2.1' });
  const heard = source.status();
  assert.equal(heard.state, 'live');
  assert.equal(heard.error, null);
  assert.deepEqual(
    timers.pending.map((timer) => timer.delayMs),
    [300_000],
  );

  source.stop();
  assert.equal(timers.pending.length, 0);
  assert.equal(socket.closed, true);
});

test('a report the store refuses is not counted as heard', () => {
  const netImpl = fakeNet();
  const source = createNmeaSource({
    ...parseNmeaEndpoints('tcp://192.0.2.10:10110'),
    netImpl,
    dgramImpl: fakeDgram(),
    timers: manualTimers(),
    now: () => NOW,
    ingest: () => false,
  });

  source.start();
  netImpl.sockets[0].emit('connect');
  netImpl.sockets[0].emit('data', `${TYPE_1}\n`);

  const status = source.status();
  assert.equal(status.ok, false);
  assert.equal(status.count, 0);
  assert.equal(status.sentences, 1);
  source.stop();
});

test('entries that are not endpoints are named in the status line', () => {
  const source = createNmeaSource({
    ...parseNmeaEndpoints('serial:///dev/ttyUSB0'),
    netImpl: fakeNet(),
    dgramImpl: fakeDgram(),
    timers: manualTimers(),
    now: () => NOW,
  });

  source.start();
  const status = source.status();
  assert.equal(status.ok, false);
  assert.equal(status.state, 'failing');
  assert.equal(
    status.error,
    'serial:///dev/ttyUSB0: not a tcp:// or udp:// endpoint',
  );
  source.stop();
});
