import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  accentForVessel,
  accentForVesselType,
  applyVesselOverlayPolicy,
  normalizeVesselType,
  vesselCss,
  vesselOverlayCohortLimit,
  vesselTypeCss,
} from './vesselLabels.js';

test('normalizeVesselType maps numeric AIS codes to type families', () => {
  assert.equal(normalizeVesselType('30'), 'FISHING');
  assert.equal(normalizeVesselType('31'), 'TOWING');
  assert.equal(normalizeVesselType('35'), 'MILITARY');
  assert.equal(normalizeVesselType('36'), 'SAILING');
  assert.equal(normalizeVesselType('37'), 'PLEASURE');
  assert.equal(normalizeVesselType('40'), 'HIGH-SPEED');
  assert.equal(normalizeVesselType('50'), 'PILOT');
  assert.equal(normalizeVesselType('51'), 'SAR');
  assert.equal(normalizeVesselType('52'), 'TUG');
  assert.equal(normalizeVesselType('60'), 'PASSENGER');
  assert.equal(normalizeVesselType('71'), 'CARGO');
  assert.equal(normalizeVesselType('84'), 'TANKER');
  assert.equal(normalizeVesselType('90'), 'OTHER');
});

test('normalizeVesselType preserves text and degrades unknown codes', () => {
  assert.equal(normalizeVesselType('Crude Oil Tanker'), 'Crude Oil Tanker');
  assert.equal(normalizeVesselType('0'), '');
  assert.equal(normalizeVesselType('25'), 'OTHER');
  assert.equal(normalizeVesselType('100'), '');
  assert.equal(normalizeVesselType('255'), '');
  assert.equal(normalizeVesselType(undefined), '');
});

test('vessel type CSS and card accents stay paired', () => {
  assert.equal(vesselTypeCss('Crude Oil Tanker'), '#ffb347');
  assert.equal(vesselTypeCss('Container Ship'), '#39d5ff');
  assert.equal(vesselTypeCss('Passenger/Ferry'), '#ff7adf');
  assert.equal(vesselTypeCss('Fishing'), '#7cff9b');
  assert.equal(vesselTypeCss('Tug'), '#f7f0a3');
  assert.equal(accentForVesselType('Tanker'), '255, 179, 71');
  assert.equal(accentForVesselType('Cargo'), '57, 213, 255');
  assert.equal(accentForVesselType('Passenger'), '255, 122, 223');
  assert.equal(accentForVesselType('Fishing'), '124, 255, 155');
  assert.equal(accentForVesselType('Pilot Vessel'), '247, 240, 163');
  // A dredger is a working craft: it left the old catch-all cargo cyan.
  assert.equal(accentForVesselType('Dredger'), '247, 240, 163');
  assert.equal(accentForVesselType('84'), '255, 179, 71');
  assert.equal(vesselTypeCss('62'), '#ff7adf');
});

test('every vessel category has its own colour, and an unknown type is not cargo', () => {
  for (const [type, css, accent] of [
    ['36', '#c59bff', '197, 155, 255'],
    ['Pleasure Craft', '#c59bff', '197, 155, 255'],
    ['35', '#ff6b6b', '255, 107, 107'],
    ['Search and Rescue', '#ff6b6b', '255, 107, 107'],
    ['Patrol Vessel', '#ff6b6b', '255, 107, 107'],
    ['40', '#ffd166', '255, 209, 102'],
    ['High Speed Craft', '#ffd166', '255, 209, 102'],
    ['', '#8fb7c9', '143, 183, 201'],
    ['0', '#8fb7c9', '143, 183, 201'],
    ['90', '#8fb7c9', '143, 183, 201'],
    ['Research Vessel', '#8fb7c9', '143, 183, 201'],
    [undefined, '#8fb7c9', '143, 183, 201'],
  ]) {
    assert.equal(vesselTypeCss(type), css, String(type));
    assert.equal(accentForVesselType(type), accent, String(type));
  }
});

test('a vessel record is coloured by its category, AIS class included', () => {
  const sloop = { type: '', aisClass: 'B', mmsi: '244000001' };
  assert.equal(vesselCss(sloop), '#c59bff');
  assert.equal(accentForVessel(sloop), '197, 155, 255');
  // The type alone cannot know the class, so the record forms are the ones
  // the chevron and the cards use.
  assert.equal(vesselTypeCss(sloop.type), '#8fb7c9');
  assert.equal(vesselCss({ type: '70', aisClass: 'B' }), '#39d5ff');
  assert.equal(vesselCss(undefined), '#8fb7c9');
  assert.equal(accentForVessel(null), '143, 183, 201');
});

test('vessel viewport cohort preserves the shipped 118px grid density', () => {
  assert.equal(vesselOverlayCohortLimit(1600, 900), 112);
  assert.equal(vesselOverlayCohortLimit(1920, 1080), 170);
  assert.equal(vesselOverlayCohortLimit(1920, 1080, 80), 80);
  assert.equal(vesselOverlayCohortLimit(10000, 10000), 900, 'the shipped row ceiling remains absolute');
  assert.equal(vesselOverlayCohortLimit(0, 1080), 0);
  assert.equal(vesselOverlayCohortLimit(1920, 1080, 0), 0);
});

test('vessel host policy uses always-on shared fade and protected selected lane', () => {
  const position = { x: 1, y: 2, z: 3 };
  const ambient = applyVesselOverlayPolicy({
    id: 'vessel:1', position, title: 'AMBIENT', gapPx: 10, selected: false,
  });
  assert.equal(ambient.variant, 'card');
  assert.equal(ambient.protected, false);
  assert.equal(ambient.collisionGroup, 'ambient-card');
  assert.equal(ambient.edgeFade, 'keyhole');
  assert.equal(ambient.maxDistance, 5_000_000);
  assert.equal(ambient.distanceFadeStartRatio, 0.7);
  assert.equal(ambient.cardStyle, 'tactical');
  assert.equal(ambient.verticalOnly, true);

  const selected = applyVesselOverlayPolicy({
    id: 'vessel:2', position, title: 'SELECTED', gapPx: 12, selected: true,
  });
  assert.equal(selected.variant, 'selected');
  assert.equal(selected.verticalOnly, false, 'selected detail can clear panels on either side');
  assert.equal(selected.protected, true);
  assert.equal(selected.collisionGroup, 'ambient-card');
  assert.equal(selected.maxDistance, Number.POSITIVE_INFINITY);
  assert.equal(selected.edgeFade, 'keyhole');
  assert.equal(selected.slides, undefined);

  // The sea edition's selected card moves clear of the HUD, at full strength.
  const sliding = applyVesselOverlayPolicy({
    id: 'vessel:3', position, title: 'SLIDING', selected: true, slides: true,
  });
  assert.equal(sliding.slides, true);
  assert.equal(sliding.edgeFade, 'none');
});

test('vesselLabels cannot resurrect a dedicated renderer', async () => {
  const source = await readFile(new URL('./vesselLabels.js', import.meta.url), 'utf8');
  for (const forbidden of [
    'document.createElement',
    "createElement('canvas')",
    'postRender.addEventListener',
    'worldToWindowCoordinates',
    'requestAnimationFrame',
    "id = 'vessel-labels'",
  ]) {
    assert.equal(source.includes(forbidden), false, `dedicated renderer token returned: ${forbidden}`);
  }
});
