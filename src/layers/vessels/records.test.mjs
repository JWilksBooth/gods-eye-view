import test from 'node:test';
import assert from 'node:assert/strict';
import { VesselRecords, normalizeVessel } from './records.js';
const noop = () => {};
const row = (mmsi, fields = {}) => ({
  mmsi,
  lat: 51.93,
  lon: 4.05,
  name: mmsi,
  speed: 8,
  ...fields,
});
function setup() {
  let now = 1000;
  const store = new VesselRecords({ now: () => now });
  const events = [];
  const effects = {
    add: (record) => events.push(['add', record]),
    beforeUpdate: (record) => record.type,
    updated: (record, before) => events.push(['update', record, before]),
    remove: (record, evicted) =>
      events.push(['remove', record, evicted, store.byMmsi.has(record.mmsi)]),
    removed: (id) => events.push(['removed', id, store.byMmsi.has(id)]),
    staleSelected: (record) => events.push(['stale', record]),
  };
  return {
    store,
    events,
    advance: (ms) => {
      now += ms;
    },
    reconcile: (rows, options = {}) => store.reconcile(rows, options, effects),
  };
}

test('vessel reconciliation preserves record identity and first duplicate while emitting plain metadata', () => {
  const probe = setup();
  probe.reconcile([
    row('111', { type: 'Cargo' }),
    row('222'),
    row('222', { name: 'duplicate' }),
    row('bad', { lat: NaN }),
  ]);
  assert.equal(probe.store.byMmsi.size, 2);
  assert.equal(probe.store.byMmsi.get('222').name, '222');
  const record = probe.store.byMmsi.get('111');
  probe.reconcile([row('111', { lat: 51.94, type: 'Tanker' })]);
  assert.equal(probe.store.byMmsi.get('111'), record);
  assert.equal(record.lat, 51.94);
  assert.equal(probe.events.find((event) => event[0] === 'update')[2], 'Cargo');
  assert.equal(probe.store.byMmsi.has('222'), false);
  for (const field of ['position', 'surfacePosition', 'normal', 'billboard'])
    assert.equal(Object.hasOwn(record, field), false);
  assert.deepEqual(structuredClone(record), record);
});

test('selected vessel remains pinned for three complete misses and teardown precedes removal', () => {
  const probe = setup();
  probe.reconcile([row('111'), row('222')]);
  const selectedRecord = probe.store.byMmsi.get('111');
  for (let i = 1; i <= 3; i++) {
    probe.reconcile([row('222')], { selectedRecord });
    assert.equal(probe.store.byMmsi.get('111'), selectedRecord);
    assert.equal(selectedRecord.missedRefreshes, i);
  }
  probe.reconcile([row('222')], { selectedRecord });
  assert.equal(probe.store.byMmsi.has('111'), false);
  const removal = probe.events.find(
    (event) => event[0] === 'remove' && event[1] === selectedRecord,
  );
  assert.deepEqual(removal.slice(2), [true, true]);
  assert.deepEqual(
    probe.events.find((event) => event[0] === 'removed' && event[1] === '111'),
    ['removed', '111', false],
  );
});

test('partial retention respects age and row cap while preserving the selected contact', () => {
  const probe = setup();
  probe.reconcile([row('111'), row('222')], { cap: 2 });
  const selectedRecord = probe.store.byMmsi.get('111');
  probe.reconcile([row('333')], { complete: false, selectedRecord, cap: 2 });
  assert.deepEqual([...probe.store.byMmsi.keys()], ['111', '333']);
  assert.equal(selectedRecord.missedRefreshes, 1);
  probe.advance(5 * 60 * 1000);
  probe.reconcile([row('333')], { complete: false, selectedRecord, cap: 2 });
  assert.equal(probe.store.byMmsi.has('111'), false);
  assert.equal(
    probe.events.find(
      (event) => event[0] === 'remove' && event[1] === selectedRecord,
    )[2],
    true,
  );
});

test('unkeyed records rebuild on each refresh and numeric coercion keeps unknown values null', () => {
  const probe = setup();
  probe.reconcile([row('', { speed: '', course: '12.5', heading: 'bad' })]);
  const original = probe.store.unkeyed[0];
  assert.equal(original.speed, null);
  assert.equal(original.course, 12.5);
  assert.equal(original.heading, null);
  probe.reconcile([row('')]);
  assert.notEqual(probe.store.unkeyed[0], original);
  assert.equal(
    probe.events.some(
      (event) => event[0] === 'remove' && event[1] === original,
    ),
    true,
  );
  assert.equal(probe.store.byMmsi.size, 0);
  assert.equal(probe.store.all.length, 1);
  assert.equal(normalizeVessel(row('bad', { lon: Infinity })), null);
});

test('AIS detail is normalized onto the record and follows every update', () => {
  const bare = normalizeVessel(row('111'));
  assert.deepEqual(
    [
      bare.callsign,
      bare.navStatus,
      bare.lengthM,
      bare.beamM,
      bare.draughtM,
      bare.eta,
      bare.aisClass,
    ],
    ['', null, null, null, null, '', ''],
  );
  const full = normalizeVessel(
    row('111', {
      callsign: 'PBQR',
      nav_status: 0,
      length: 180,
      beam: '26',
      draught: 7.8,
      eta: '03-05 06:30',
      ais_class: 'a',
    }),
  );
  assert.deepEqual(
    [
      full.callsign,
      full.navStatus,
      full.lengthM,
      full.beamM,
      full.draughtM,
      full.eta,
      full.aisClass,
    ],
    ['PBQR', 0, 180, 26, 7.8, '03-05 06:30', 'A'],
  );
  // Status 15 is AIS for "not defined"; a size of zero is one not entered.
  const unset = normalizeVessel(
    row('111', {
      nav_status: 15,
      length: 0,
      beam: -1,
      draught: 'deep',
      ais_class: 'C',
    }),
  );
  assert.deepEqual(
    [
      unset.navStatus,
      unset.lengthM,
      unset.beamM,
      unset.draughtM,
      unset.aisClass,
    ],
    [null, null, null, null, ''],
  );
  assert.equal(
    normalizeVessel(row('111', { nav_status: 2.5 })).navStatus,
    null,
  );

  const probe = setup();
  probe.reconcile([row('111', { nav_status: 0, ais_class: 'A' })]);
  const record = probe.store.byMmsi.get('111');
  probe.reconcile([
    row('111', {
      callsign: 'PBQR',
      nav_status: 5,
      length: 180,
      beam: 26,
      draught: 7.8,
      eta: '03-05 06:30',
      ais_class: 'A',
    }),
  ]);
  assert.equal(probe.store.byMmsi.get('111'), record);
  assert.deepEqual(
    [
      record.callsign,
      record.navStatus,
      record.lengthM,
      record.beamM,
      record.draughtM,
      record.eta,
      record.aisClass,
    ],
    ['PBQR', 5, 180, 26, 7.8, '03-05 06:30', 'A'],
  );
  // A later row that no longer carries a value clears it: the row is the
  // server's current view of the vessel.
  probe.reconcile([row('111')]);
  assert.deepEqual(
    [record.callsign, record.navStatus, record.lengthM, record.eta],
    ['', null, null, ''],
  );
  assert.deepEqual(structuredClone(record), record);
});

test('a row the filter turns down is not stored, and a held vessel it turns down leaves at once', () => {
  const probe = setup();
  const rejected = [];
  const admit = (record) => record.type !== 'Sailing';
  const reconcile = (rows, options = {}) =>
    probe.store.reconcile(
      rows,
      { admit, ...options },
      {
        add: (record) => probe.events.push(['add', record]),
        beforeUpdate: noop,
        updated: noop,
        remove: (record, evicted) =>
          probe.events.push(['remove', record, evicted]),
        removed: (id) => probe.events.push(['removed', id]),
        staleSelected: noop,
        rejected: (record) => rejected.push(record.mmsi || record.name),
      },
    );
  reconcile([
    row('111', { type: 'Cargo' }),
    row('222', { type: 'Sailing' }),
    row('222', { type: 'Sailing', name: 'duplicate' }),
    row('', { type: 'Sailing', name: 'UNKEYED' }),
    row('', { type: 'Cargo', name: 'KEPT' }),
  ]);
  assert.deepEqual([...probe.store.byMmsi.keys()], ['111']);
  assert.deepEqual(
    probe.store.unkeyed.map((record) => record.name),
    ['KEPT'],
  );
  // Told once per vessel, so a tally of what is hidden counts vessels.
  assert.deepEqual(rejected, ['222', 'UNKEYED']);

  // A selected vessel whose row is now turned down goes with the rest: the
  // pin and the partial-feed retention are for vessels a snapshot missed.
  const selectedRecord = probe.store.byMmsi.get('111');
  reconcile([row('111', { type: 'Sailing' })], {
    complete: false,
    selectedRecord,
  });
  assert.equal(probe.store.byMmsi.has('111'), false);
  assert.deepEqual(
    probe.events.find(
      (event) => event[0] === 'remove' && event[1] === selectedRecord,
    ),
    ['remove', selectedRecord, true],
  );
  assert.equal(rejected.at(-1), '111');

  // Without an effect to tell, turning rows down still works.
  const quiet = setup();
  quiet.reconcile([row('111', { type: 'Sailing' }), row('222')], { admit });
  assert.deepEqual([...quiet.store.byMmsi.keys()], ['222']);
});

test('a held vessel the filter no longer admits leaves even when the rows do not mention it', () => {
  const probe = setup();
  probe.reconcile([
    row('111', { type: 'Cargo' }),
    row('222', { type: 'Sailing' }),
  ]);
  const selectedRecord = probe.store.byMmsi.get('222');
  probe.reconcile([row('111', { type: 'Cargo' })], {
    complete: false,
    selectedRecord,
    admit: (record) => record.type !== 'Sailing',
  });
  assert.deepEqual([...probe.store.byMmsi.keys()], ['111']);
  assert.equal(
    probe.events.find(
      (event) => event[0] === 'remove' && event[1] === selectedRecord,
    )[2],
    true,
  );
});

test('a replay re-applies known rows without ageing anything', () => {
  const probe = setup();
  probe.reconcile([row('111'), row('222'), row('333')]);
  const selectedRecord = probe.store.byMmsi.get('222');
  probe.advance(60_000);
  probe.reconcile([row('111')], { selectedRecord });
  assert.equal(selectedRecord.missedRefreshes, 1);
  assert.equal(probe.store.byMmsi.has('333'), false);
  const received = probe.store.byMmsi.get('111').receivedAtMs;

  probe.advance(30_000);
  for (let i = 0; i < 5; i++)
    probe.reconcile([row('111')], { selectedRecord, replay: true });
  assert.equal(probe.store.byMmsi.get('222'), selectedRecord);
  assert.equal(selectedRecord.missedRefreshes, 1, 'not a new miss');
  assert.equal(probe.store.byMmsi.get('111').receivedAtMs, received);
  assert.equal(
    probe.events.filter((event) => event[0] === 'stale').length,
    1,
    'only the real refresh marked the selection stale',
  );

  // A replay can still bring back rows the filter had turned down.
  probe.reconcile([row('111'), row('444')], { selectedRecord, replay: true });
  assert.deepEqual([...probe.store.byMmsi.keys()], ['111', '222', '444']);
  assert.equal(probe.store.all.length, 3);

  // The next real refresh counts again.
  probe.reconcile([row('111')], { selectedRecord });
  assert.equal(selectedRecord.missedRefreshes, 2);
  assert.equal(probe.store.byMmsi.has('444'), false);
});
