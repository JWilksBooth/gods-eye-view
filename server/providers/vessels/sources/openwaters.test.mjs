import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';

import { createFixGuard } from './common.js';
import {
  OPEN_WATERS_ATTRIBUTION,
  createOpenWatersSource,
  focusQueryBox,
  openWatersUserAgent,
  tilePointToLonLat,
  vesselReportFromFeature,
  vesselReportsFromTile,
  worldTiles,
} from './openwaters.js';
import { encodeVesselTile, manualTimers, recordingFetch } from './testing.mjs';

const NOW = Date.parse('2026-12-18T22:20:00Z');
const OSLOFJORD = { west: 10, south: 59, east: 11, north: 60 };
const TILE = { z: 3, x: 4, y: 2 };

const FERRY = {
  x: 2048,
  y: 1024,
  properties: {
    mmsi: 259003010,
    kind: 'vessel',
    class: 'A',
    sog: 9.3,
    cog: 215.8,
    heading: 213,
    hdg: 213,
    nav_status: 0,
    name: 'OSLOFJORD I',
    type: 60,
    length: 35,
    beam: 9,
    age_s: 12,
    source: 'station',
    station: 'ed25519:example',
  },
};
const RELAYED = {
  x: 100,
  y: 200,
  properties: {
    mmsi: 211000001,
    kind: 'vessel',
    class: 'A',
    sog: 0,
    cog: 77,
    hdg: 77,
    name: 'ELBE',
    type: 70,
    age_s: 61,
    source: 'aishub',
  },
};
const BUOY = {
  x: 300,
  y: 300,
  properties: { mmsi: 992570001, kind: 'aton', age_s: 5 },
};
const LONG_GONE = {
  x: 400,
  y: 400,
  properties: { mmsi: 257000002, kind: 'vessel', age_s: 240388 },
};
const UNDATED = {
  x: 500,
  y: 500,
  properties: { mmsi: 257000003, kind: 'vessel' },
};

// One feature as the area query returned it for the Oslofjord.
const AREA_FEATURE = {
  type: 'Feature',
  id: 258584000,
  geometry: { type: 'Point', coordinates: [10.466496666666666, 59.427735] },
  properties: {
    beam: 7,
    callsign: 'JXHE',
    cog: 0,
    destination: 'HORTEN',
    draught: 4,
    eta: '12-04 23:23',
    flag: 'NO',
    heading: 213,
    imo: 7048491,
    kind: 'vessel',
    length: 27,
    mmsi: 258584000,
    msg_type: 'PositionReport',
    name: 'SIMRAD ECHO',
    nav_status: 0,
    seen: '2026-12-18T22:18:00Z',
    sog: 0.2,
    source: 'barentswatch',
    station: 'barentswatch/terra',
    to_bow: 4,
    to_port: 5,
    to_starboard: 2,
    to_stern: 23,
    type: 33,
  },
};

const tileResponse = (features) => new Response(encodeVesselTile(features));
const areaResponse = (features) =>
  Response.json({ type: 'FeatureCollection', features });
const isAreaQuery = (url) => url.includes('/v1/vessels?bbox=');

/** A source on a hand-moved clock, with every ingested report recorded. */
function harness({ respond, focus = () => null, guard = null, contact } = {}) {
  const clock = { now: NOW };
  const reports = [];
  const { calls, fetchImpl } = recordingFetch(respond);
  const timers = manualTimers();
  const source = createOpenWatersSource({
    fetchImpl,
    timers,
    now: () => clock.now,
    focus,
    guard,
    contact,
    ingest: (report) => {
      reports.push(report);
      return true;
    },
  });
  return { source, calls, reports, clock, timers };
}

test('a tile point converts to the longitude and latitude the tile library gives', () => {
  // A point measured in a saved tile of the English Channel.
  const channel = tilePointToLonLat(2707, 3246, 4096, 6, 31, 21);
  assert.ok(Math.abs(channel.lon - -1.907501220703125) < 1e-9);
  assert.ok(Math.abs(channel.lat - 49.683623991698084) < 1e-9);

  const layer = new VectorTile(new PbfReader(encodeVesselTile([FERRY]))).layers
    .vessels;
  const [lon, lat] = layer.feature(0).toGeoJSON(TILE.x, TILE.y, TILE.z)
    .geometry.coordinates;
  const point = tilePointToLonLat(2048, 1024, 4096, TILE.z, TILE.x, TILE.y);
  assert.ok(Math.abs(point.lon - lon) < 1e-9);
  assert.ok(Math.abs(point.lat - lat) < 1e-9);
  assert.ok(Math.abs(point.lon - 22.5) < 1e-9);
  assert.ok(Math.abs(point.lat - 61.606) < 1e-3);

  // A tile's margin just past the antimeridian wraps instead of leaving range.
  const wrapped = tilePointToLonLat(4100, 0, 4096, 3, 7, 0);
  assert.ok(wrapped.lon >= -180 && wrapped.lon < -179.9);
});

test('the world at zoom 3 is 64 tiles', () => {
  const tiles = worldTiles(3);
  assert.equal(tiles.length, 64);
  assert.deepEqual(tiles[0], { z: 3, x: 0, y: 0 });
  assert.deepEqual(tiles[1], { z: 3, x: 1, y: 0 });
  assert.deepEqual(tiles[63], { z: 3, x: 7, y: 7 });
});

test('the User-Agent carries a contact only when the operator set one', () => {
  assert.equal(openWatersUserAgent(undefined), 'poseidon-marine/1.0');
  assert.equal(openWatersUserAgent('   '), 'poseidon-marine/1.0');
  assert.equal(
    openWatersUserAgent('https://example.org/poseidon'),
    'poseidon-marine/1.0 (https://example.org/poseidon)',
  );
  // One printable header line, and nothing that could close the comment.
  assert.equal(
    openWatersUserAgent(' ops@example.org\r\nX-Injected: 1 (x) '),
    'poseidon-marine/1.0 (ops@example.orgX-Injected: 1 x)',
  );
  // The contact is held to 120 characters.
  assert.equal(
    openWatersUserAgent('x'.repeat(500)),
    `poseidon-marine/1.0 (${'x'.repeat(120)})`,
  );
});

test('a tile yields its vessels and counts what it leaves out', () => {
  const decoded = vesselReportsFromTile(
    encodeVesselTile([FERRY, RELAYED, BUOY, LONG_GONE, UNDATED]),
    { ...TILE, receivedAt: NOW },
  );

  assert.equal(decoded.inside, 2);
  assert.equal(decoded.other, 1, 'the aid to navigation');
  assert.equal(decoded.stale, 2, 'one too old, one with no age');
  assert.deepEqual([...decoded.feeds].sort(), ['', 'aishub']);
  assert.equal(decoded.reports.length, 2);

  const [ferry, relayed] = decoded.reports;
  assert.equal(ferry.mmsi, 259003010);
  assert.equal(ferry.source, 'Open Waters');
  assert.ok(Math.abs(ferry.position.lon - 22.5) < 1e-9);
  assert.ok(Math.abs(ferry.position.lat - 61.606) < 1e-3);
  assert.equal(ferry.position.speed, 9.3);
  assert.equal(ferry.position.course, 215.8);
  assert.equal(ferry.position.heading, 213);
  assert.equal(ferry.position.navStatus, 0);
  assert.equal(ferry.position.aisClass, 'A');
  assert.equal(
    ferry.position.timeMs,
    NOW - 12_000 - 15_000,
    'dated by its age, less the time a tile may sit in a cache',
  );
  assert.deepEqual(ferry.static, {
    name: 'OSLOFJORD I',
    type: 60,
    length: 35,
    beam: 9,
  });

  assert.equal(relayed.source, 'Open Waters (AISHub)');
  assert.equal(relayed.position.timeMs, NOW - 61_000 - 15_000);
  assert.equal(relayed.position.heading, null, '`hdg` is not a heading');
  assert.equal(relayed.position.course, 77);
  assert.equal(
    relayed.position.aisClass,
    '',
    'AISHub rebuilds every class as A',
  );
});

test("a vessel in a tile's margin is reported but counted by the tile it is in", async () => {
  const margin = {
    x: -60,
    y: 4150,
    properties: { mmsi: 257000004, kind: 'vessel', age_s: 3 },
  };
  const decoded = vesselReportsFromTile(encodeVesselTile([FERRY, margin]), {
    ...TILE,
    receivedAt: NOW,
  });
  assert.equal(decoded.reports.length, 2);
  assert.equal(decoded.inside, 1);
  // Just west and south of the tile, which spans 0 to 45 degrees east.
  assert.ok(decoded.reports[1].position.lon < 0);
  assert.ok(decoded.reports[1].position.lon > -1);

  const { source, reports } = harness({
    respond: () => tileResponse([FERRY, margin]),
  });
  source.start();
  await source.pollTile();
  assert.equal(reports.length, 2);
  assert.equal(source.status().count, 1);
  source.stop();
});

test('a tile with no vessels layer, or gzip bytes, still decodes', () => {
  const other = encodeVesselTile([FERRY], { layer: 'stations' });
  assert.deepEqual(
    vesselReportsFromTile(other, { ...TILE, receivedAt: NOW }).reports,
    [],
  );

  const plain = vesselReportsFromTile(encodeVesselTile([FERRY]), {
    ...TILE,
    receivedAt: NOW,
  });
  const zipped = vesselReportsFromTile(
    zlib.gzipSync(encodeVesselTile([FERRY])),
    { ...TILE, receivedAt: NOW },
  );
  assert.deepEqual(zipped.reports, plain.reports);

  assert.throws(() =>
    vesselReportsFromTile(new Uint8Array([0xff, 0xff, 0xff]), {
      ...TILE,
      receivedAt: NOW,
    }),
  );
});

test('an area feature becomes an exact report with full static data', () => {
  assert.deepEqual(vesselReportFromFeature(AREA_FEATURE), {
    feed: 'barentswatch',
    report: {
      mmsi: 258584000,
      source: 'Open Waters (BarentsWatch)',
      position: {
        lon: 10.466496666666666,
        lat: 59.427735,
        speed: 0.2,
        course: 0,
        heading: 213,
        navStatus: 0,
        timeMs: Date.parse('2026-12-18T22:18:00Z'),
        aisClass: 'A',
      },
      static: {
        name: 'SIMRAD ECHO',
        callsign: 'JXHE',
        imo: 7048491,
        type: 33,
        destination: 'HORTEN',
        length: 27,
        beam: 7,
        draught: 4,
        eta: '12-04 23:23',
      },
    },
  });

  const variant = (properties) =>
    vesselReportFromFeature({
      ...AREA_FEATURE,
      properties: { ...AREA_FEATURE.properties, ...properties },
    });
  assert.equal(
    variant({ source: 'station:ed25519:example' }).report.source,
    'Open Waters',
  );
  assert.equal(
    variant({ msg_type: 'StandardClassBPositionReport' }).report.position
      .aisClass,
    'B',
  );
  assert.equal(
    variant({ source: 'aishub' }).report.position.aisClass,
    '',
    'AISHub rebuilds every class as A',
  );
  assert.equal(variant({ kind: 'aton' }), null);
  assert.equal(variant({ seen: undefined }), null);
  assert.equal(vesselReportFromFeature({ type: 'Feature' }), null);
  assert.equal(vesselReportFromFeature(null), null);
});

test('the area asked for is the focus, cut down around its centre when too large', () => {
  assert.deepEqual(focusQueryBox(OSLOFJORD), {
    south: 59,
    west: 10,
    north: 60,
    east: 11,
  });
  assert.deepEqual(
    focusQueryBox({
      west: 103.123456789,
      south: 1.05,
      east: 104.5,
      north: 1.5,
    }),
    { south: 1.05, west: 103.1235, north: 1.5, east: 104.5 },
  );

  // 20 by 20 degrees, four times the limit: same centre, same shape.
  const cut = focusQueryBox({ west: -10, south: 40, east: 10, north: 60 });
  const width = cut.east - cut.west;
  const height = cut.north - cut.south;
  assert.ok(width * height <= 100, `${width * height} square degrees`);
  assert.ok(width * height > 97);
  assert.ok(Math.abs(width - height) < 1e-3);
  assert.ok(Math.abs((cut.west + cut.east) / 2) < 1e-3);
  assert.ok(Math.abs((cut.south + cut.north) / 2 - 50) < 1e-3);

  // Exactly at the limit is left alone.
  assert.deepEqual(focusQueryBox({ west: 0, south: 0, east: 10, north: 10 }), {
    south: 0,
    west: 0,
    north: 10,
    east: 10,
  });
  assert.equal(focusQueryBox(null), null);
  assert.equal(focusQueryBox({ west: 5, south: 1, east: 5, north: 2 }), null);
  assert.equal(focusQueryBox({ west: 5, south: 2, east: 6, north: 1 }), null);
});

test('the source reads the world one tile at a time, in order, as a named application', async () => {
  const { source, calls, reports, timers } = harness({
    respond: () => tileResponse([FERRY]),
  });
  assert.equal(source.id, 'openwaters');
  assert.equal(source.label, 'Open Waters');
  assert.equal(source.attribution, OPEN_WATERS_ATTRIBUTION);
  assert.equal(source.status().state, 'idle');

  source.start();
  assert.equal(timers.pending.length, 1, 'start schedules, it does not fetch');
  assert.equal(calls.length, 0);

  for (let turn = 0; turn < 3; turn += 1)
    assert.deepEqual(await source.pollTile(), {
      ok: true,
      tile: { z: 3, x: turn, y: 0 },
      vessels: 1,
    });

  assert.deepEqual(
    calls.map((call) => call.url),
    [
      'https://ais.openwaters.io/v1/vessels/tiles/3/0/0',
      'https://ais.openwaters.io/v1/vessels/tiles/3/1/0',
      'https://ais.openwaters.io/v1/vessels/tiles/3/2/0',
    ],
  );
  assert.deepEqual(calls[0].init.headers, {
    'User-Agent': 'poseidon-marine/1.0',
    'Accept-Encoding': 'gzip',
  });
  assert.equal(calls[0].init.redirect, 'error');
  assert.equal(reports.length, 3);

  const status = source.status();
  assert.equal(status.ok, true);
  assert.equal(status.state, 'live');
  assert.equal(status.count, 3, 'the sum of every tile last read');
  assert.equal(status.lastAt, NOW);
  assert.equal(status.tilesFetched, 3);
  assert.equal(status.tilesFailed, 0);
  assert.deepEqual(status.credits, [OPEN_WATERS_ATTRIBUTION]);

  // The cycle comes back to the first tile after the 64th.
  for (let turn = 3; turn < 65; turn += 1) await source.pollTile();
  assert.equal(calls[64].url, calls[0].url);
  assert.equal(source.status().count, 64);
  source.stop();
});

test('the contact the operator chose is sent, and credits follow the feeds seen', async () => {
  const { source, calls } = harness({
    respond: () => tileResponse([FERRY, RELAYED]),
    contact: 'https://example.org/poseidon',
  });

  await source.pollTile();

  assert.equal(
    calls[0].init.headers['User-Agent'],
    'poseidon-marine/1.0 (https://example.org/poseidon)',
  );
  assert.deepEqual(source.status().credits, [
    OPEN_WATERS_ATTRIBUTION,
    'Open Waters AIS (https://openwaters.io/ais/). AISHub (https://www.aishub.net)',
  ]);
});

test('a failed tile is counted and the cycle moves on, slower while failures repeat', async () => {
  const answers = [500, 200, 502, 503, 500, 200];
  const { source, calls, clock } = harness({
    respond: () => {
      const status = answers.shift();
      return status === 200
        ? tileResponse([FERRY])
        : new Response('upstream error', { status });
    },
  });
  source.start();

  const waits = [];
  for (let turn = 0; turn < 6; turn += 1) {
    const waitMs = await source.step();
    waits.push(waitMs);
    clock.now += waitMs;
  }

  // One failure costs nothing extra; a run of them doubles the wait.
  assert.deepEqual(waits, [1_000, 1_000, 1_000, 2_000, 4_000, 1_000]);
  assert.deepEqual(
    calls.map((call) => call.url.split('/tiles/')[1]),
    ['3/0/0', '3/1/0', '3/2/0', '3/3/0', '3/4/0', '3/5/0'],
    'a failed tile is not asked for again until its turn comes round',
  );
  const status = source.status();
  assert.equal(status.tilesFailed, 4);
  assert.equal(status.tilesFetched, 2);
  assert.equal(status.error, null, 'the last tile was read');
  assert.equal(status.ok, true);
  source.stop();
});

test('a 429 is obeyed: nothing is asked until the time the server named', async () => {
  let refuse = true;
  const { source, calls, clock } = harness({
    respond: () =>
      refuse
        ? new Response('too many requests', {
            status: 429,
            headers: { 'Retry-After': '120' },
          })
        : tileResponse([FERRY]),
  });
  source.start();

  assert.equal(await source.step(), 120_000);
  assert.equal(calls.length, 1);
  const status = source.status();
  assert.equal(status.error, 'rate limited (HTTP 429)');
  assert.equal(status.nextAttemptAt, NOW + 120_000);

  // However often the loop turns, no request leaves before then.
  refuse = false;
  for (const elapsed of [0, 1_000, 60_000, 119_000]) {
    clock.now = NOW + elapsed;
    assert.equal(await source.step(), 120_000 - elapsed);
  }
  assert.equal(calls.length, 1, 'no request while the refusal stands');

  clock.now = NOW + 120_000;
  assert.equal(await source.step(), 1_000);
  assert.equal(calls.length, 2);
  assert.equal(source.status().error, null);
  source.stop();
});

test('a 429 that names no time waits a minute, and a 403 waits an hour', async () => {
  const limited = harness({
    respond: () => new Response('', { status: 429 }),
  });
  assert.equal(await limited.source.step(), 60_000);

  const refused = harness({ respond: () => new Response('', { status: 403 }) });
  assert.equal(await refused.source.step(), 3_600_000);
  assert.match(refused.source.status().error, /HTTP 403.*AIS_CONTACT/);
  refused.clock.now += 3_599_000;
  await refused.source.step();
  assert.equal(refused.calls.length, 1);
});

test('the focus area is asked for exactly, latitude first, at most six times a minute', async () => {
  const guard = createFixGuard({ now: () => NOW });
  let focus = OSLOFJORD;
  const { source, calls, reports, clock } = harness({
    focus: () => focus,
    guard,
    respond: (url) =>
      isAreaQuery(url)
        ? areaResponse([
            AREA_FEATURE,
            { ...AREA_FEATURE, properties: { kind: 'base', mmsi: 2573010 } },
          ])
        : tileResponse([FERRY]),
  });
  source.start();

  for (let second = 0; second < 60; second += 1) {
    clock.now = NOW + second * 1_000;
    await source.step();
  }

  const areaCalls = calls.filter((call) => isAreaQuery(call.url));
  assert.equal(areaCalls.length, 6);
  assert.equal(calls.length - areaCalls.length, 60, 'the world keeps its pace');
  assert.equal(
    areaCalls[0].url,
    'https://ais.openwaters.io/v1/vessels?bbox=59,10,60,11&max_age=30m',
  );
  assert.equal(calls[0], areaCalls[0], 'the area is read before the tile');
  assert.equal(reports[0].mmsi, 258584000);
  assert.equal(reports[0].position.lat, 59.427735);
  assert.equal(guard.holdsExact(258584000), true);
  assert.equal(guard.holdsExact(259003010), false, 'tiles are not exact');
  assert.equal(source.status().focusCount, 1);
  assert.equal(source.status().focusQueries, 6);

  // With no area set nothing more is asked of the area query.
  focus = null;
  clock.now = NOW + 120_000;
  await source.step();
  assert.equal(calls.filter((call) => isAreaQuery(call.url)).length, 6);
  assert.equal(source.status().focusCount, 0);
  source.stop();
});

test('an area just moved to is asked for within seconds, never faster than the limit allows', async () => {
  let focus = OSLOFJORD;
  const { source, calls, clock } = harness({
    focus: () => focus,
    respond: (url) =>
      isAreaQuery(url) ? areaResponse([AREA_FEATURE]) : tileResponse([FERRY]),
  });
  source.start();
  const asked = () => calls.filter((call) => isAreaQuery(call.url)).length;
  const at = async (second) => {
    clock.now = NOW + second * 1_000;
    await source.step();
    return asked();
  };

  assert.equal(await at(0), 1);
  // Closer in, or a little off to the side: that was answered already.
  focus = { west: 10.2, south: 59.2, east: 10.8, north: 59.8 };
  assert.equal(await at(4), 1);
  focus = { west: 10.05, south: 59.05, east: 11.05, north: 60.05 };
  assert.equal(await at(5), 1);
  // Somewhere else is asked for four seconds after the last query, not ten.
  focus = { west: 4, south: 60, east: 5, north: 61 };
  assert.equal(await at(6), 2);
  assert.match(
    calls.filter((call) => isAreaQuery(call.url))[1].url,
    /=60,4,61,5&/,
  );
  focus = { west: 14, south: 67, east: 15, north: 68 };
  assert.equal(await at(9), 2, 'too soon after the last');
  assert.equal(await at(10), 3);
  assert.equal(await at(19), 3, 'back to its own pace');
  assert.equal(await at(20), 4);

  // A page that never rests asks at most fifteen times a minute.
  const before = asked();
  for (let second = 100; second < 160; second += 1) {
    focus = { west: second - 100, south: 10, east: second - 99, north: 11 };
    await at(second);
  }
  assert.equal(asked() - before, 15);
  source.stop();
});

test('the page is told when more vessels are due: a new area, the first round, a watched area', async () => {
  let focus = null;
  const { source, clock } = harness({
    focus: () => focus,
    respond: (url) =>
      isAreaQuery(url) ? areaResponse([AREA_FEATURE]) : tileResponse([FERRY]),
  });
  const hint = () => source.status().askAgainMs;
  assert.equal(
    hint(),
    null,
    'nothing is due from a source that is not running',
  );
  source.start();

  // The world is still filling in.
  assert.equal(hint(), 6_000);
  for (let tile = 0; tile < 63; tile += 1) await source.pollTile();
  assert.equal(hint(), 6_000, 'one tile to go');
  await source.pollTile();
  assert.equal(hint(), null, "from here the page's own pace will do");

  // An area nobody has looked up yet, then the same one answered.
  focus = OSLOFJORD;
  assert.equal(hint(), 1_500);
  await source.pollFocus();
  assert.equal(hint(), 12_000, 'shortly after the next reading of it');
  // A closer look is covered; the next fjord is not.
  focus = { west: 10.2, south: 59.2, east: 10.8, north: 59.8 };
  assert.equal(hint(), 12_000);
  focus = { west: 4, south: 60, east: 5, north: 61 };
  assert.equal(hint(), 1_500);
  // An old answer says nothing about who is there now.
  focus = OSLOFJORD;
  clock.now = NOW + 31_000;
  assert.equal(hint(), 1_500);

  // Started again, the store may have forgotten the world.
  focus = null;
  source.stop();
  assert.equal(hint(), null);
  source.start();
  assert.equal(hint(), 6_000);
  source.stop();
});

test('a wait the feed imposed is added to the hint, and a long one drops it', async () => {
  let answer = () => new Response('', { status: 500 });
  const { source, clock } = harness({
    focus: () => OSLOFJORD,
    respond: (url) => (isAreaQuery(url) ? answer() : tileResponse([FERRY])),
  });
  source.start();

  await source.pollFocus();
  assert.equal(source.status().askAgainMs, 10_000 + 1_500);
  clock.now = NOW + 4_000;
  assert.equal(source.status().askAgainMs, 6_000 + 1_500);

  // Refused for a minute: the page's own poll comes sooner than that.
  clock.now = NOW + 10_000;
  answer = () => new Response('', { status: 429 });
  await source.pollFocus();
  assert.equal(source.status().askAgainMs, null);
  source.stop();
});

test('a focus area larger than the limit is cut down in the request', async () => {
  const { source, calls } = harness({
    focus: () => ({ west: -10, south: 40, east: 10, north: 60 }),
    respond: () => areaResponse([]),
  });

  assert.deepEqual(await source.pollFocus(), { ok: true, vessels: 0 });

  const [south, west, north, east] = new URL(calls[0].url).searchParams
    .get('bbox')
    .split(',')
    .map(Number);
  assert.ok((north - south) * (east - west) <= 100);
  assert.ok(south > 40 && north < 60 && west > -10 && east < 10);

  // As much of it as may be asked for has been answered: nothing is pending.
  source.start();
  assert.equal(source.status().askAgainMs, 12_000);
  source.stop();
});

test('a tile leaves the position of a vessel an exact feed is placing alone', async () => {
  const guard = createFixGuard({ now: () => NOW });
  guard.noteExact(FERRY.properties.mmsi);
  const { source, reports } = harness({
    guard,
    respond: () => tileResponse([FERRY, RELAYED]),
  });

  await source.pollTile();

  assert.deepEqual(reports[0], {
    mmsi: 259003010,
    source: 'Open Waters',
    static: { name: 'OSLOFJORD I', type: 60, length: 35, beam: 9 },
  });
  assert.ok(reports[1].position, 'an unguarded vessel is placed by the tile');
});

test('a tile places a vessel again once its fix is well past the last exact one', async () => {
  const guard = createFixGuard({ now: () => NOW });
  // The exact feed last placed the ferry ten minutes ago and the other
  // vessel three minutes ago; the tile's fixes are 27 and 76 seconds old.
  guard.noteExact(FERRY.properties.mmsi, NOW - 600_000);
  guard.noteExact(RELAYED.properties.mmsi, NOW - 180_000);
  const { source, reports } = harness({
    guard,
    respond: () => tileResponse([FERRY, RELAYED]),
  });

  await source.pollTile();

  assert.ok(
    reports[0].position,
    'the exact feed lost the ferry: the tile has it',
  );
  assert.equal(reports[1].position, undefined, "still the exact feed's");
});

test('a failed area query holds back only itself; a refused one holds back everything', async () => {
  let areaStatus = 500;
  const { source, calls, clock } = harness({
    focus: () => OSLOFJORD,
    respond: (url) =>
      isAreaQuery(url)
        ? new Response('', { status: areaStatus })
        : tileResponse([FERRY]),
  });
  source.start();

  assert.equal(await source.step(), 1_000);
  assert.deepEqual(
    calls.map((call) => isAreaQuery(call.url)),
    [true, false],
    'the tile is still read',
  );
  assert.equal(source.status().focusFailed, 1);

  // Not retried before its own wait is up.
  clock.now = NOW + 9_000;
  await source.step();
  assert.equal(calls.filter((call) => isAreaQuery(call.url)).length, 1);

  areaStatus = 429;
  clock.now = NOW + 10_000;
  const before = calls.length;
  assert.equal(await source.step(), 60_000);
  assert.equal(calls.length, before + 1, 'no tile follows a refusal');
  assert.equal(source.status().error, 'rate limited (HTTP 429)');
  source.stop();
});

test('stopping aborts a request in flight without counting it as a failure', async () => {
  const { source, timers } = harness({
    respond: (_, init) =>
      new Promise((resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(init.signal.reason));
      }),
  });
  source.start();

  const inFlight = source.pollTile();
  source.stop();

  assert.deepEqual(await inFlight, {
    ok: false,
    tile: { z: 3, x: 0, y: 0 },
    error: 'stopped',
  });
  assert.equal(timers.pending.length, 0);
  const status = source.status();
  assert.equal(status.state, 'idle');
  assert.equal(status.tilesFailed, 0);
  assert.equal(status.error, null);
});
