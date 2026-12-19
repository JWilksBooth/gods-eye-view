import test from 'node:test';
import assert from 'node:assert/strict';

import {
  EXACT_FIX_HOLD_MS,
  RATE_LIMIT_MIN_WAIT_MS,
  VESSEL_SOURCE_USER_AGENT,
  createFixGuard,
  createSourceHealth,
  createSourceLoop,
  exactIngest,
  failureText,
  fetchVesselUpstream,
  finiteNumber,
  noteSourceFailure,
  noteSourceStart,
  noteSourceSuccess,
  retryDelayMs,
  sourceStatus,
} from './common.js';
import { manualTimers, recordingFetch, settle } from './testing.mjs';

const NOW = Date.parse('2026-12-18T12:00:00Z');
const SOURCE = { id: 'example', label: 'Example', attribution: 'Example feed' };

test('an upstream read names the application, asks for gzip and refuses redirects', async () => {
  const { calls, fetchImpl } = recordingFetch(() =>
    Response.json({ vessels: 2 }),
  );

  const body = await fetchVesselUpstream('https://feed.example/vessels', {
    fetchImpl,
    headers: { 'X-Extra': 'yes' },
  });

  assert.deepEqual(body, { vessels: 2 });
  assert.equal(calls.length, 1);
  const { init } = calls[0];
  assert.equal(init.method, 'GET');
  assert.equal(init.redirect, 'error');
  assert.ok(init.signal instanceof AbortSignal);
  assert.deepEqual(init.headers, {
    'User-Agent': 'poseidon-marine/1.0',
    'Accept-Encoding': 'gzip',
    'X-Extra': 'yes',
  });
  assert.equal(VESSEL_SOURCE_USER_AGENT, 'poseidon-marine/1.0');
});

test('an upstream read returns bytes or text when asked and sends a body when given one', async () => {
  const bytes = await fetchVesselUpstream('https://feed.example/tile', {
    fetchImpl: async () => new Response(new Uint8Array([1, 2, 3])),
    as: 'bytes',
  });
  assert.deepEqual([...bytes], [1, 2, 3]);

  const { calls, fetchImpl } = recordingFetch(() => new Response('plain'));
  const text = await fetchVesselUpstream('https://feed.example/query', {
    fetchImpl,
    method: 'POST',
    body: '{"query":"{}"}',
    as: 'text',
  });
  assert.equal(text, 'plain');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.body, '{"query":"{}"}');
});

test('a refusal keeps its status and the wait the server asked for', async () => {
  const refuse = (retryAfter) => async () =>
    new Response('slow down', {
      status: 429,
      headers: retryAfter ? { 'Retry-After': retryAfter } : {},
    });

  await assert.rejects(
    fetchVesselUpstream('https://feed.example/a', { fetchImpl: refuse('120') }),
    (error) => error.status === 429 && error.retryAfterMs === 120_000,
  );
  await assert.rejects(
    fetchVesselUpstream('https://feed.example/b', {
      fetchImpl: refuse(new Date(NOW + 90_000).toUTCString()),
      now: () => NOW,
    }),
    (error) => error.status === 429 && error.retryAfterMs === 90_000,
  );
  await assert.rejects(
    fetchVesselUpstream('https://feed.example/c', { fetchImpl: refuse('') }),
    (error) => error.message === 'HTTP 429' && error.retryAfterMs === 0,
  );
});

test('an upstream read stops at its byte cap', async () => {
  await assert.rejects(
    fetchVesselUpstream('https://feed.example/big', {
      fetchImpl: async () => new Response('x'.repeat(2048)),
      as: 'text',
      maxBytes: 1024,
    }),
    (error) => error.code === 'RESPONSE_TOO_LARGE',
  );
});

test('the retry ladder doubles to its cap', () => {
  const ladder = { baseMs: 1_000, maxMs: 10_000 };
  const error = Object.assign(new Error('HTTP 502'), { status: 502 });

  assert.deepEqual(
    [1, 2, 3, 4, 5, 6].map((failures) => retryDelayMs(error, failures, ladder)),
    [1_000, 2_000, 4_000, 8_000, 10_000, 10_000],
  );
  assert.equal(retryDelayMs(null, 0, ladder), 1_000);
});

test('a 429 waits at least a minute and at least as long as the server asked', () => {
  const ladder = { baseMs: 1_000, maxMs: 300_000 };
  const refused = (retryAfterMs) =>
    Object.assign(new Error('HTTP 429'), { status: 429, retryAfterMs });

  assert.equal(retryDelayMs(refused(0), 1, ladder), RATE_LIMIT_MIN_WAIT_MS);
  assert.equal(retryDelayMs(refused(5_000), 1, ladder), 60_000);
  assert.equal(retryDelayMs(refused(1_800_000), 1, ladder), 1_800_000);
  // The ladder still applies when it is the longer wait.
  assert.equal(retryDelayMs(refused(0), 9, ladder), 256_000);
  // A wild Retry-After is held to a day.
  assert.equal(retryDelayMs(refused(9e12), 1, ladder), 86_400_000);
});

test('a failure is described in one short line', () => {
  assert.equal(
    failureText(Object.assign(new Error('HTTP 429'), { status: 429 })),
    'rate limited (HTTP 429)',
  );
  assert.equal(
    failureText(Object.assign(new Error('late'), { name: 'TimeoutError' })),
    'timed out',
  );
  assert.equal(
    failureText(
      Object.assign(new TypeError('fetch failed'), {
        cause: { code: 'ENOTFOUND' },
      }),
    ),
    'fetch failed (ENOTFOUND)',
  );
  assert.equal(failureText(null), 'request failed');
  assert.equal(failureText(new Error('x'.repeat(500))).length, 160);
});

test('finiteNumber reads numbers and numeric text only', () => {
  assert.equal(finiteNumber(12.5), 12.5);
  assert.equal(finiteNumber('12.5'), 12.5);
  assert.equal(finiteNumber(0), 0);
  for (const value of [null, undefined, '', '  ', 'abc', NaN, Infinity, {}])
    assert.equal(finiteNumber(value), null);
});

test('a source loop runs one step at a time and waits what each step returns', async () => {
  const timers = manualTimers();
  const waits = [1_000, 250];
  let steps = 0;
  const loop = createSourceLoop({
    timers,
    step: async () => {
      steps += 1;
      return waits.shift();
    },
  });

  loop.start();
  loop.start();
  assert.equal(timers.pending.length, 1, 'starting twice schedules once');
  assert.equal(timers.pending[0].delayMs, 0);

  await timers.fire();
  await settle();
  assert.equal(steps, 1);
  assert.equal(timers.pending[0].delayMs, 1_000);

  await timers.fire();
  await settle();
  assert.equal(steps, 2);
  assert.equal(timers.pending[0].delayMs, 250);

  // A step that returns nothing waits the fallback.
  await timers.fire();
  await settle();
  assert.equal(timers.pending[0].delayMs, 60_000);
  assert.equal(loop.isRunning(), true);
});

test('a source loop keeps time when a step throws', async () => {
  const timers = manualTimers();
  const loop = createSourceLoop({
    timers,
    fallbackDelayMs: 5_000,
    step: async () => {
      throw new Error('boom');
    },
  });

  loop.start();
  await timers.fire();
  await settle();

  assert.equal(timers.pending.length, 1);
  assert.equal(timers.pending[0].delayMs, 5_000);
});

test('stopping a source loop cancels its timer and outdates a step in flight', async () => {
  const timers = manualTimers();
  let release;
  let steps = 0;
  const loop = createSourceLoop({
    timers,
    step: () => {
      steps += 1;
      return new Promise((resolve) => {
        release = () => resolve(1_000);
      });
    },
  });

  loop.start();
  await timers.fire();
  loop.stop();
  release();
  await settle();
  assert.equal(steps, 1);
  assert.equal(timers.pending.length, 0, 'a stopped loop schedules nothing');
  assert.equal(loop.isRunning(), false);

  // A restart runs again, and only once.
  loop.start();
  assert.equal(timers.pending.length, 1);
  loop.stop();
  assert.equal(timers.pending.length, 0);
});

test('a status line moves from idle through connecting to live, then failing', () => {
  const health = createSourceHealth(120_000);
  assert.equal(sourceStatus(SOURCE, health, NOW).state, 'idle');

  noteSourceStart(health);
  assert.deepEqual(sourceStatus(SOURCE, health, NOW), {
    id: 'example',
    label: 'Example',
    ok: false,
    state: 'connecting',
    count: 0,
    error: null,
    lastAt: null,
    failures: 0,
    nextAttemptAt: null,
    attribution: 'Example feed',
  });

  noteSourceSuccess(health, NOW, 42);
  const live = sourceStatus(SOURCE, health, NOW + 60_000, { extra: 1 });
  assert.equal(live.ok, true);
  assert.equal(live.state, 'live');
  assert.equal(live.count, 42);
  assert.equal(live.lastAt, NOW);
  assert.equal(live.extra, 1);

  // One failed request does not undo a recent delivery...
  assert.equal(noteSourceFailure(health, 'HTTP 502', NOW + 90_000), 1);
  assert.equal(noteSourceFailure(health, 'HTTP 502', NOW + 150_000), 2);
  const failing = sourceStatus(SOURCE, health, NOW + 100_000);
  assert.equal(failing.ok, true);
  assert.equal(failing.error, 'HTTP 502');
  assert.equal(failing.failures, 2);
  assert.equal(failing.nextAttemptAt, NOW + 150_000);

  // ...but silence past the stale window does.
  const stale = sourceStatus(SOURCE, health, NOW + 120_001);
  assert.equal(stale.ok, false);
  assert.equal(stale.state, 'failing');
  assert.equal(stale.count, 0);
  assert.equal(stale.lastAt, NOW);

  // A success clears the failure; a count it does not give is kept.
  noteSourceSuccess(health, NOW + 130_000);
  const recovered = sourceStatus(SOURCE, health, NOW + 130_000);
  assert.equal(recovered.error, null);
  assert.equal(recovered.failures, 0);
  assert.equal(recovered.count, 42);
});

test('the fix guard holds a vessel an exact feed placed, for a few minutes', () => {
  let now = NOW;
  const guard = createFixGuard({ now: () => now });

  assert.equal(guard.holdsExact(258509000), false);
  guard.noteExact('258509000');
  assert.equal(guard.holdsExact(258509000), true);
  assert.equal(guard.holdsExact('258509000'), true);
  assert.equal(guard.holdsExact(257173700), false);

  now += EXACT_FIX_HOLD_MS;
  assert.equal(guard.holdsExact(258509000), true);
  now += 1;
  assert.equal(guard.holdsExact(258509000), false);

  for (const bad of [0, -5, 'abc', null, undefined, 1.5]) guard.noteExact(bad);
  assert.equal(guard.size(), 1);
});

test('the fix guard compares the two fixes by their own times', () => {
  let now = NOW;
  const guard = createFixGuard({ now: () => now });

  // Placed exactly ten minutes ago, read just now.
  guard.noteExact(259003010, NOW - 600_000);
  assert.equal(
    guard.holdsExact(259003010, NOW - 600_000 + EXACT_FIX_HOLD_MS),
    true,
    'a coarse fix not yet the hold newer is left out',
  );
  assert.equal(
    guard.holdsExact(259003010, NOW - 600_000 + EXACT_FIX_HOLD_MS + 1),
    false,
    'a later one may place the vessel',
  );
  assert.equal(
    guard.holdsExact(259003010, NOW - 900_000),
    true,
    'an older one never does',
  );

  // A fix two minutes old holds for the rest of its time only.
  guard.noteExact(258509000, NOW - 120_000);
  now = NOW + EXACT_FIX_HOLD_MS - 120_000;
  assert.equal(guard.holdsExact(258509000), true);
  now += 1;
  assert.equal(guard.holdsExact(258509000), false);

  // A feed repeating a position from long ago is not following the vessel.
  now = NOW;
  guard.noteExact(366709770, NOW - 21 * 24 * 3_600_000);
  guard.noteExact(366709771, NOW - EXACT_FIX_HOLD_MS - 1);
  assert.equal(guard.holdsExact(366709770), false);
  assert.equal(guard.holdsExact(366709770, NOW - 1_500_000), false);
  assert.equal(guard.holdsExact(366709771), false);

  // An older fix never shortens the hold a newer one set.
  guard.noteExact(257173700, NOW - 10_000);
  guard.noteExact(257173700, NOW - 300_000);
  now = NOW - 10_000 + EXACT_FIX_HOLD_MS;
  assert.equal(guard.holdsExact(257173700), true);

  // A clock running ahead does not hold for longer than one running true.
  now = NOW;
  guard.noteExact(211000001, NOW + 3_600_000);
  now = NOW + EXACT_FIX_HOLD_MS + 1;
  assert.equal(guard.holdsExact(211000001), false);

  // A time that is no time means "just now".
  now = NOW;
  for (const [mmsi, time] of [
    [1, null],
    [2, 0],
    [3, Number.NaN],
    [4, '1797634203468'],
  ]) {
    guard.noteExact(mmsi, time);
    assert.equal(guard.holdsExact(mmsi), true);
  }
});

test('the fix guard forgets its oldest vessels when it outgrows its limit', () => {
  let now = NOW;
  const guard = createFixGuard({ now: () => now, maxVessels: 10 });

  for (let mmsi = 1; mmsi <= 10; mmsi += 1) {
    guard.noteExact(mmsi);
    now += 1;
  }
  assert.equal(guard.size(), 10);

  guard.noteExact(11);
  assert.equal(guard.size(), 9);
  assert.equal(guard.holdsExact(1), false);
  assert.equal(guard.holdsExact(2), false);
  assert.equal(guard.holdsExact(3), true);
  assert.equal(guard.holdsExact(11), true);
});

test('exactIngest marks only stored reports that carry a recent position', () => {
  const guard = createFixGuard({ now: () => NOW });
  const stored = new Set([1, 2, 4, 5]);
  const ingest = exactIngest((report) => stored.has(report.mmsi), guard);

  assert.equal(ingest({ mmsi: 1, position: { lat: 1, lon: 2 } }), true);
  assert.equal(ingest({ mmsi: 2, static: { name: 'ONLY A NAME' } }), true);
  assert.equal(ingest({ mmsi: 3, position: { lat: 1, lon: 2 } }), false);
  assert.equal(
    ingest({ mmsi: 4, position: { lat: 1, lon: 2, timeMs: NOW - 5_000 } }),
    true,
  );
  // Stored for its name, but its position is weeks old.
  assert.equal(
    ingest({
      mmsi: 5,
      position: { lat: 1, lon: 2, timeMs: NOW - 21 * 24 * 3_600_000 },
      static: { name: 'LAID UP' },
    }),
    true,
  );

  assert.equal(guard.holdsExact(1), true);
  assert.equal(guard.holdsExact(2), false);
  assert.equal(guard.holdsExact(3), false);
  assert.equal(guard.holdsExact(4), true);
  assert.equal(guard.holdsExact(5), false);

  const plain = (report) => report.mmsi === 1;
  assert.equal(exactIngest(plain, null), plain);
});

test('a report stored for its static data alone does not hold a vessel exact', () => {
  const guard = createFixGuard({ now: () => NOW });
  const ingest = exactIngest(() => true, guard);

  // A ferry without a fix, as each feed writes it.
  for (const [mmsi, position] of [
    [1, null],
    [2, {}],
    [3, { lat: 0, lon: 0 }],
    [4, { lat: 91, lon: 181 }],
    [5, { lat: null, lon: null, timeMs: NOW }],
  ]) {
    assert.equal(ingest({ mmsi, position, static: { name: 'NO FIX' } }), true);
    assert.equal(guard.holdsExact(mmsi), false, JSON.stringify(position));
  }
  assert.equal(guard.size(), 0);

  // The store takes numbers written as text, so they mark the vessel too.
  ingest({ mmsi: 6, position: { lat: '59.9', lon: '10.7' } });
  assert.equal(guard.holdsExact(6), true);
});
