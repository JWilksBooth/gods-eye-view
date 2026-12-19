import assert from 'node:assert/strict';
import test from 'node:test';
import zlib from 'node:zlib';
import {
  MARINE_USER_AGENT,
  MAX_PROPS,
  MAX_TEXT,
  boundsIntersect,
  cleanGeometry,
  cleanText,
  csvObjects,
  distinctFeatures,
  expectText,
  featureBounds,
  fetchArcgisFeatures,
  fetchMarineUpstream,
  finite,
  finiteWithin,
  geometryAnchor,
  joinSources,
  keepLongest,
  marineFeature,
  meanPosition,
  parseBbox,
  parseCsv,
  parseDms,
  parseTime,
  retryAfterMs,
  shapeLength,
  sourceId,
  unwrappedLons,
  unzipEntry,
  validLatLon,
  wrapLon,
} from './common.js';

const FEED = 'https://feeds.example.test/sea.json';
const json = (value, init) => new Response(JSON.stringify(value), init);

/** A fetch that never answers until its signal aborts, as a stalled host does. */
const stalled = (_url, options) =>
  new Promise((_resolve, reject) => {
    options.signal.addEventListener(
      'abort',
      () => reject(options.signal.reason),
      { once: true },
    );
  });

/**
 * A zip archive built in memory the way public data zips are laid out: local
 * headers and data, the central directory, then the end record. `streamed`
 * writes an entry as a streaming zipper does, with its sizes left out of the
 * local header.
 */
function zipArchive(entries, { comment = '' } = {}) {
  const locals = [];
  const directory = [];
  let offset = 0;
  for (const {
    name,
    data = '',
    method = 8,
    streamed = false,
    extra = '',
  } of entries) {
    const nameBytes = Buffer.from(name, 'utf8');
    const extraBytes = Buffer.from(extra, 'utf8');
    const raw = Buffer.from(data);
    const packed = method === 8 ? zlib.deflateRawSync(raw) : raw;
    const crc = zlib.crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(streamed ? 0x0008 : 0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(streamed ? 0 : crc, 14);
    local.writeUInt32LE(streamed ? 0 : packed.length, 18);
    local.writeUInt32LE(streamed ? 0 : raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(extraBytes.length, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(streamed ? 0x0008 : 0, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, extraBytes, packed);
    directory.push(central, nameBytes);
    offset +=
      local.length + nameBytes.length + extraBytes.length + packed.length;
  }
  const central = Buffer.concat(directory);
  const commentBytes = Buffer.from(comment, 'utf8');
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(commentBytes.length, 20);
  return Buffer.concat([...locals, central, end, commentBytes]);
}

// ── fetchMarineUpstream ───────────────────────────────────────────────────

test('an upstream read names the app, refuses redirects and parses JSON', async () => {
  const calls = [];
  const answer = await fetchMarineUpstream(FEED, {
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return json({ ports: 2 });
    },
  });

  assert.deepEqual(answer, { ports: 2 });
  assert.equal(calls.length, 1);
  const [{ url, options }] = calls;
  assert.equal(url, FEED);
  assert.equal(options.method, 'GET');
  assert.equal(options.redirect, 'error');
  assert.deepEqual(options.headers, {
    'User-Agent': MARINE_USER_AGENT,
    Accept: 'application/json, */*;q=0.5',
  });
  assert.equal('body' in options, false);
  assert.ok(options.signal instanceof AbortSignal);
  assert.equal(options.signal.aborted, false);
  // Public feeds are asked as an application: no address, no personal name.
  assert.match(MARINE_USER_AGENT, /^[a-z][a-z-]*\/\d+(\.\d+)*$/);
});

test('a text read asks for any type and returns the body as a string', async () => {
  let accept = null;
  const text = await fetchMarineUpstream(FEED, {
    json: false,
    fetchImpl: async (_url, options) => {
      accept = options.headers.Accept;
      return new Response('#STN LAT LON\n46026 37.750 -122.838\n');
    },
  });

  assert.equal(text, '#STN LAT LON\n46026 37.750 -122.838\n');
  assert.equal(accept, '*/*');
});

test('a bytes read returns the body untouched', async () => {
  const body = Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0xff, 0x80]);
  const bytes = await fetchMarineUpstream(FEED, {
    bytes: true,
    fetchImpl: async () => new Response(body),
  });

  assert.ok(bytes instanceof Uint8Array);
  assert.deepEqual([...bytes], [...body]);
});

test('a dataset may add headers, post a body and allow redirects', async () => {
  let seen = null;
  await fetchMarineUpstream(FEED, {
    method: 'POST',
    body: 'query=SELECT',
    redirect: 'follow',
    headers: {
      Accept: 'application/sparql-results+json',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    fetchImpl: async (_url, options) => {
      seen = options;
      return json({});
    },
  });

  assert.equal(seen.method, 'POST');
  assert.equal(seen.body, 'query=SELECT');
  assert.equal(seen.redirect, 'follow');
  assert.deepEqual(seen.headers, {
    'User-Agent': MARINE_USER_AGENT,
    Accept: 'application/sparql-results+json',
    'Content-Type': 'application/x-www-form-urlencoded',
  });
});

test('an upstream error status raises with the status and releases the body', async () => {
  let cancelled = 0;
  await assert.rejects(
    fetchMarineUpstream(FEED, {
      fetchImpl: async () => ({
        ok: false,
        status: 503,
        body: {
          cancel: async () => {
            cancelled += 1;
          },
        },
      }),
    }),
    { message: 'HTTP 503', status: 503 },
  );
  assert.equal(cancelled, 1);

  // A body that cannot be released still reports the status, not that failure.
  await assert.rejects(
    fetchMarineUpstream(FEED, {
      fetchImpl: async () => ({
        ok: false,
        status: 404,
        body: {
          cancel: async () => {
            throw new Error('stream already closed');
          },
        },
      }),
    }),
    { message: 'HTTP 404', status: 404 },
  );

  await assert.rejects(
    fetchMarineUpstream(FEED, {
      fetchImpl: async () => new Response('Maintenance', { status: 500 }),
    }),
    { message: 'HTTP 500', status: 500 },
  );
});

test('a refused read carries how long the source asks to be left alone', async () => {
  const wait = async (headers) => {
    try {
      await fetchMarineUpstream(FEED, {
        fetchImpl: async () => new Response('', { status: 429, headers }),
      });
    } catch (error) {
      assert.equal(error.status, 429);
      return error.retryAfterMs;
    }
    return assert.fail('a 429 is not an answer');
  };

  assert.equal(await wait({ 'Retry-After': '120' }), 120_000);
  assert.equal(await wait({}), null);
  assert.equal(await wait({ 'Retry-After': 'soon' }), null);

  const at = Date.parse('2026-12-18T12:00:00Z');
  assert.equal(retryAfterMs('Fri, 18 Dec 2026 12:05:00 GMT', at), 300_000);
  // A moment already past asks for no wait.
  assert.equal(retryAfterMs('Fri, 18 Dec 2026 11:00:00 GMT', at), null);
  assert.equal(retryAfterMs('0', at), null);
});

test('a body over the byte cap is refused, declared or not', async () => {
  const body = 'x'.repeat(64);

  await assert.rejects(
    fetchMarineUpstream(FEED, {
      json: false,
      maxBytes: 32,
      fetchImpl: async () =>
        new Response(body, { headers: { 'content-length': '64' } }),
    }),
    { code: 'RESPONSE_TOO_LARGE' },
  );

  // No declared length: the cap is enforced while the body streams.
  for (const mode of [{ json: false }, { bytes: true }]) {
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(body));
        controller.close();
      },
    });
    await assert.rejects(
      fetchMarineUpstream(FEED, {
        ...mode,
        maxBytes: 32,
        fetchImpl: async () => new Response(stream),
      }),
      { code: 'RESPONSE_TOO_LARGE' },
    );
  }

  assert.equal(
    await fetchMarineUpstream(FEED, {
      json: false,
      maxBytes: 64,
      fetchImpl: async () => new Response(body),
    }),
    body,
  );
});

test('a body that is not JSON raises instead of answering', async () => {
  await assert.rejects(
    fetchMarineUpstream(FEED, {
      fetchImpl: async () => new Response('<html>Maintenance</html>'),
    }),
    SyntaxError,
  );
});

test("a caller's abort reaches the upstream request", async () => {
  const caller = new AbortController();
  let seen = null;
  const pending = fetchMarineUpstream(FEED, {
    signal: caller.signal,
    fetchImpl: (url, options) => {
      seen = options.signal;
      return stalled(url, options);
    },
  });

  assert.equal(seen.aborted, false);
  caller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(seen.aborted, true);
});

test('an upstream that never answers is cut off at the deadline', async () => {
  await assert.rejects(
    fetchMarineUpstream(FEED, { timeoutMs: 10, fetchImpl: stalled }),
    { name: 'TimeoutError' },
  );
});

test('the deadline also covers a body that stalls after the headers', async () => {
  await assert.rejects(
    fetchMarineUpstream(FEED, {
      json: false,
      timeoutMs: 10,
      fetchImpl: async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('#STN LAT'));
            },
          }),
        ),
    }),
    { name: 'TimeoutError' },
  );
});

// ── unzipEntry ────────────────────────────────────────────────────────────

test('unzipEntry reads deflated and stored entries by name', () => {
  const csv = 'Main Port Name,Latitude,Longitude\r\nOakland,37.8,-122.3\r\n';
  const archive = zipArchive([
    { name: 'ReadMe.txt', data: 'World Port Index', method: 0 },
    { name: 'UpdatedPub150.csv', data: csv, method: 8 },
  ]);

  assert.equal(
    unzipEntry(archive, /UpdatedPub150\.csv$/i).toString('utf8'),
    csv,
  );
  assert.equal(
    unzipEntry(archive, /readme\.txt$/i).toString('utf8'),
    'World Port Index',
  );
  assert.ok(Buffer.isBuffer(unzipEntry(archive, /\.csv$/)));
});

test('unzipEntry takes the first matching file and never a folder', () => {
  const archive = zipArchive([
    { name: 'MODU.csv/', method: 0 },
    { name: 'export/', method: 0 },
    { name: 'export/MODU.csv', data: 'first' },
    { name: 'backup/MODU.csv', data: 'second' },
  ]);

  assert.equal(unzipEntry(archive, /MODU\.csv$/i).toString('utf8'), 'first');
  assert.equal(unzipEntry(archive, /MODU\.csv\/?$/i).toString('utf8'), 'first');
  assert.equal(unzipEntry(archive, /^backup\//).toString('utf8'), 'second');
});

test('unzipEntry answers null when no entry matches', () => {
  const archive = zipArchive([{ name: 'notes.txt', data: 'nothing here' }]);

  assert.equal(unzipEntry(archive, /\.csv$/i), null);
  assert.equal(unzipEntry(zipArchive([]), /\.csv$/i), null);
});

test('unzipEntry reads an archive that is a view into a larger buffer', () => {
  const archive = zipArchive([{ name: 'data.csv', data: 'a,b\n1,2\n' }]);
  const padded = new Uint8Array(archive.length + 64).fill(0x41);
  padded.set(archive, 40);
  const view = new Uint8Array(padded.buffer, 40, archive.length);

  assert.equal(unzipEntry(view, /data\.csv$/).toString('utf8'), 'a,b\n1,2\n');
});

test('unzipEntry tolerates an archive comment, extra fields and streamed entries', () => {
  const archive = zipArchive(
    [
      {
        name: 'data.csv',
        data: 'id,name\n1,North Sea\n',
        streamed: true,
        extra: 'UT\u0005\u0000\u0003abcd',
      },
    ],
    { comment: 'Generated for public release' },
  );

  // Sizes come from the central directory, so an entry whose local header
  // carries zeros (written before its size was known) still reads whole.
  assert.equal(
    unzipEntry(archive, /data\.csv$/).toString('utf8'),
    'id,name\n1,North Sea\n',
  );
});

test('unzipEntry refuses bytes that are not a zip archive', () => {
  for (const bytes of [
    Buffer.alloc(0),
    Buffer.from('PK'),
    Buffer.from('<html><body>Service unavailable</body></html>'),
    Buffer.alloc(4096, 0x20),
  ])
    assert.throws(() => unzipEntry(bytes, /./), {
      message: 'Not a zip archive',
    });
});

test('unzipEntry refuses a damaged directory, entry or unknown method', () => {
  const build = () =>
    zipArchive([{ name: 'data.csv', data: 'a,b\n1,2\n', method: 0 }]);
  const localLength = 30 + 'data.csv'.length + 'a,b\n1,2\n'.length;

  const badDirectory = build();
  badDirectory.writeUInt32LE(0xdeadbeef, localLength);
  assert.throws(() => unzipEntry(badDirectory, /data/), {
    message: 'Corrupt zip directory',
  });

  // An end record that points past the end of the file.
  const badOffset = build();
  badOffset.writeUInt32LE(badOffset.length + 10, badOffset.length - 22 + 16);
  assert.throws(() => unzipEntry(badOffset, /data/), {
    message: 'Corrupt zip directory',
  });

  const badEntry = build();
  badEntry.writeUInt32LE(0xdeadbeef, 0);
  assert.throws(() => unzipEntry(badEntry, /data/), {
    message: 'Corrupt zip entry',
  });

  // Method 12 is bzip2: nothing a sea dataset is published in.
  const badMethod = build();
  badMethod.writeUInt16LE(12, localLength + 10);
  assert.throws(() => unzipEntry(badMethod, /data/), {
    message: 'Unsupported zip method 12',
  });

  // A damaged entry that is not the one asked for does not matter.
  assert.equal(unzipEntry(badMethod, /other/), null);
});

test('unzipEntry refuses an entry that claims to unpack past its limit', () => {
  const archive = zipArchive([{ name: 'data.csv', data: 'a,b\n' }]);
  const centralOffset = archive.readUInt32LE(archive.length - 22 + 16);
  archive.writeUInt32LE(64 * 1024 * 1024 + 1, centralOffset + 24);

  assert.throws(() => unzipEntry(archive, /data/), {
    message: 'Zip entry too large',
  });
});

test('unzipEntry raises on a deflated entry that is cut short', () => {
  const archive = zipArchive([
    { name: 'data.csv', data: 'North Sea,'.repeat(200) },
  ]);
  const centralOffset = archive.readUInt32LE(archive.length - 22 + 16);
  // Halve the packed size the directory declares.
  archive.writeUInt32LE(
    Math.floor(archive.readUInt32LE(centralOffset + 20) / 2),
    centralOffset + 20,
  );

  assert.throws(() => unzipEntry(archive, /data/));
});

// ── Text and numbers ──────────────────────────────────────────────────────

test('cleanText trims, collapses whitespace and control characters', () => {
  assert.equal(cleanText('  Port  of\tOakland \r\n'), 'Port of Oakland');
  assert.equal(cleanText('Tyra\u0000West\u001f\u007fC'), 'Tyra West C');
  assert.equal(cleanText('Gulf\u00a0\u00a0of\u2003Mexico'), 'Gulf of Mexico');
  assert.equal(cleanText(0), '0');
  assert.equal(cleanText(12.5), '12.5');
  assert.equal(cleanText(false), 'false');
  for (const empty of [null, undefined, '', '   ', '\u0000\n\t'])
    assert.equal(cleanText(empty), null);
});

test('cleanText caps a long value with an ellipsis inside the limit', () => {
  assert.equal(cleanText('abcdef', 5), 'abcd…');
  assert.equal(cleanText('abcde', 5), 'abcde');

  const exact = 'x'.repeat(MAX_TEXT);
  assert.equal(cleanText(exact), exact);
  const capped = cleanText('x'.repeat(MAX_TEXT + 50));
  assert.equal(capped.length, MAX_TEXT);
  assert.ok(capped.endsWith('…'));
});

test('finite reads numbers and numeric text, and nothing else', () => {
  for (const [input, expected] of [
    [0, 0],
    [-12.5, -12.5],
    ['0', 0],
    ['37.75', 37.75],
    ['-122.838', -122.838],
    [' 12.5 ', 12.5],
    ['1e3', 1000],
  ])
    assert.equal(finite(input), expected, JSON.stringify(input));

  for (const input of [
    null,
    undefined,
    '',
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    'MM',
    'n/a',
    '12abc',
    'NaN',
    'Infinity',
    {},
  ])
    assert.equal(finite(input), null, String(input));
});

test('finiteWithin keeps a number between its bounds, both included', () => {
  for (const [input, expected] of [
    [-2.5, -2.5],
    ['12.9', 12.9],
    [0, 0],
    [40, 40],
    [40.1, null],
    [-26.4, null],
    ['', null],
    [null, null],
    ['MM', null],
  ])
    assert.equal(finiteWithin(input, -2.5, 40), expected, String(input));
});

test('a blank cell is not the number zero', () => {
  assert.equal(finite(' '), null);
  assert.equal(finite('\t'), null);
  // World Port Index cells that hold nothing are a single space.
  assert.equal(
    marineFeature({ id: 'wpi:1', kind: 'small', lat: ' ', lon: ' ' }),
    null,
  );
});

test('validLatLon accepts only finite numbers on the globe', () => {
  assert.equal(validLatLon(0, 0), true);
  assert.equal(validLatLon(90, 180), true);
  assert.equal(validLatLon(-90, -180), true);
  assert.equal(validLatLon(37.8, -122.4), true);

  assert.equal(validLatLon(90.0001, 0), false);
  assert.equal(validLatLon(-90.0001, 0), false);
  assert.equal(validLatLon(0, 180.0001), false);
  assert.equal(validLatLon(0, -180.0001), false);
  assert.equal(validLatLon(Number.NaN, 0), false);
  assert.equal(validLatLon(0, Number.POSITIVE_INFINITY), false);
  assert.equal(validLatLon('37.8', '-122.4'), false);
  assert.equal(validLatLon(null, null), false);
});

test('wrapLon folds any longitude onto the globe', () => {
  for (const [input, expected] of [
    [0, 0],
    [-122.5, -122.5],
    [179.5, 179.5],
    [-179.5, -179.5],
    [190, -170],
    [-190, 170],
    [360, 0],
    [365, 5],
    [-365, -5],
    [725, 5],
  ])
    assert.equal(wrapLon(input), expected, String(input));

  // The antimeridian is one line whichever sign it is given.
  assert.equal(Math.abs(wrapLon(180)), 180);
  assert.equal(Math.abs(wrapLon(-180)), 180);
  assert.equal(Math.abs(wrapLon(540)), 180);

  assert.ok(Number.isNaN(wrapLon(Number.NaN)));
  assert.equal(wrapLon(Number.POSITIVE_INFINITY), Number.POSITIVE_INFINITY);
  assert.equal(wrapLon(null), null);
});

// ── Geometry ──────────────────────────────────────────────────────────────

test('cleanGeometry keeps lines as paths and polygons as outer rings', () => {
  assert.deepEqual(
    cleanGeometry({
      type: 'LineString',
      coordinates: [
        [2.5, 54.1],
        [3.25, 54.6],
      ],
    }),
    {
      type: 'lines',
      paths: [
        [
          [2.5, 54.1],
          [3.25, 54.6],
        ],
      ],
    },
  );

  assert.deepEqual(
    cleanGeometry({
      type: 'MultiLineString',
      coordinates: [
        [
          [0, 0],
          [1, 1],
        ],
        [
          [5, 5],
          [6, 6],
          [7, 5],
        ],
      ],
    }),
    {
      type: 'lines',
      paths: [
        [
          [0, 0],
          [1, 1],
        ],
        [
          [5, 5],
          [6, 6],
          [7, 5],
        ],
      ],
    },
  );

  const outer = [
    [0, 0],
    [4, 0],
    [4, 4],
    [0, 0],
  ];
  const hole = [
    [1, 1],
    [2, 1],
    [2, 2],
    [1, 1],
  ];
  assert.deepEqual(
    cleanGeometry({ type: 'Polygon', coordinates: [outer, hole] }),
    { type: 'areas', rings: [outer] },
  );

  const second = [
    [10, 10],
    [12, 10],
    [12, 12],
    [10, 10],
  ];
  assert.deepEqual(
    cleanGeometry({
      type: 'MultiPolygon',
      coordinates: [[outer, hole], [second]],
    }),
    { type: 'areas', rings: [outer, second] },
  );
});

test('cleanGeometry answers null for anything it cannot draw', () => {
  for (const geometry of [
    null,
    undefined,
    {},
    { type: 'Point', coordinates: [1, 2] },
    { type: 'MultiPoint', coordinates: [[1, 2]] },
    { type: 'GeometryCollection', geometries: [] },
    { type: 'LineString' },
    { type: 'LineString', coordinates: [] },
    { type: 'LineString', coordinates: [[1, 2]] },
    { type: 'Polygon', coordinates: [] },
    { type: 'MultiPolygon' },
    { type: 'MultiLineString', coordinates: [null, 'x', [[1, 2]]] },
  ])
    assert.equal(cleanGeometry(geometry), null, JSON.stringify(geometry));
});

test('cleanGeometry rounds vertices and drops the ones off the globe', () => {
  assert.deepEqual(
    cleanGeometry({
      type: 'LineString',
      coordinates: [
        [4.123456789, 55.987654321, 12],
        ['west', 5],
        [undefined, 5],
        ['5.5', '56.25'],
        [200, 10],
        [6, 95],
        'junk',
        null,
        [7, 57],
      ],
    }),
    {
      type: 'lines',
      paths: [
        [
          [4.12346, 55.98765],
          [5.5, 56.25],
          [7, 57],
        ],
      ],
    },
  );

  // A part left with a single usable vertex is not a line.
  assert.deepEqual(
    cleanGeometry({
      type: 'MultiLineString',
      coordinates: [
        [
          [1, 1],
          [999, 999],
        ],
        [
          [2, 2],
          [3, 3],
        ],
      ],
    }),
    {
      type: 'lines',
      paths: [
        [
          [2, 2],
          [3, 3],
        ],
      ],
    },
  );
});

test('cleanGeometry drops a vertex with a null ordinate', () => {
  assert.deepEqual(
    cleanGeometry({
      type: 'LineString',
      coordinates: [
        [2, 56],
        [null, null],
        [null, 56.5],
        [3, 57],
      ],
    }),
    {
      type: 'lines',
      paths: [
        [
          [2, 56],
          [3, 57],
        ],
      ],
    },
  );
});

test('cleanGeometry thins a dense line to its budget and keeps both ends', () => {
  const dense = Array.from({ length: 10_001 }, (_, index) => [
    index * 0.001,
    10,
  ]);
  const { paths } = cleanGeometry(
    { type: 'LineString', coordinates: dense },
    { maxVertices: 100 },
  );

  assert.equal(paths.length, 1);
  assert.ok(paths[0].length <= 101, `${paths[0].length} vertices kept`);
  assert.ok(paths[0].length >= 50);
  assert.deepEqual(paths[0][0], [0, 10]);
  assert.deepEqual(paths[0].at(-1), [10, 10]);
  // Evenly thinned: no gap is wider than the rest.
  const gaps = paths[0]
    .slice(1)
    .map((point, index) => point[0] - paths[0][index][0]);
  assert.ok(Math.max(...gaps) <= 0.102);

  // A shape inside its budget is left alone.
  const sparse = dense.slice(0, 100);
  assert.equal(
    cleanGeometry(
      { type: 'LineString', coordinates: sparse },
      { maxVertices: 100 },
    ).paths[0].length,
    100,
  );
});

test('cleanGeometry holds one feature to a hard vertex ceiling', () => {
  const huge = Array.from({ length: 50_001 }, (_, index) => [
    index * 0.001,
    -20,
  ]);
  const { paths } = cleanGeometry(
    { type: 'LineString', coordinates: huge },
    { maxVertices: 1e9 },
  );

  assert.ok(paths[0].length <= 20_000, `${paths[0].length} vertices kept`);
  assert.deepEqual(paths[0].at(-1), [50, -20]);
});

test('a shape of many short parts stays inside its vertex budget', () => {
  const parts = Array.from({ length: 3000 }, (_, index) => [
    [index * 0.01, 0],
    [index * 0.01, 0.5],
    [index * 0.01, 1],
  ]);
  const shape = cleanGeometry(
    { type: 'MultiLineString', coordinates: parts },
    { maxVertices: 4000 },
  );
  const vertices = shape.paths.reduce((sum, path) => sum + path.length, 0);

  assert.ok(vertices <= 4000, `${vertices} vertices kept for a 4000 budget`);
});

test('cleanGeometry drops vertices inside the tolerance but never the last', () => {
  assert.deepEqual(
    cleanGeometry(
      {
        type: 'LineString',
        coordinates: [
          [0, 0],
          [0.0004, 0.0004],
          [0.0008, 0.0002],
          [0.5, 0.5],
          [0.5002, 0.5002],
        ],
      },
      { tolerance: 0.001 },
    ),
    {
      type: 'lines',
      paths: [
        [
          [0, 0],
          [0.5, 0.5],
          [0.5002, 0.5002],
        ],
      ],
    },
  );

  // A step that is small on one axis only is still a visible move.
  assert.equal(
    cleanGeometry(
      {
        type: 'LineString',
        coordinates: [
          [0, 0],
          [0.0004, 0.5],
          [0.0008, 1],
        ],
      },
      { tolerance: 0.001 },
    ).paths[0].length,
    3,
  );
});

test('geometryAnchor sits on the middle of the longest line', () => {
  assert.deepEqual(
    geometryAnchor({
      type: 'lines',
      paths: [
        [
          [0, 0],
          [1, 1],
        ],
        [
          [10, 50],
          [11, 51],
          [12, 52],
          [13, 53],
          [14, 54],
        ],
      ],
    }),
    { lon: 12, lat: 52 },
  );
});

test('geometryAnchor sits inside the largest ring of an area', () => {
  const anchor = geometryAnchor({
    type: 'areas',
    rings: [
      [
        [100, 0],
        [101, 0],
        [100, 1],
        [100, 0],
      ],
      [
        [0, 50],
        [2, 50],
        [2, 51],
        [2, 52],
        [0, 52],
        [0, 51],
        [0, 50],
      ],
    ],
  });

  assert.ok(anchor.lon > 0 && anchor.lon < 2, `lon ${anchor.lon}`);
  assert.ok(anchor.lat > 50 && anchor.lat < 52, `lat ${anchor.lat}`);
  assert.ok(Math.hypot(anchor.lon - 1, anchor.lat - 51) < 0.5);
});

test('a shape across the antimeridian is placed where it is drawn', () => {
  // A box from 178°E to 178°W, not one around the Atlantic.
  const ring = [
    [178, 30],
    [-178, 30],
    [-178, 28],
    [178, 28],
  ];
  assert.deepEqual(unwrappedLons(ring), [178, 182, 182, 178]);
  assert.deepEqual(meanPosition(ring), { lon: -180, lat: 29 });
  assert.deepEqual(geometryAnchor({ type: 'areas', rings: [ring] }), {
    lon: -180,
    lat: 29,
  });

  // Any starting turn gives the same place.
  assert.deepEqual(unwrappedLons(ring, -182), [-182, -178, -178, -182]);
  assert.equal(
    meanPosition([
      [-179, 10],
      [177, 12],
    ]).lon,
    179,
  );
  assert.deepEqual(meanPosition([[58.98, 15.16]]), { lon: 58.98, lat: 15.16 });
  assert.equal(meanPosition([]), null);
  assert.equal(meanPosition(null), null);
});

test('geometryAnchor answers null when there is nothing to anchor to', () => {
  for (const geometry of [
    null,
    undefined,
    {},
    { type: 'lines', paths: [] },
    { type: 'areas', rings: [] },
  ])
    assert.equal(geometryAnchor(geometry), null);
});

test('featureBounds covers a shape, or just the point of a feature without one', () => {
  assert.deepEqual(
    featureBounds({ lat: 1.3, lon: 103.8 }),
    [103.8, 1.3, 103.8, 1.3],
  );
  assert.deepEqual(
    featureBounds({
      lat: 0,
      lon: 0,
      geometry: {
        type: 'lines',
        paths: [
          [
            [1, 2],
            [3, -4],
          ],
          [
            [-5, 6],
            [0, 0],
          ],
        ],
      },
    }),
    [-5, -4, 3, 6],
  );
  assert.deepEqual(
    featureBounds({
      lat: 54,
      lon: 3,
      geometry: {
        type: 'areas',
        rings: [
          [
            [2, 53],
            [4, 53],
            [4, 55],
            [2, 53],
          ],
        ],
      },
    }),
    [2, 53, 4, 55],
  );
  assert.deepEqual(
    featureBounds({ lat: 9, lon: 8, geometry: { type: 'areas', rings: [] } }),
    [8, 9, 8, 9],
  );
});

test('shapeLength adds every segment of every part', () => {
  assert.equal(
    shapeLength({
      geometry: {
        type: 'lines',
        paths: [
          [
            [0, 0],
            [3, 4],
          ],
          [
            [0, 0],
            [0, 1],
            [1, 1],
          ],
        ],
      },
    }),
    7,
  );
  assert.equal(
    shapeLength({
      geometry: {
        type: 'areas',
        rings: [
          [
            [0, 0],
            [2, 0],
            [2, 2],
            [0, 2],
            [0, 0],
          ],
        ],
      },
    }),
    8,
  );
  assert.equal(shapeLength({ lat: 1, lon: 1 }), 0);
  assert.equal(shapeLength(null), 0);
});

test('keepLongest keeps the longest shapes, longest first', () => {
  const line = (id, length) => ({
    id,
    geometry: {
      type: 'lines',
      paths: [
        [
          [0, 0],
          [length, 0],
        ],
      ],
    },
  });
  const lines = [
    line('jumper', 1),
    line('trunk-a', 5),
    line('spur', 3),
    line('trunk-b', 5),
    line('stub', 2),
  ];

  assert.deepEqual(
    keepLongest(lines, 3).map((feature) => feature.id),
    ['trunk-a', 'trunk-b', 'spur'],
  );
  // A view that already holds few enough lines keeps them all, in order.
  assert.equal(keepLongest(lines, 5), lines);
  assert.equal(keepLongest(lines, 50), lines);
  assert.deepEqual(keepLongest(lines, 0), []);
  assert.deepEqual(keepLongest([], 3), []);
  // The input is never reordered.
  assert.equal(lines[0].id, 'jumper');
});

test('boundsIntersect is true for overlapping, nested and touching boxes', () => {
  const box = [0, 0, 10, 10];

  assert.equal(boundsIntersect(box, [5, 5, 15, 15]), true);
  assert.equal(boundsIntersect(box, [2, 2, 3, 3]), true);
  assert.equal(boundsIntersect([2, 2, 3, 3], box), true);
  assert.equal(boundsIntersect(box, [10, 10, 20, 20]), true);
  assert.equal(boundsIntersect(box, [4, 4, 4, 4]), true);

  assert.equal(boundsIntersect(box, [10.01, 0, 20, 10]), false);
  assert.equal(boundsIntersect(box, [-20, 0, -0.01, 10]), false);
  assert.equal(boundsIntersect(box, [0, 10.01, 10, 20]), false);
  assert.equal(boundsIntersect(box, [0, -20, 10, -0.01]), false);
});

test('a shape across the antimeridian is found from either side of it', () => {
  const zone = featureBounds({
    lat: 29,
    lon: 180,
    geometry: {
      type: 'areas',
      rings: [
        [
          [178, 30],
          [-178, 30],
          [-178, 28],
          [178, 28],
        ],
      ],
    },
  });
  // Four degrees wide, not 356.
  assert.deepEqual(zone, [178, 28, 182, 30]);

  assert.equal(boundsIntersect(zone, [170, 20, 179, 40]), true);
  assert.equal(boundsIntersect(zone, [-179, 20, -170, 40]), true);
  assert.equal(boundsIntersect(zone, [-30, 20, 30, 40]), false);
  // A view that itself runs past 180 degrees.
  assert.equal(boundsIntersect([-179, 0, -178, 10], [170, 0, 190, 10]), true);
  assert.equal(boundsIntersect([-160, 0, -150, 10], [170, 0, 190, 10]), false);
});

test('parseBbox reads west,south,east,north and refuses anything else', () => {
  assert.deepEqual(parseBbox('-10,40,6,52'), [-10, 40, 6, 52]);
  assert.deepEqual(
    parseBbox(' -10 , 40.5 , 6 , 52.25 '),
    [-10, 40.5, 6, 52.25],
  );
  assert.deepEqual(parseBbox('-180,-90,180,90'), [-180, -90, 180, 90]);

  for (const text of [
    null,
    undefined,
    '',
    '1,2,3',
    '1,2,3,4,5',
    'west,south,east,north',
    '1,2,3,north',
    // Zero or negative size.
    '0,0,0,0',
    '6,40,-10,52',
    '-10,52,6,40',
    '-10,40,-10,52',
    // Off the globe.
    '-181,40,6,52',
    '-10,40,181,52',
    '-10,-91,6,52',
    '-10,40,6,91',
    // A box across the antimeridian is not one box here.
    '170,-10,-170,10',
  ])
    assert.equal(parseBbox(text), null, String(text));
});

test('parseBbox reads a box across the antimeridian only when asked to', () => {
  const crossing = { crossing: true };
  // Its east edge comes back past 180, as a shape's bounds do.
  assert.deepEqual(
    parseBbox('170,-30,-170,-10', crossing),
    [170, -30, 190, -10],
  );
  assert.equal(parseBbox('170,-30,-170,-10'), null);
  assert.deepEqual(parseBbox('-10,40,6,52', crossing), [-10, 40, 6, 52]);
  assert.equal(parseBbox('170,-10,-170,-30', crossing), null);
  assert.equal(parseBbox('190,-30,-170,-10', crossing), null);
  assert.equal(parseBbox('170,-30,170,-10', crossing), null);
});

test('parseBbox refuses a box with a missing number', () => {
  assert.equal(parseBbox('-10,,10,5'), null);
  assert.equal(parseBbox(',,,'), null);
  assert.equal(parseBbox('-10, ,10,5'), null);
});

// ── The feature record ────────────────────────────────────────────────────

test('marineFeature builds the normalized record', () => {
  assert.deepEqual(
    marineFeature({
      id: 'ndbc:46026',
      kind: 'buoy',
      name: '  46026 ·  San Francisco ',
      lat: '37.7501249',
      lon: '-122.8380051',
      time: Date.UTC(2026, 11, 18, 22, 0),
      url: 'https://www.ndbc.noaa.gov/station_page.php?station=46026',
      props: { station: '46026', waveHeight: 2.4, owner: ' NDBC ' },
    }),
    {
      id: 'ndbc:46026',
      kind: 'buoy',
      name: '46026 · San Francisco',
      lat: 37.75012,
      lon: -122.83801,
      time: Date.UTC(2026, 11, 18, 22, 0),
      url: 'https://www.ndbc.noaa.gov/station_page.php?station=46026',
      props: { station: '46026', waveHeight: 2.4, owner: 'NDBC' },
    },
  );

  // The optional parts are left out, not sent empty.
  assert.deepEqual(marineFeature({ id: 'p:1', lat: 1.25, lon: 103.75 }), {
    id: 'p:1',
    kind: 'other',
    name: null,
    lat: 1.25,
    lon: 103.75,
    props: {},
  });
});

test('marineFeature refuses a record with no usable position', () => {
  for (const position of [
    {},
    { lat: 12 },
    { lon: 12 },
    { lat: null, lon: null },
    { lat: '', lon: '' },
    { lat: 'north', lon: 'east' },
    { lat: 91, lon: 0 },
    { lat: -90.5, lon: 0 },
    { lat: Number.NaN, lon: 0 },
    { lat: 0, lon: Number.POSITIVE_INFINITY },
  ])
    assert.equal(
      marineFeature({ id: 'x:1', kind: 'buoy', ...position }),
      null,
      JSON.stringify(position),
    );
});

test('marineFeature folds a longitude past the antimeridian', () => {
  assert.equal(marineFeature({ id: 'x:1', lat: -17, lon: 190 }).lon, -170);
  assert.equal(marineFeature({ id: 'x:1', lat: -17, lon: -185.5 }).lon, 174.5);
  assert.equal(
    Math.abs(marineFeature({ id: 'x:1', lat: -17, lon: 180 }).lon),
    180,
  );
});

test('sourceId names a record only when the source did', () => {
  assert.equal(sourceId('wpi', 12190), 'wpi:12190');
  assert.equal(
    sourceId('ukmto', ' 250 ', 1797537960000),
    'ukmto:250:1797537960000',
  );
  // Zero is a number like any other.
  assert.equal(sourceId('us-aton', 0), 'us-aton:0');

  for (const missing of [undefined, null, '', '   '])
    assert.equal(sourceId('wpi', missing), null, JSON.stringify(missing));
  assert.equal(sourceId('ukmto', 250, undefined), null);
  assert.equal(sourceId('wpi'), null);
});

test('distinctFeatures numbers the records that share an id', () => {
  const record = (id, name) => ({ id, name });

  assert.deepEqual(
    distinctFeatures([
      record('a', 'first'),
      null,
      record('b', 'only'),
      record('a', 'second'),
      undefined,
      record('a', 'third'),
    ]),
    [
      record('a', 'first'),
      record('b', 'only'),
      record('a:2', 'second'),
      record('a:3', 'third'),
    ],
  );
  assert.deepEqual(distinctFeatures([]), []);
});

test('marineFeature refuses a record without an id', () => {
  for (const id of [undefined, null, '', '   ', '\n'])
    assert.equal(marineFeature({ id, lat: 1, lon: 1 }), null, String(id));

  assert.equal(marineFeature({ id: 0, lat: 1, lon: 1 }).id, '0');
  assert.equal(
    marineFeature({ id: '  wpi:8210 ', lat: 1, lon: 1 }).id,
    'wpi:8210',
  );
  const long = marineFeature({ id: 'k'.repeat(300), lat: 1, lon: 1 }).id;
  assert.equal(long.length, 120);
});

test('marineFeature bounds kind, name, link and time', () => {
  const feature = marineFeature({
    id: 'x:1',
    kind: 'k'.repeat(80),
    name: 'n'.repeat(400),
    lat: 1,
    lon: 1,
  });
  assert.equal(feature.kind.length, 40);
  assert.equal(feature.name.length, 160);

  const blank = marineFeature({
    id: 'x:1',
    kind: ' ',
    name: ' ',
    lat: 1,
    lon: 1,
  });
  assert.equal(blank.kind, 'other');
  assert.equal(blank.name, null);

  const link = (url) => marineFeature({ id: 'x:1', lat: 1, lon: 1, url }).url;
  assert.equal(
    link('https://example.test/port/1'),
    'https://example.test/port/1',
  );
  assert.equal(link(' HTTPS://EXAMPLE.TEST/a '), 'HTTPS://EXAMPLE.TEST/a');
  for (const url of [
    'http://example.test/plain',
    'javascript:alert(1)',
    '//example.test/relative',
    'example.test',
    '',
    null,
  ])
    assert.equal(link(url), undefined, String(url));

  const time = (value) =>
    marineFeature({ id: 'x:1', lat: 1, lon: 1, time: value }).time;
  assert.equal(time(1_797_552_000_000), 1_797_552_000_000);
  assert.equal(time(-252_460_800_000), -252_460_800_000);
  for (const value of [
    null,
    undefined,
    Number.NaN,
    '2026-12-18',
    '1797552000000',
  ])
    assert.equal(time(value), undefined, String(value));
});

test('a cell that says nothing is not shown as if it did', () => {
  const said = (value) =>
    marineFeature({ id: 'a:1', kind: 'x', lat: 1, lon: 1, props: { value } })
      .props.value;
  for (const blank of [
    'N/A',
    'n.a.',
    'Unknown',
    'UNKNOWN',
    'null',
    '<Null>',
    'Not applicable',
    '-',
    '---',
    '?',
    '.',
  ])
    assert.equal(said(blank), undefined, blank);
  // A harbor without shelter, Namibia's code, and words that start alike.
  for (const meant of ['None', 'NA', 'Unknown wreck', 'Nullarbor', '-4 m'])
    assert.equal(said(meant), meant);
});

test('marineFeature keeps short, flat props and drops the empty ones', () => {
  const { props } = marineFeature({
    id: 'x:1',
    lat: 1,
    lon: 1,
    props: {
      depth: 0,
      draft: 12.5,
      lit: false,
      manned: true,
      country: '  Norway ',
      note: 'x'.repeat(MAX_TEXT + 100),
      blank: '',
      spaces: '   ',
      missing: null,
      absent: undefined,
      nan: Number.NaN,
      infinite: Number.POSITIVE_INFINITY,
    },
  });

  assert.deepEqual(Object.keys(props), [
    'depth',
    'draft',
    'lit',
    'manned',
    'country',
    'note',
  ]);
  assert.equal(props.depth, 0);
  assert.equal(props.draft, 12.5);
  assert.equal(props.lit, false);
  assert.equal(props.manned, true);
  assert.equal(props.country, 'Norway');
  assert.equal(props.note.length, MAX_TEXT);

  assert.deepEqual(
    marineFeature({ id: 'x:1', lat: 1, lon: 1, props: null }).props,
    {},
  );
});

test('marineFeature keeps at most the first forty props that hold a value', () => {
  const many = {};
  for (let index = 0; index < 60; index += 1)
    many[`p${index}`] = index % 10 === 0 ? null : index;
  const { props } = marineFeature({ id: 'x:1', lat: 1, lon: 1, props: many });

  assert.equal(Object.keys(props).length, MAX_PROPS);
  assert.equal('p0' in props, false);
  assert.equal(props.p1, 1);
  // Empty values do not use up the allowance: 40 kept from the first 44.
  assert.equal(props.p44, 44);
  assert.equal('p45' in props, false);
});

test('marineFeature takes its position from its shape when it has no point', () => {
  const line = {
    type: 'LineString',
    coordinates: [
      [2, 56],
      [2.5, 56.5],
      [3, 57],
    ],
  };
  assert.deepEqual(
    marineFeature({ id: 'pipe:1', kind: 'gas', geometry: line }),
    {
      id: 'pipe:1',
      kind: 'gas',
      name: null,
      lat: 56.5,
      lon: 2.5,
      geometry: { type: 'lines', paths: [line.coordinates] },
      props: {},
    },
  );

  // Half a point is no point: the shape places the feature.
  const half = marineFeature({ id: 'pipe:1', lat: 10, geometry: line });
  assert.equal(half.lat, 56.5);
  assert.equal(half.lon, 2.5);

  // A point of its own wins, and the shape is still drawn.
  const own = marineFeature({ id: 'pipe:1', lat: 60, lon: 5, geometry: line });
  assert.equal(own.lat, 60);
  assert.equal(own.lon, 5);
  assert.equal(own.geometry.type, 'lines');

  // An undrawable shape leaves a pointless record with nothing.
  assert.equal(
    marineFeature({
      id: 'pipe:1',
      geometry: { type: 'LineString', coordinates: [[2, 56]] },
    }),
    null,
  );
  // And a pointed one with just its point.
  assert.equal(
    'geometry' in
      marineFeature({
        id: 'pipe:1',
        lat: 60,
        lon: 5,
        geometry: { type: 'LineString', coordinates: [[2, 56]] },
      }),
    false,
  );
});

test('marineFeature passes its geometry options through', () => {
  const dense = Array.from({ length: 2001 }, (_, index) => [index * 0.001, 56]);
  const feature = marineFeature({
    id: 'pipe:1',
    geometry: { type: 'LineString', coordinates: dense },
    geometryOptions: { maxVertices: 50 },
  });

  assert.ok(feature.geometry.paths[0].length <= 51);
  assert.deepEqual(feature.geometry.paths[0].at(-1), [2, 56]);
});

// ── CSV ───────────────────────────────────────────────────────────────────

test('parseCsv reads quoted commas, doubled quotes and line breaks', () => {
  assert.deepEqual(
    parseCsv(
      'id,name,note\r\n1,"Oakland, CA","the ""outer"" harbor"\n2,,\r3,"two\nlines",z',
    ),
    [
      ['id', 'name', 'note'],
      ['1', 'Oakland, CA', 'the "outer" harbor'],
      ['2', '', ''],
      ['3', 'two\nlines', 'z'],
    ],
  );
});

test('parseCsv takes a quote inside a cell for text', () => {
  assert.deepEqual(parseCsv('id,gear\n1,6" chain\n2,"8"" rope, worn"\n'), [
    ['id', 'gear'],
    ['1', '6" chain'],
    ['2', '8" rope, worn'],
  ]);
});

test('parseCsv skips blank lines and keeps a trailing empty cell', () => {
  assert.deepEqual(parseCsv('a,b\n\n\r\n1,2\n'), [
    ['a', 'b'],
    ['1', '2'],
  ]);
  assert.deepEqual(parseCsv('a,b\nc,'), [
    ['a', 'b'],
    ['c', ''],
  ]);
  assert.deepEqual(parseCsv('only'), [['only']]);
  for (const empty of ['', null, undefined, '\n\r\n'])
    assert.deepEqual(parseCsv(empty), []);
});

test('parseCsv stops at its row limit and honours another delimiter', () => {
  assert.deepEqual(parseCsv('a\nb\nc\nd', { maxRows: 2 }), [['a'], ['b']]);
  assert.deepEqual(parseCsv('a;b\n"x;y";z', { delimiter: ';' }), [
    ['a', 'b'],
    ['x;y', 'z'],
  ]);
});

test('csvObjects keys rows by a trimmed header and tolerates ragged rows', () => {
  assert.deepEqual(
    csvObjects(
      '\ufeffOID_, Main Port Name ,Latitude\r\n1,Oakland\r\n2,Rotterdam,51.9,extra\r\n',
    ),
    [
      { OID_: '1', 'Main Port Name': 'Oakland', Latitude: '' },
      { OID_: '2', 'Main Port Name': 'Rotterdam', Latitude: '51.9' },
    ],
  );
  assert.deepEqual(csvObjects(''), []);
  assert.deepEqual(csvObjects('id,name\n'), []);
  assert.deepEqual(csvObjects('id;name\n7;Skagerrak', { delimiter: ';' }), [
    { id: '7', name: 'Skagerrak' },
  ]);
});

// ── Degrees and times ─────────────────────────────────────────────────────

test('parseDms reads degrees and minutes with a hemisphere letter', () => {
  const close = (actual, expected) =>
    assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} vs ${expected}`);

  close(parseDms('12-34.5N'), 12.575);
  close(parseDms('123-45.67W'), -(123 + 45.67 / 60));
  close(parseDms('12 34 N'), 12 + 34 / 60);
  close(parseDms('12°34\'56"S'), -(12 + 34 / 60 + 56 / 3600));
  close(parseDms('12°34′56″S'), -(12 + 34 / 60 + 56 / 3600));
  close(parseDms('12:34:56 n'), 12 + 34 / 60 + 56 / 3600);
  close(parseDms(' 5-07.2e '), 5.12);
  close(parseDms('0-00.0S'), 0);
});

test('parseDms answers null for anything that is not a position', () => {
  for (const text of [
    null,
    undefined,
    '',
    '12.5',
    '12N',
    '12.5N',
    '1234N',
    '12-34.5',
    '12-34.5X',
    '-12-34N',
    '12-60N',
    '12-34-60N',
    'NORTH SEA',
  ])
    assert.equal(parseDms(text), null, String(text));
});

test('parseDms reads minutes that carry their mark', () => {
  const close = (actual, expected) =>
    assert.ok(
      actual !== null && Math.abs(actual - expected) < 1e-9,
      `${actual} vs ${expected}`,
    );

  close(parseDms("12°34'N"), 12 + 34 / 60);
  close(parseDms("12°34.5'N"), 12.575);
  close(parseDms('122°25′W'), -(122 + 25 / 60));
});

test('parseDms refuses degrees that are off the globe', () => {
  assert.equal(parseDms('95-00N'), null);
  assert.equal(parseDms('200-00E'), null);
  assert.equal(parseDms('90-30N'), null);
});

test('parseTime reads epoch milliseconds and ISO text', () => {
  assert.equal(parseTime(1_786_744_701_000), 1_786_744_701_000);
  assert.equal(parseTime('2026-12-18T10:00:00Z'), Date.UTC(2026, 11, 18, 10));
  assert.equal(parseTime('2026-12-18'), Date.UTC(2026, 11, 18));

  for (const value of [
    null,
    undefined,
    '',
    0,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    'yesterday',
    'n/a',
  ])
    assert.equal(parseTime(value), null, String(value));
});

test('parseTime keeps a date before 1970', () => {
  // 1962-01-01T00:00:00Z as ArcGIS sends it.
  assert.equal(parseTime(-252_460_800_000), -252_460_800_000);
});

// ── fetchArcgisFeatures ───────────────────────────────────────────────────

const LAYER =
  'https://gis.example.test/arcgis/rest/services/Sea/FeatureServer/0';
const row = (id) => ({
  type: 'Feature',
  id,
  geometry: { type: 'Point', coordinates: [id, 1] },
  properties: { OBJECTID: id },
});
const page = (ids, more = false) => ({
  type: 'FeatureCollection',
  ...(more ? { properties: { exceededTransferLimit: true } } : {}),
  features: ids.map(row),
});

test('fetchArcgisFeatures asks one layer for GeoJSON in WGS84', async () => {
  const calls = [];
  const features = await fetchArcgisFeatures(LAYER, {
    fetchUpstream: async (url, options) => {
      calls.push({ url: new URL(url), options });
      return page([1, 2]);
    },
  });

  assert.deepEqual(
    features.map((feature) => feature.id),
    [1, 2],
  );
  assert.equal(calls.length, 1);
  const [{ url, options }] = calls;
  assert.equal(`${url.origin}${url.pathname}`, `${LAYER}/query`);
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    where: '1=1',
    outFields: '*',
    outSR: '4326',
    f: 'geojson',
    resultOffset: '0',
    resultRecordCount: '2000',
    geometryPrecision: '5',
  });
  // No deadline of its own unless the dataset names one.
  assert.deepEqual(options, { signal: null });
});

test('fetchArcgisFeatures follows paging until the layer says it is done', async () => {
  const offsets = [];
  const features = await fetchArcgisFeatures(LAYER, {
    pageSize: 2,
    fetchUpstream: async (url) => {
      const offset = Number(new URL(url).searchParams.get('resultOffset'));
      offsets.push(offset);
      // Hosted layers flag more rows under `properties`; older servers at the
      // top level.
      if (offset === 0) return page([1, 2], true);
      if (offset === 2)
        return { exceededTransferLimit: true, features: [row(3), row(4)] };
      return page([5]);
    },
  });

  assert.deepEqual(offsets, [0, 2, 4]);
  assert.deepEqual(
    features.map((feature) => feature.id),
    [1, 2, 3, 4, 5],
  );
});

test('fetchArcgisFeatures stops at an empty page and at its feature limit', async () => {
  let asked = 0;
  const empty = await fetchArcgisFeatures(LAYER, {
    pageSize: 2,
    fetchUpstream: async () => {
      asked += 1;
      return asked === 1 ? page([1, 2], true) : page([], true);
    },
  });
  assert.equal(asked, 2);
  assert.equal(empty.length, 2);

  // A layer that always claims more is asked no further than the limit.
  const offsets = [];
  const capped = await fetchArcgisFeatures(LAYER, {
    pageSize: 2,
    maxFeatures: 3,
    fetchUpstream: async (url) => {
      const offset = Number(new URL(url).searchParams.get('resultOffset'));
      offsets.push(offset);
      return page([offset + 1, offset + 2], true);
    },
  });
  assert.deepEqual(offsets, [0, 2]);
  assert.deepEqual(
    capped.map((feature) => feature.id),
    [1, 2, 3],
  );
  // The array says that it was cut, without the mark counting as an element.
  assert.equal(capped.truncated, true);
  assert.deepEqual(Object.keys(capped), ['0', '1', '2']);
  assert.equal(empty.truncated, undefined);
});

test('fetchArcgisFeatures does not call a layer that just fills the limit cut', async () => {
  const exact = await fetchArcgisFeatures(LAYER, {
    pageSize: 2,
    maxFeatures: 2,
    fetchUpstream: async () => page([1, 2]),
  });
  assert.equal(exact.length, 2);
  assert.equal(exact.truncated, undefined);
});

test('fetchArcgisFeatures sends the view, the filter and the dataset extras', async () => {
  const caller = new AbortController();
  let seen = null;
  await fetchArcgisFeatures(LAYER, {
    where: 'LENGTH_M >= 5000',
    outFields: 'OBJECTID,NAME',
    pageSize: 500,
    geometryPrecision: 4,
    bbox: [-4, 55, 4, 61],
    extra: { orderByFields: 'OBJECTID', maxAllowableOffset: '0.002' },
    signal: caller.signal,
    timeoutMs: 60_000,
    fetchUpstream: async (url, options) => {
      seen = { params: Object.fromEntries(new URL(url).searchParams), options };
      return page([]);
    },
  });

  assert.deepEqual(seen.params, {
    where: 'LENGTH_M >= 5000',
    outFields: 'OBJECTID,NAME',
    outSR: '4326',
    f: 'geojson',
    resultOffset: '0',
    resultRecordCount: '500',
    geometryPrecision: '4',
    orderByFields: 'OBJECTID',
    maxAllowableOffset: '0.002',
    geometry: '-4,55,4,61',
    geometryType: 'esriGeometryEnvelope',
    inSR: '4326',
    spatialRel: 'esriSpatialRelIntersects',
  });
  assert.equal(seen.options.signal, caller.signal);
  assert.equal(seen.options.timeoutMs, 60_000);
});

test('a text answer must show the sign of what was asked for', () => {
  assert.equal(expectText('<feed></feed>', /<feed\b/, 'Feed'), '<feed></feed>');
  for (const text of ['', null, '<html>Back soon</html>'])
    assert.throws(() => expectText(text, /<feed\b/, 'Feed'), {
      message: 'Feed answered without its data',
    });
});

test('several sources answer as one, and the silent ones are known', async () => {
  const settle = (...reads) => Promise.allSettled(reads);
  const from = (feature, index) => feature.startsWith('ab'[index]);

  assert.deepEqual(
    joinSources(
      await settle(Promise.resolve(['a1']), Promise.resolve([])),
      from,
    ),
    { features: ['a1'], partial: false },
  );
  const half = joinSources(
    await settle(Promise.resolve(['a1']), Promise.reject(new Error('down'))),
    from,
  );
  assert.deepEqual(half.features, ['a1']);
  assert.equal(half.partial, true);
  assert.deepEqual(['a0', 'b0'].filter(half.keep), ['b0']);
  const none = await settle(
    Promise.reject(new Error('first')),
    Promise.reject(new Error('second')),
  );
  assert.throws(() => joinSources(none, from), { message: 'first' });
});

test('fetchArcgisFeatures raises an error the service reports with status 200', async () => {
  await assert.rejects(
    fetchArcgisFeatures(LAYER, {
      fetchUpstream: async () => ({
        error: { code: 400, message: 'Unable to complete operation.' },
      }),
    }),
    { message: 'ArcGIS 400 Unable to complete operation.', status: 400 },
  );
  await assert.rejects(
    fetchArcgisFeatures(LAYER, { fetchUpstream: async () => ({ error: {} }) }),
    { message: 'ArcGIS' },
  );
});

test('fetchArcgisFeatures tells an empty layer from an answer with no list, and passes failures on', async () => {
  assert.deepEqual(
    await fetchArcgisFeatures(LAYER, { fetchUpstream: async () => page([]) }),
    [],
  );
  for (const answer of [null, {}, { features: 'none' }, { features: null }])
    await assert.rejects(
      fetchArcgisFeatures(LAYER, { fetchUpstream: async () => answer }),
      { message: 'ArcGIS answered without a feature list' },
    );

  await assert.rejects(
    fetchArcgisFeatures(LAYER, {
      fetchUpstream: async () => {
        throw Object.assign(new Error('HTTP 503'), { status: 503 });
      },
    }),
    { message: 'HTTP 503' },
  );

  // A failure on a later page fails the whole read: no partial answers.
  await assert.rejects(
    fetchArcgisFeatures(LAYER, {
      pageSize: 2,
      fetchUpstream: async (url) => {
        if (new URL(url).searchParams.get('resultOffset') === '0')
          return page([1, 2], true);
        throw new Error('HTTP 504');
      },
    }),
    { message: 'HTTP 504' },
  );
});

test('fetchArcgisFeatures reads every row from a layer that caps its pages lower', async () => {
  const rows = [1, 2, 3, 4, 5];
  const serverCap = 2;
  const features = await fetchArcgisFeatures(LAYER, {
    pageSize: 4,
    fetchUpstream: async (url) => {
      const offset = Number(new URL(url).searchParams.get('resultOffset'));
      const batch = rows.slice(offset, offset + serverCap);
      return page(batch, offset + batch.length < rows.length);
    },
  });

  assert.deepEqual(
    features.map((feature) => feature.id),
    rows,
  );
});
