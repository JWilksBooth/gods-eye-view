import test from 'node:test';
import assert from 'node:assert/strict';
import { createVesselLayer } from './index.js';

const noop = () => {};
const layer = createVesselLayer({
  source: { getSnapshot: noop },
  services: {
    context: {},
    trails: {},
    labels: {},
    picking: {},
    overlay: {},
    geoid: {},
    sprites: {},
    focus: {},
    worldFocus: {},
    render: {},
  },
});

const record = (extra = {}) => ({
  mmsi: '244700001',
  name: 'NORTHERN STAR',
  lat: 51.95,
  lon: 4.05,
  type: '70',
  speed: 12,
  course: 92,
  heading: 90,
  destination: '',
  lastPositionUtc: '2026-10-01T11:22:33Z',
  missedRefreshes: 0,
  callsign: '',
  navStatus: null,
  lengthM: null,
  beamM: null,
  draughtM: null,
  eta: '',
  aisClass: '',
  ...extra,
});
const selected = (extra) =>
  layer.buildSelectedVesselCard(record(extra)).details;

test('a vessel that reports no AIS detail keeps the short selected card', () => {
  assert.deepEqual(selected(), [
    'CARGO · 12.0KT · 90°',
    'MMSI 244700001 · POS: 11:22:33Z',
  ]);
  assert.deepEqual(selected({ destination: 'ROTTERDAM', missedRefreshes: 1 }), [
    'CARGO · 12.0KT · 90°',
    '→ ROTTERDAM',
    'MMSI 244700001 · POS: 11:22:33Z · STALE',
  ]);
  // A record from before these fields existed has none of them at all.
  const {
    callsign,
    navStatus,
    lengthM,
    beamM,
    draughtM,
    eta,
    aisClass,
    ...older
  } = record();
  assert.deepEqual(layer.buildSelectedVesselCard(older).details, [
    'CARGO · 12.0KT · 90°',
    'MMSI 244700001 · POS: 11:22:33Z',
  ]);
});

test('a vessel that reports everything fills the card, in seven lines', () => {
  const details = selected({
    navStatus: 5,
    lengthM: 180,
    beamM: 26,
    draughtM: 7.8,
    callsign: 'PBQR',
    aisClass: 'A',
    destination: 'ROTTERDAM',
    eta: '03-05 06:30',
    missedRefreshes: 2,
  });
  assert.deepEqual(details, [
    'CARGO · 12.0KT · 90°',
    'Moored',
    'LOA 180 m · beam 26 m · draught 7.8 m',
    'Callsign PBQR · AIS class A',
    '→ ROTTERDAM',
    'ETA 03-05 06:30 UTC',
    'MMSI 244700001 · POS: 11:22:33Z · STALE',
  ]);
  assert.equal(details.length, 7);
});

test('each line shows only the parts that are known', () => {
  const middle = (extra) => selected(extra).slice(1, -1);
  assert.deepEqual(middle({ lengthM: 12.5 }), ['LOA 12.5 m']);
  assert.deepEqual(middle({ beamM: 4 }), ['beam 4 m']);
  assert.deepEqual(middle({ draughtM: 1.85 }), ['draught 1.9 m']);
  assert.deepEqual(middle({ lengthM: 90, draughtM: 4.3 }), [
    'LOA 90 m · draught 4.3 m',
  ]);
  assert.deepEqual(middle({ lengthM: 26.04, beamM: 1022 }), [
    'LOA 26 m · beam 1022 m',
  ]);
  // Zero is AIS for "not entered", and a size is never negative.
  assert.deepEqual(middle({ lengthM: 0, beamM: -3, draughtM: Number.NaN }), []);
  assert.deepEqual(middle({ callsign: 'MABC5' }), ['Callsign MABC5']);
  assert.deepEqual(middle({ callsign: '   ' }), []);
  assert.deepEqual(middle({ aisClass: 'B' }), ['AIS class B']);
  assert.deepEqual(middle({ eta: '12-31 23:59' }), ['ETA 12-31 23:59 UTC']);
  assert.deepEqual(middle({ navStatus: 1, eta: '06-14 00:00' }), [
    'At anchor',
    'ETA 06-14 00:00 UTC',
  ]);
});

test('navigational status reads in words, and the undefined codes are left out', () => {
  const status = (navStatus) => selected({ navStatus }).slice(1, -1);
  for (const [code, words] of [
    [0, 'Under way using engine'],
    [1, 'At anchor'],
    [2, 'Not under command'],
    [3, 'Restricted manoeuvrability'],
    [4, 'Constrained by draught'],
    [5, 'Moored'],
    [6, 'Aground'],
    [7, 'Engaged in fishing'],
    [8, 'Under way sailing'],
    [11, 'Towing astern'],
    [12, 'Pushing ahead or towing alongside'],
    [14, 'AIS-SART active'],
  ])
    assert.deepEqual(status(code), [words], String(code));
  for (const code of [9, 10, 13, 15, -1, 99, null, undefined, '5x'])
    assert.deepEqual(status(code), [], String(code));
});

test('the ambient card stays one line, whatever the vessel reports', () => {
  const card = layer.buildVesselCard(
    record({
      navStatus: 5,
      lengthM: 180,
      beamM: 26,
      draughtM: 7.8,
      callsign: 'PBQR',
      aisClass: 'A',
      destination: 'ROTTERDAM',
      eta: '03-05 06:30',
    }),
  );
  assert.deepEqual(card.details, ['CARGO · 12.0KT · 90°']);
  assert.equal(card.selected, false);
});

test('both cards take the accent of the vessel category', () => {
  const cargo = record();
  assert.equal(layer.buildVesselCard(cargo).accent, '57, 213, 255');
  assert.equal(layer.buildSelectedVesselCard(cargo).accent, '57, 213, 255');
  // No type on a Class B transponder is a recreational vessel, on the cards
  // as on the chevron and in the legend.
  const sloop = record({ type: '', aisClass: 'B' });
  assert.equal(layer.buildVesselCard(sloop).accent, '197, 155, 255');
  assert.equal(layer.buildSelectedVesselCard(sloop).accent, '197, 155, 255');
  const unknown = record({ type: '' });
  assert.equal(layer.buildSelectedVesselCard(unknown).accent, '143, 183, 201');
});

test('only the sea edition names the feed a vessel was heard through and slides its card', () => {
  // The default edition has one vessel source, so its card stays as it was.
  assert.deepEqual(selected({ feed: 'AISStream' }), [
    'CARGO · 12.0KT · 90°',
    'MMSI 244700001 · POS: 11:22:33Z',
  ]);

  const previous = process.env.GEV_EDITION;
  process.env.GEV_EDITION = 'poseidon';
  try {
    const sea = createVesselLayer({
      source: { getSnapshot: noop },
      services: {
        context: {},
        trails: {},
        labels: {},
        picking: {},
        overlay: {},
        geoid: {},
        sprites: {},
        focus: {},
        worldFocus: {},
        render: {},
      },
    });
    const details = (extra) =>
      sea.buildSelectedVesselCard(record(extra)).details;
    // Its selected card also moves clear of the HUD; the ambient ones do not.
    assert.equal(sea.buildSelectedVesselCard(record()).slides, true);
    assert.equal(sea.buildVesselCard(record()).slides, undefined);
    assert.equal(layer.buildSelectedVesselCard(record()).slides, undefined);
    assert.deepEqual(details({ feed: 'Open Waters (BarentsWatch)' }), [
      'CARGO · 12.0KT · 90°',
      'MMSI 244700001 · POS: 11:22:33Z',
      'Open Waters (BarentsWatch)',
    ]);
    // A row without a feed name adds nothing.
    assert.equal(details({ feed: '' }).length, 2);
    assert.equal(details().length, 2);
  } finally {
    if (previous === undefined) delete process.env.GEV_EDITION;
    else process.env.GEV_EDITION = previous;
  }
});
