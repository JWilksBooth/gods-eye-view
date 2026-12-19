import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  VESSEL_CATEGORIES,
  VESSEL_CATEGORY_GROUPS,
  vesselCategory,
  vesselCategoryGroup,
  vesselCategoryStyle,
} from './vesselCategories.js';

test('the categories and their groups are the ones the layer row shows, in order', () => {
  assert.deepEqual(
    VESSEL_CATEGORIES.map(({ id, label, color, group }) => [
      id,
      label,
      color,
      group,
    ]),
    [
      ['cargo', 'Cargo', '#39d5ff', 'commercial'],
      ['tanker', 'Tanker', '#ffb347', 'commercial'],
      ['passenger', 'Passenger', '#ff7adf', 'commercial'],
      ['fishing', 'Fishing', '#7cff9b', 'fishing'],
      ['recreational', 'Recreational', '#c59bff', 'recreational'],
      ['service', 'Tugs & service', '#f7f0a3', 'service'],
      ['government', 'Military & patrol', '#ff6b6b', 'government'],
      ['highspeed', 'High-speed craft', '#ffd166', 'commercial'],
      ['other', 'Other / unknown', '#8fb7c9', 'other'],
    ],
  );
  assert.deepEqual(
    VESSEL_CATEGORY_GROUPS.map(({ id, label }) => [id, label]),
    [
      ['commercial', 'Commercial'],
      ['fishing', 'Fishing'],
      ['recreational', 'Recreational'],
      ['service', 'Service'],
      ['government', 'Government'],
      ['other', 'Other'],
    ],
  );
  assert.ok(Object.isFrozen(VESSEL_CATEGORIES));
  assert.ok(Object.isFrozen(VESSEL_CATEGORY_GROUPS));
  assert.ok(VESSEL_CATEGORIES.every(Object.isFrozen));
  assert.ok(VESSEL_CATEGORY_GROUPS.every(Object.isFrozen));
  // Every category sits in a group that exists, and no group is empty.
  const groups = new Set(VESSEL_CATEGORY_GROUPS.map((group) => group.id));
  for (const category of VESSEL_CATEGORIES)
    assert.ok(groups.has(category.group), category.id);
  for (const group of groups)
    assert.ok(
      VESSEL_CATEGORIES.some((category) => category.group === group),
      group,
    );
  assert.equal(
    new Set(VESSEL_CATEGORIES.map((category) => category.color)).size,
    VESSEL_CATEGORIES.length,
  );
});

// ITU-R M.1371 ship type codes.
const CODE_CATEGORIES = {
  30: 'fishing',
  31: 'service', // towing
  32: 'service', // towing, long or wide
  33: 'service', // dredging or underwater operations
  34: 'service', // diving operations
  35: 'government', // military operations
  36: 'recreational', // sailing
  37: 'recreational', // pleasure craft
  50: 'service', // pilot vessel
  51: 'government', // search and rescue
  52: 'service', // tug
  53: 'service', // port tender
  54: 'service', // anti-pollution
  55: 'government', // law enforcement
  58: 'service', // medical transport
};
const DECADE_CATEGORIES = {
  4: 'highspeed',
  6: 'passenger',
  7: 'cargo',
  8: 'tanker',
};

test('every AIS ship type code has a category', () => {
  for (let code = 1; code <= 99; code++) {
    const expected =
      CODE_CATEGORIES[code] ||
      DECADE_CATEGORIES[Math.floor(code / 10)] ||
      'other';
    assert.equal(vesselCategory({ type: String(code) }), expected, code);
    assert.equal(vesselCategory({ type: code }), expected, code);
  }
});

test('types a feed sends as text classify like the codes', () => {
  for (const [type, expected] of [
    ['Crude Oil Tanker', 'tanker'],
    ['LNG Tanker', 'tanker'],
    ['Cargo', 'cargo'],
    ['Container Ship', 'cargo'],
    ['Bulk Carrier', 'cargo'],
    ['Vehicles Carrier', 'cargo'],
    ['Passenger/Ferry', 'passenger'],
    ['Cruise Ship', 'passenger'],
    ['Fishing', 'fishing'],
    ['Stern Trawler', 'fishing'],
    ['Tug', 'service'],
    ['Towing', 'service'],
    ['Pilot Vessel', 'service'],
    ['Offshore Supply Vessel', 'service'],
    ['Service Vessel', 'service'],
    ['Dredger', 'service'],
    ['Dredging or underwater ops', 'service'],
    ['Diving ops', 'service'],
    ['Port Tender', 'service'],
    ['Sailing Vessel', 'recreational'],
    ['Yacht', 'recreational'],
    ['Pleasure Craft', 'recreational'],
    ['Military ops', 'government'],
    ['Navy', 'government'],
    ['Naval Auxiliary', 'government'],
    ['Warship', 'government'],
    ['Coast Guard', 'government'],
    ['Coastguard cutter', 'government'],
    ['Patrol Vessel', 'government'],
    ['Law Enforcement', 'government'],
    ['Search and Rescue vessel', 'government'],
    ['Search & Rescue', 'government'],
    ['SAR', 'government'],
    ['High speed craft', 'highspeed'],
    ['High-Speed Craft', 'highspeed'],
    ['HSC', 'highspeed'],
    ['Other', 'other'],
    ['Research Vessel', 'other'],
    ['Wing in ground', 'other'],
    ['Navigation aid', 'other'],
  ]) {
    assert.equal(vesselCategory({ type }), expected, type);
    assert.equal(vesselCategory({ type: type.toUpperCase() }), expected, type);
    assert.equal(vesselCategory({ type: type.toLowerCase() }), expected, type);
  }
  // The more specific reading wins where a type names two families.
  assert.equal(vesselCategory({ type: 'Fishery Patrol Vessel' }), 'government');
  assert.equal(
    vesselCategory({ type: 'High-speed passenger ferry' }),
    'highspeed',
  );
});

test('a vessel that reports no type is sorted by its class and MMSI', () => {
  for (const type of ['', '0', 0, '100', '255', null, undefined, '   ']) {
    assert.equal(vesselCategory({ type, aisClass: 'B' }), 'recreational', type);
    assert.equal(vesselCategory({ type, aisClass: 'b' }), 'recreational', type);
    assert.equal(vesselCategory({ type, aisClass: 'A' }), 'other', type);
    assert.equal(vesselCategory({ type, aisClass: '' }), 'other', type);
    assert.equal(vesselCategory({ type }), 'other', type);
  }
  // 111MIDxxx is a search-and-rescue aircraft, whatever transponder it flies.
  assert.equal(vesselCategory({ mmsi: '111232506' }), 'government');
  assert.equal(
    vesselCategory({ mmsi: 111232506, aisClass: 'B' }),
    'government',
  );
  assert.equal(vesselCategory({ mmsi: '211232506' }), 'other');
  assert.equal(vesselCategory({ mmsi: '1112325' }), 'other');

  // A reported type always decides, Class B or not.
  assert.equal(vesselCategory({ type: '70', aisClass: 'B' }), 'cargo');
  assert.equal(vesselCategory({ type: '30', aisClass: 'B' }), 'fishing');
  assert.equal(vesselCategory({ type: '90', aisClass: 'B' }), 'other');
  assert.equal(
    vesselCategory({ type: '52', mmsi: '111232506', aisClass: 'B' }),
    'service',
  );
  assert.equal(vesselCategory(), 'other');
  assert.equal(vesselCategory(null), 'other');
  assert.equal(vesselCategory({}), 'other');
});

test('a vessel record classifies as it is', () => {
  // The fields are the ones a layer record carries (records.js).
  const record = {
    mmsi: '244123456',
    name: 'SEA BREEZE',
    type: '37',
    aisClass: 'B',
    lat: 52,
    lon: 4,
  };
  assert.equal(vesselCategory(record), 'recreational');
  assert.equal(vesselCategoryGroup(vesselCategory(record)), 'recreational');
});

test('a category resolves to its group and its colours', () => {
  assert.deepEqual(
    VESSEL_CATEGORIES.map((category) => vesselCategoryGroup(category.id)),
    VESSEL_CATEGORIES.map((category) => category.group),
  );
  assert.equal(vesselCategoryGroup('highspeed'), 'commercial');
  assert.equal(vesselCategoryGroup('nonsense'), 'other');
  assert.equal(vesselCategoryGroup(undefined), 'other');

  assert.deepEqual(vesselCategoryStyle('cargo'), {
    color: '#39d5ff',
    accent: '57, 213, 255',
  });
  assert.deepEqual(vesselCategoryStyle('recreational'), {
    color: '#c59bff',
    accent: '197, 155, 255',
  });
  assert.deepEqual(vesselCategoryStyle('other'), {
    color: '#8fb7c9',
    accent: '143, 183, 201',
  });
  assert.equal(vesselCategoryStyle('nonsense'), vesselCategoryStyle('other'));
  for (const category of VESSEL_CATEGORIES) {
    const style = vesselCategoryStyle(category.id);
    assert.equal(style.color, category.color);
    assert.match(style.accent, /^\d{1,3}, \d{1,3}, \d{1,3}$/);
  }
});

test('many distinct text types do not grow the lookup without bound', () => {
  for (let index = 0; index < 5000; index++)
    assert.equal(vesselCategory({ type: `Survey craft ${index}` }), 'other');
  assert.equal(vesselCategory({ type: 'Tanker' }), 'tanker');
});

test('the module stays portable: no browser, Cesium or catalog imports', async () => {
  const source = await readFile(
    new URL('./vesselCategories.js', import.meta.url),
    'utf8',
  );
  const imports = [...source.matchAll(/from '([^']+)'/g)].map(
    (match) => match[1],
  );
  assert.deepEqual(imports.sort(), ['../i18n/marker.js', './vesselTypes.js']);
  for (const forbidden of ['document', 'window.', 'Cesium'])
    assert.equal(source.includes(forbidden), false, forbidden);
});
