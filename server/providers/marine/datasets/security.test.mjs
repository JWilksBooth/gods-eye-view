import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import zlib from 'node:zlib';
import { MARINE_FETCH_TIMEOUT_MS, MARINE_USER_AGENT } from '../common.js';
import { createMarineStore } from '../store.js';
import {
  createUkmtoIncidents,
  plainJsonRequest,
  securityIncidentFeatures,
  securityKind,
  ukmtoIncidents,
} from './security.js';

const NOW = Date.UTC(2026, 11, 18, 12);
const DAY_MS = 24 * 60 * 60_000;
const YEAR_MS = 365 * DAY_MS;
const FEED = 'https://sccd.royalnavy.mod.uk/api/ukmto/all';
const ALERTS_PAGE = 'https://www.ukmto.org/maritime-security-alerts';
const REPORT =
  'https://www.ukmto.org/-/media/ukmto/products/20261217-ukmto_warning_250_26.pdf?rev=4c1d';
const DETAILS =
  'UKMTO has received a report of an incident in the Gulf of Aden. Vessels are advised to transit with caution.';

/** One row of the incident feed, with the fields the parser reads. */
const incident = (overrides = {}) => ({
  sitecoreId: '0a1b2c3d-0001-4000-8000-00000000a001',
  incidentNumber: 250,
  incidentTypeName: 'Attack',
  place: 'Gulf of Aden',
  utcDateOfIncident: '2026-12-17T20:06:00Z',
  utcDateCreated: '2026-12-17T21:40:00Z',
  locationLatitude: 11.8,
  locationLongitude: 43.666667,
  vesselType: 'Tanker',
  vesselName: '.',
  crewHeld: 0,
  vesselUnderPirateControl: false,
  otherDetails: DETAILS,
  incidentIssuer: 'UKMTO',
  pdf: REPORT,
  ...overrides,
});

const iso = (ms) => new Date(ms).toISOString();
const ids = (features) => features.map((feature) => feature.id);
/** The feature one feed row becomes, or undefined when the row is dropped. */
const only = (overrides) => securityIncidentFeatures([incident(overrides)])[0];

// ── Kinds ─────────────────────────────────────────────────────────────────

test('incident types map to the layer kinds', () => {
  for (const [type, kind] of [
    ['Attack', 'attack'],
    ['Hijack', 'hijack'],
    ['Hijacking', 'hijack'],
    ['Illegal Boarding', 'boarding'],
    ['Attempted Boarding', 'boarding'],
    ['Suspicious Activity', 'suspicious'],
    ['Suspicious Approach', 'suspicious'],
    ['Advisory', 'advisory'],
    // However the feed happens to write it.
    ['ATTACK', 'attack'],
    ['  advisory  ', 'advisory'],
    // Anything the layer has no kind for.
    ['Warning', 'other'],
    ['Irregular Activity', 'other'],
    ['', 'other'],
    [null, 'other'],
    [undefined, 'other'],
    [0, 'other'],
  ])
    assert.equal(securityKind(type), kind, String(type));
});

test('the gravest word in a type decides its kind', () => {
  assert.equal(securityKind('Boarding and Hijack'), 'hijack');
  assert.equal(securityKind('Attack after Suspicious Approach'), 'attack');
  assert.equal(
    securityKind('Suspicious Approach and Attempted Boarding'),
    'boarding',
  );
  assert.equal(securityKind('Advisory: Suspicious Activity'), 'suspicious');
});

// ── Incident rows ─────────────────────────────────────────────────────────

test('an incident becomes a feature with its type, place, report and details', () => {
  assert.deepEqual(securityIncidentFeatures([incident()]), [
    {
      id: 'ukmto:0a1b2c3d-0001-4000-8000-00000000a001',
      kind: 'attack',
      name: 'Attack · Gulf of Aden',
      lat: 11.8,
      lon: 43.66667,
      time: Date.UTC(2026, 11, 17, 20, 6),
      url: REPORT,
      props: {
        type: 'Attack',
        place: 'Gulf of Aden',
        vesselType: 'Tanker',
        details: DETAILS,
        issuer: 'UKMTO',
      },
    },
  ]);
});

test('a named vessel, crew held and pirate control are carried when reported', () => {
  const feature = only({
    incidentTypeName: 'Hijack',
    place: 'Arabian Sea',
    vesselType: 'Cargo',
    vesselName: 'MV NORTHERN STAR',
    crewHeld: 12,
    vesselUnderPirateControl: true,
  });

  assert.equal(feature.kind, 'hijack');
  assert.equal(feature.name, 'Hijack · Arabian Sea');
  assert.deepEqual(feature.props, {
    type: 'Hijack',
    place: 'Arabian Sea',
    vesselType: 'Cargo',
    vessel: 'MV NORTHERN STAR',
    crewHeld: 12,
    underPirateControl: true,
    details: DETAILS,
    issuer: 'UKMTO',
  });
});

test('a vessel the report does not name is left out', () => {
  // The feed writes "." (or other punctuation, or a word for nothing) where
  // it names no vessel.
  for (const blank of [
    '.',
    ' . ',
    '-',
    '...',
    'NONE',
    'N/A',
    'NA',
    '',
    '   ',
    null,
    undefined,
  ]) {
    const { props } = only({ vesselName: blank, vesselType: blank });
    assert.equal('vessel' in props, false, JSON.stringify(blank));
    assert.equal('vesselType' in props, false, JSON.stringify(blank));
  }

  const { props } = only({ vesselName: ' LPG tanker ', vesselType: 'Dhow' });
  assert.equal(props.vessel, 'LPG tanker');
  assert.equal(props.vesselType, 'Dhow');
  assert.equal(only({ vesselName: 'M/V 7' }).props.vessel, 'M/V 7');
});

test('crew held and pirate control are stated only when they are so', () => {
  assert.equal(only({ crewHeld: 3 }).props.crewHeld, 3);
  assert.equal(only({ crewHeld: '3' }).props.crewHeld, 3);
  for (const none of [0, -2, null, undefined, '', 'none'])
    assert.equal(
      'crewHeld' in only({ crewHeld: none }).props,
      false,
      String(none),
    );

  assert.equal(
    only({ vesselUnderPirateControl: true }).props.underPirateControl,
    true,
  );
  for (const not of [false, 'true', 1, null, undefined])
    assert.equal(
      'underPirateControl' in only({ vesselUnderPirateControl: not }).props,
      false,
      String(not),
    );
});

test('an incident is named by its type and place, whichever it has', () => {
  const named = (overrides) => {
    const { name, kind, props } = only(overrides);
    return { name, kind, type: props.type, place: props.place };
  };

  assert.deepEqual(named({ incidentTypeName: 'Advisory', place: 'Red Sea' }), {
    name: 'Advisory · Red Sea',
    kind: 'advisory',
    type: 'Advisory',
    place: 'Red Sea',
  });
  assert.deepEqual(named({ place: null }), {
    name: 'Attack',
    kind: 'attack',
    type: 'Attack',
    place: undefined,
  });
  assert.deepEqual(named({ incidentTypeName: '  ' }), {
    name: 'Gulf of Aden',
    kind: 'other',
    type: undefined,
    place: 'Gulf of Aden',
  });
  assert.deepEqual(named({ incidentTypeName: null, place: '' }), {
    name: 'Incident',
    kind: 'other',
    type: undefined,
    place: undefined,
  });
});

test('details are flattened to one line and capped', () => {
  assert.equal(
    only({ otherDetails: ' UPDATE 001:\r\n\r\n  The crew are safe.\tEnds. ' })
      .props.details,
    'UPDATE 001: The crew are safe. Ends.',
  );

  const long = only({ otherDetails: 'Vessel reports. '.repeat(60) });
  assert.equal(long.props.details.length, 400);
  assert.ok(long.props.details.endsWith('…'));

  for (const none of [null, undefined, '', ' \n '])
    assert.equal('details' in only({ otherDetails: none }).props, false);
});

test('only an https report is linked; anything else points at the alerts page', () => {
  assert.equal(only({ pdf: REPORT }).url, REPORT);
  assert.equal(
    only({ pdf: ' HTTPS://www.ukmto.org/report.pdf ' }).url,
    'HTTPS://www.ukmto.org/report.pdf',
  );

  for (const pdf of [
    null,
    undefined,
    '',
    'http://www.ukmto.org/report.pdf',
    '/-/media/ukmto/products/report.pdf',
    'javascript:alert(1)',
    'report.pdf',
  ])
    assert.equal(only({ pdf }).url, ALERTS_PAGE, String(pdf));
});

test('an incident is identified by its Sitecore id, else by its number and time', () => {
  assert.equal(
    only({ sitecoreId: '9f8e7d6c-0002-4000-8000-00000000b002' }).id,
    'ukmto:9f8e7d6c-0002-4000-8000-00000000b002',
  );
  for (const missing of [null, undefined, ''])
    assert.equal(
      only({ sitecoreId: missing, incidentNumber: 250 }).id,
      `ukmto:250:${Date.UTC(2026, 11, 17, 20, 6)}`,
    );

  // The same number re-used for a later incident is still a different id.
  const [later, earlier] = securityIncidentFeatures([
    incident({ sitecoreId: null, incidentNumber: 7 }),
    incident({
      sitecoreId: null,
      incidentNumber: 7,
      utcDateOfIncident: '2026-03-01T09:00:00Z',
    }),
  ]);
  assert.notEqual(later.id, earlier.id);
});

test('an incident with nothing to identify it is not given the id "undefined"', () => {
  const features = securityIncidentFeatures([
    incident({ sitecoreId: null, incidentNumber: undefined }),
    incident({ sitecoreId: '', incidentNumber: null, place: 'Red Sea' }),
  ]);

  for (const id of ids(features)) assert.doesNotMatch(id, /undefined|null/);
  // Two incidents filed for the same minute must not share an id.
  assert.equal(new Set(ids(features)).size, features.length);
});

test('an incident is timed by when it happened, else by when it was filed', () => {
  assert.equal(
    only({ utcDateOfIncident: '2026-12-14T00:05:00Z' }).time,
    Date.UTC(2026, 11, 14, 0, 5),
  );
  assert.equal(
    only({ utcDateOfIncident: '2026-12-14T03:05:00+03:00' }).time,
    Date.UTC(2026, 11, 14, 0, 5),
  );
  for (const missing of [null, undefined, ''])
    assert.equal(
      only({ utcDateOfIncident: missing }).time,
      Date.UTC(2026, 11, 17, 21, 40),
    );

  // No date at all: nothing to place the incident in time.
  for (const [happened, filed] of [
    [null, null],
    [undefined, undefined],
    ['', ''],
    ['soon', null],
    [null, 'yesterday'],
  ])
    assert.equal(
      only({ utcDateOfIncident: happened, utcDateCreated: filed }),
      undefined,
      `${happened} / ${filed}`,
    );
});

test('incidents older than the window are dropped', () => {
  const sinceMs = NOW - YEAR_MS;
  const rows = [
    incident({ sitecoreId: 'recent', utcDateOfIncident: iso(NOW - DAY_MS) }),
    incident({ sitecoreId: 'edge', utcDateOfIncident: iso(sinceMs) }),
    incident({ sitecoreId: 'old', utcDateOfIncident: iso(sinceMs - 1000) }),
    incident({
      sitecoreId: 'ancient',
      utcDateOfIncident: '2011-02-08T07:00:00Z',
    }),
  ];

  assert.deepEqual(ids(securityIncidentFeatures(rows, { sinceMs })), [
    'ukmto:recent',
    'ukmto:edge',
  ]);
  // With no window every dated incident is kept.
  assert.equal(securityIncidentFeatures(rows).length, 4);
  assert.equal(securityIncidentFeatures(rows, {}).length, 4);
});

test('incidents without a usable position are dropped', () => {
  const placed = (lat, lon) => {
    const feature = only({ locationLatitude: lat, locationLongitude: lon });
    return feature ? [feature.lat, feature.lon] : null;
  };

  assert.deepEqual(placed(11.8, 43.666667), [11.8, 43.66667]);
  assert.deepEqual(placed('12.5', '45.25'), [12.5, 45.25]);
  assert.deepEqual(placed(-4.05, 39.7), [-4.05, 39.7]);

  for (const [lat, lon] of [
    [null, null],
    [undefined, undefined],
    ['', ''],
    [11.8, null],
    [null, 43.6],
    ['north', 'east'],
    [91, 43.6],
    [-90.5, 43.6],
    [Number.NaN, 43.6],
  ])
    assert.equal(placed(lat, lon), null, `${lat}, ${lon}`);
});

test('incidents come newest first', () => {
  const features = securityIncidentFeatures([
    incident({
      sitecoreId: 'tuesday',
      utcDateOfIncident: '2026-12-15T08:00:00Z',
    }),
    incident({
      sitecoreId: 'thursday',
      utcDateOfIncident: '2026-12-17T08:00:00Z',
    }),
    incident({
      sitecoreId: 'monday',
      utcDateOfIncident: '2026-12-14T08:00:00Z',
    }),
    incident({
      sitecoreId: 'wednesday-a',
      utcDateOfIncident: '2026-12-16T08:00:00Z',
    }),
    incident({
      sitecoreId: 'wednesday-b',
      utcDateOfIncident: '2026-12-16T08:00:00Z',
    }),
  ]);

  assert.deepEqual(ids(features), [
    'ukmto:thursday',
    // Incidents filed for the same minute keep the feed's order.
    'ukmto:wednesday-a',
    'ukmto:wednesday-b',
    'ukmto:tuesday',
    'ukmto:monday',
  ]);
});

test('anything that is not a list of incident rows yields nothing', () => {
  for (const payload of [
    null,
    undefined,
    '',
    'Forbidden',
    42,
    {},
    { incidents: [incident()] },
  ])
    assert.deepEqual(securityIncidentFeatures(payload), [], String(payload));

  assert.deepEqual(
    ids(
      securityIncidentFeatures([null, undefined, 7, 'row', [], {}, incident()]),
    ),
    ['ukmto:0a1b2c3d-0001-4000-8000-00000000a001'],
  );
});

// ── plainJsonRequest ──────────────────────────────────────────────────────

/**
 * A stand-in for `https.get`. It records each call and, once the caller has
 * attached its listeners, runs `play` with the request and two ways to answer
 * it: `open` sends the status line and headers and returns the response to
 * drive by hand; `answer` also delivers body chunks and the end. As with a
 * real socket, a destroyed request reports the error it was destroyed with
 * and delivers nothing more.
 */
function fakeHttps(play) {
  const calls = [];
  const get = (url, options, onResponse) => {
    const request = new EventEmitter();
    request.destroyedWith = undefined;
    request.destroy = (error) => {
      if (request.destroyedWith === undefined) {
        request.destroyedWith = error ?? null;
        if (error) request.emit('error', error);
      }
      return request;
    };
    const open = (statusCode, headers = {}) => {
      const response = new EventEmitter();
      response.statusCode = statusCode;
      response.headers = headers;
      response.resumed = false;
      response.resume = () => {
        response.resumed = true;
        return response;
      };
      onResponse(response);
      return response;
    };
    const answer = (statusCode, headers, ...chunks) => {
      const response = open(statusCode, headers);
      for (const chunk of chunks) {
        if (request.destroyedWith !== undefined) return response;
        response.emit('data', Buffer.from(chunk));
      }
      if (request.destroyedWith === undefined) response.emit('end');
      return response;
    };
    calls.push({ url, options, request });
    queueMicrotask(() => play({ request, open, answer }));
    return request;
  };
  return { get, calls };
}

test('the feed is asked for plainly, naming the app', async () => {
  const https = fakeHttps(({ answer }) =>
    answer(
      200,
      { 'content-type': 'application/json; charset=utf-8' },
      JSON.stringify([incident()]),
    ),
  );

  assert.deepEqual(await plainJsonRequest(FEED, { get: https.get }), [
    incident(),
  ]);
  assert.equal(https.calls.length, 1);
  const [{ url, options: sent }] = https.calls;
  assert.equal(url, FEED);
  const { signal, ...options } = sent;
  assert.ok(signal instanceof AbortSignal);
  assert.equal(signal.aborted, false);
  assert.deepEqual(options, {
    headers: {
      'User-Agent': MARINE_USER_AGENT,
      Accept: 'application/json',
      'Accept-Encoding': 'gzip',
    },
    timeout: MARINE_FETCH_TIMEOUT_MS,
  });
  // An honest client name: the app's own, never a browser's.
  assert.doesNotMatch(
    options.headers['User-Agent'],
    /mozilla|chrome|safari|firefox/i,
  );
});

test("a caller's signal and deadline reach the request", async () => {
  const caller = new AbortController();
  const https = fakeHttps(({ answer }) => answer(200, {}, '[]'));

  assert.deepEqual(
    await plainJsonRequest(FEED, {
      get: https.get,
      signal: caller.signal,
      timeoutMs: 5_000,
    }),
    [],
  );
  const { signal, timeout } = https.calls[0].options;
  assert.equal(timeout, 5_000);
  assert.equal(signal.aborted, false);
  caller.abort(new Error('the caller has gone'));
  assert.equal(signal.aborted, true);
  assert.equal(signal.reason.message, 'the caller has gone');
});

test('a body that trickles in forever is cut off at the deadline', async () => {
  let given = null;
  const request = plainJsonRequest(FEED, {
    timeoutMs: 20,
    // Never silent for long, so the socket's own idle timeout never fires.
    get: (url, options) => {
      given = options.signal;
      const sent = new EventEmitter();
      options.signal.addEventListener('abort', () =>
        sent.emit('error', options.signal.reason),
      );
      return sent;
    },
  });

  await assert.rejects(request, { name: 'TimeoutError' });
  assert.equal(given.aborted, true);
});

test('a body that arrives in pieces is joined before it is read', async () => {
  const body = Buffer.from(JSON.stringify([{ name: 'Attack · Gulf of Aden' }]));
  // Cut inside the two bytes of the "·".
  const cut = body.indexOf(0xc2) + 1;
  const https = fakeHttps(({ answer }) =>
    answer(
      200,
      {},
      body.subarray(0, 4),
      body.subarray(4, cut),
      body.subarray(cut),
    ),
  );

  assert.deepEqual(await plainJsonRequest(FEED, { get: https.get }), [
    { name: 'Attack · Gulf of Aden' },
  ]);
});

test('a gzipped body is unpacked', async () => {
  const packed = zlib.gzipSync(JSON.stringify([incident()]));

  for (const encoding of ['gzip', 'GZIP']) {
    const https = fakeHttps(({ answer }) =>
      answer(
        200,
        { 'content-encoding': encoding },
        packed.subarray(0, 10),
        packed.subarray(10),
      ),
    );
    assert.deepEqual(
      await plainJsonRequest(FEED, { get: https.get }),
      [incident()],
      encoding,
    );
  }
});

test('any status but 200 is a failure, and its body is drained', async () => {
  for (const status of [204, 302, 403, 404, 500]) {
    let response = null;
    const https = fakeHttps(({ answer }) => {
      response = answer(status, {}, '<html>Access denied</html>');
    });

    await assert.rejects(plainJsonRequest(FEED, { get: https.get }), {
      message: `HTTP ${status}`,
      status,
    });
    // Unread, the body would hold the socket open.
    assert.equal(response.resumed, true, String(status));
  }
});

test('a body over the byte cap is cut off', async () => {
  const flood = fakeHttps(({ answer }) =>
    answer(200, {}, 'x'.repeat(10), 'x'.repeat(7), 'x'.repeat(1000)),
  );
  await assert.rejects(
    plainJsonRequest(FEED, { get: flood.get, maxBytes: 16 }),
    { message: 'Response too large' },
  );
  assert.equal(
    flood.calls[0].request.destroyedWith.message,
    'Response too large',
  );

  // A body of exactly the cap is read whole.
  const exact = '[1,2,3,4,5,6,7]\n';
  assert.equal(Buffer.byteLength(exact), 16);
  const fits = fakeHttps(({ answer }) => answer(200, {}, exact));
  assert.deepEqual(
    await plainJsonRequest(FEED, { get: fits.get, maxBytes: 16 }),
    [1, 2, 3, 4, 5, 6, 7],
  );
  assert.equal(fits.calls[0].request.destroyedWith, undefined);
});

test('a gzipped body may not unpack past the cap', async () => {
  const packed = zlib.gzipSync(JSON.stringify(['x'.repeat(64 * 1024)]));
  assert.ok(packed.length < 1024, 'the packed body itself is inside the cap');
  const https = fakeHttps(({ answer }) =>
    answer(200, { 'content-encoding': 'gzip' }, packed),
  );

  await assert.rejects(
    plainJsonRequest(FEED, { get: https.get, maxBytes: 1024 }),
    { code: 'ERR_BUFFER_TOO_LARGE' },
  );
});

test('with no cap named, a body may be eight mebibytes and no more', async () => {
  const MIB = 1024 * 1024;
  const padding = ' '.repeat(MIB);
  const chunks = (extra) => [
    `[${' '.repeat(MIB - 1)}`,
    ...Array.from({ length: 6 }, () => padding),
    `${' '.repeat(MIB - 1 + extra)}]`,
  ];

  const fits = fakeHttps(({ answer }) => answer(200, {}, ...chunks(0)));
  assert.deepEqual(await plainJsonRequest(FEED, { get: fits.get }), []);

  const over = fakeHttps(({ answer }) => answer(200, {}, ...chunks(1)));
  await assert.rejects(plainJsonRequest(FEED, { get: over.get }), {
    message: 'Response too large',
  });
});

test('a body that is not JSON is a failure, not an empty answer', async () => {
  for (const body of ['<html>Access denied</html>', '', '[{"place":']) {
    const https = fakeHttps(({ answer }) => answer(200, {}, body));
    await assert.rejects(
      plainJsonRequest(FEED, { get: https.get }),
      SyntaxError,
      JSON.stringify(body),
    );
  }

  const garbled = fakeHttps(({ answer }) =>
    answer(200, { 'content-encoding': 'gzip' }, 'not gzip at all'),
  );
  await assert.rejects(plainJsonRequest(FEED, { get: garbled.get }), {
    code: 'Z_DATA_ERROR',
  });
});

test('a request that stalls is destroyed and reported as timed out', async () => {
  const https = fakeHttps(({ request }) => request.emit('timeout'));

  await assert.rejects(
    plainJsonRequest(FEED, { get: https.get, timeoutMs: 50 }),
    { message: 'Timed out' },
  );
  assert.equal(https.calls[0].request.destroyedWith.message, 'Timed out');

  // The same when the body stalls after the headers.
  const midway = fakeHttps(({ request, open }) => {
    open(200).emit('data', Buffer.from('[{"place":'));
    request.emit('timeout');
  });
  await assert.rejects(plainJsonRequest(FEED, { get: midway.get }), {
    message: 'Timed out',
  });
});

test('a connection that fails is passed on as it failed', async () => {
  const reset = Object.assign(new Error('read ECONNRESET'), {
    code: 'ECONNRESET',
  });

  const refused = fakeHttps(({ request }) => request.emit('error', reset));
  await assert.rejects(
    plainJsonRequest(FEED, { get: refused.get }),
    (error) => error === reset,
  );

  // Cut off after the headers and part of the body.
  const dropped = fakeHttps(({ open }) => {
    const response = open(200);
    response.emit('data', Buffer.from('[{"place":'));
    response.emit('error', reset);
  });
  await assert.rejects(
    plainJsonRequest(FEED, { get: dropped.get }),
    (error) => error === reset,
  );

  // A transport that will not even start the request.
  await assert.rejects(
    plainJsonRequest(FEED, {
      get: () => {
        throw new TypeError('Invalid URL');
      },
    }),
    { name: 'TypeError', message: 'Invalid URL' },
  );
});

test('with no transport named, the feed is read over HTTPS only', async () => {
  // node:https refuses the protocol before it opens any connection.
  await assert.rejects(
    plainJsonRequest('http://feeds.example.test/incidents.json'),
    { code: 'ERR_INVALID_PROTOCOL' },
  );
});

// ── The dataset ───────────────────────────────────────────────────────────

test('the incident dataset is one whole-world answer kept on disk', () => {
  for (const dataset of [ukmtoIncidents, createUkmtoIncidents()]) {
    assert.equal(dataset.id, 'ukmto-incidents');
    assert.equal(typeof dataset.label, 'string');
    assert.ok(dataset.label.trim());
    assert.equal(typeof dataset.attribution, 'string');
    assert.match(dataset.attribution, /UKMTO/);
    assert.match(dataset.attribution, /Open Government Licence/);
    assert.ok(Number.isFinite(dataset.refreshMs) && dataset.refreshMs > 0);
    assert.ok(dataset.staleMaxMs > dataset.refreshMs);
    assert.equal(dataset.persist, true);
    assert.equal(dataset.query, undefined);
    assert.equal(dataset.enabled, undefined);
    assert.equal(typeof dataset.load, 'function');
  }
});

test('a load reads the feed once and keeps the last year of incidents', async () => {
  const caller = new AbortController();
  const calls = [];
  const dataset = createUkmtoIncidents({
    request: async (url, options) => {
      calls.push({ url, options });
      return [
        incident({ sitecoreId: 'edge', utcDateOfIncident: iso(NOW - YEAR_MS) }),
        incident({ sitecoreId: 'today', utcDateOfIncident: iso(NOW - 60_000) }),
        incident({
          sitecoreId: 'old',
          utcDateOfIncident: iso(NOW - YEAR_MS - 60_000),
        }),
      ];
    },
  });

  const features = await dataset.load({
    now: () => NOW,
    signal: caller.signal,
  });

  assert.deepEqual(ids(features), ['ukmto:today', 'ukmto:edge']);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, FEED);
  assert.deepEqual(Object.keys(calls[0].options), ['signal']);
  assert.equal(calls[0].options.signal, caller.signal);
});

test('no incidents is an answer, and a failed read is passed on', async () => {
  const quiet = createUkmtoIncidents({ request: async () => [] });
  assert.deepEqual(await quiet.load({ now: () => NOW, signal: null }), []);

  const refused = Object.assign(new Error('HTTP 403'), { status: 403 });
  const down = createUkmtoIncidents({
    request: async () => {
      throw refused;
    },
  });
  await assert.rejects(
    down.load({ now: () => NOW, signal: null }),
    (error) => error === refused,
  );
});

test('a payload that is not an incident list fails the load', async () => {
  for (const payload of [
    null,
    'Forbidden',
    { message: 'Service unavailable' },
    { incidents: [incident()] },
  ]) {
    const dataset = createUkmtoIncidents({ request: async () => payload });
    await assert.rejects(
      dataset.load({ now: () => NOW, signal: null }),
      undefined,
      JSON.stringify(payload),
    );
  }
});

test('through the store, a failed read leaves the last incidents standing', async () => {
  let clock = NOW;
  let down = false;
  const signals = [];
  const dataset = createUkmtoIncidents({
    request: async (_url, { signal }) => {
      signals.push(signal);
      if (down) throw Object.assign(new Error('HTTP 403'), { status: 403 });
      return [incident()];
    },
  });
  const store = createMarineStore({
    datasets: [dataset],
    persist: false,
    now: () => clock,
    warn: () => {},
    fetchImpl: async () => {
      throw new Error('this dataset does not use fetch');
    },
  });

  const fresh = await store.get('ukmto-incidents');
  assert.equal(fresh.ok, true);
  assert.equal(fresh.stale, false);
  assert.equal(fresh.attribution, dataset.attribution);
  assert.deepEqual(ids(fresh.features), [
    'ukmto:0a1b2c3d-0001-4000-8000-00000000a001',
  ]);
  assert.ok(signals[0] instanceof AbortSignal);

  down = true;
  clock += dataset.refreshMs;
  const kept = await store.get('ukmto-incidents');
  assert.equal(signals.length, 2);
  assert.equal(kept.ok, false);
  assert.equal(kept.stale, true);
  assert.equal(kept.error, 'HTTP 403');
  assert.deepEqual(kept.features, fresh.features);
});
