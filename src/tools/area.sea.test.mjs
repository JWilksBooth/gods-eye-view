import assert from 'node:assert/strict';
import test from 'node:test';

// This file is the sea edition's side: the edition is named before anything
// that reads it is loaded, as the MCP entry does for `--edition poseidon`.
process.env.GEV_EDITION = 'poseidon';
const { areaCenter, areaContains, resolveArea, resolvePoint } =
  await import('./area.js');
const { composeCatalog, toolsForEdition } = await import('./index.js');
const { placeFromGeocodeResult } = await import('./places.js');

/** A geocoder's answer for a place at [lat, lon] with a box this far around. */
const geocoded = (name, lat, lon, [south, west, north, east]) =>
  placeFromGeocodeResult({
    formatted_address: name,
    geometry: {
      location: { lat, lng: lon },
      viewport: {
        southwest: { lat: south, lng: west },
        northeast: { lat: north, lng: east },
      },
    },
  });
/** The box some geocoders give what they hold as one point. */
const around = (lat, lon, by = 0.00005) => [
  lat - by,
  lon - by,
  lat + by,
  lon + by,
];

function geocoder(answers) {
  const asked = [];
  return {
    asked,
    services: {
      places: {
        async resolve(name) {
          asked.push(name);
          return answers[name] ?? null;
        },
      },
    },
  };
}

test('a named water is known without a geocoder, and its box is called approximate', async () => {
  const { asked, services } = geocoder({});
  const gulf = await resolveArea({ place: 'Gulf of Mexico' }, { services });
  assert.equal(gulf.label, 'the Gulf of Mexico (approximate box)');
  assert.deepEqual(
    [gulf.west, gulf.south, gulf.east, gulf.north],
    [-98, 18, -81.7, 31],
  );
  // Centred on open water, not on whatever the middle of the box is.
  assert.deepEqual(areaCenter(gulf), { lat: 25, lon: -90 });
  assert.deepEqual(asked, []);
  // It needs no geocoder to be there at all.
  const fiji = await resolveArea({ place: 'Fiji' });
  assert.ok(fiji.west > fiji.east);
  assert.ok(areaContains(fiji, { lat: -18.13, lon: 178.42 }));
  assert.ok(!areaContains(fiji, { lat: -20.3, lon: 118.6 }), 'Port Hedland');
});

test('any other place is the geocoder’s, as before', async () => {
  const { asked, services } = geocoder({
    Rotterdam: geocoded(
      'Rotterdam, Netherlands',
      51.92,
      4.48,
      [51.84, 3.94, 52, 4.6],
    ),
  });
  assert.deepEqual(await resolveArea({ place: 'Rotterdam' }, { services }), {
    label: 'Rotterdam, Netherlands',
    west: 3.94,
    south: 51.84,
    east: 4.6,
    north: 52,
    point: { lat: 51.92, lon: 4.48 },
  });
  assert.deepEqual(asked, ['Rotterdam']);
  await assert.rejects(
    resolveArea({ place: 'Nowhere' }, { services }),
    /No place matched "Nowhere"/,
  );
  await assert.rejects(
    resolveArea({ place: 'Rotterdam' }),
    (error) => error.code === 'unsupported',
  );
});

test('a place with nothing to search in is refused, with the way to ask instead', async () => {
  const { services } = geocoder({
    'Stellwagen Bank': geocoded(
      'Stellwagen Bank',
      42.3,
      -70.3,
      around(42.3, -70.3),
    ),
    'United States': geocoded(
      'United States',
      39.78,
      -100.45,
      [-14.76, -179.9, 71.6, 179.9],
    ),
  });
  await assert.rejects(
    resolveArea({ place: 'Stellwagen Bank' }, { services }),
    (error) =>
      error.code === 'invalid_arguments' &&
      error.message ===
        '"Stellwagen Bank" was found only as a point (42.3000, -70.3000), not ' +
          'as an area to search; give lat and lon with radius_km, or a bbox',
  );
  await assert.rejects(
    resolveArea({ place: 'United States' }, { services }),
    (error) =>
      error.code === 'invalid_arguments' &&
      /only as a box all the way round the world; give a bbox/.test(
        error.message,
      ),
  );
  // Russia's own extent, written across the antimeridian, is wide but a box.
  const russia = geocoder({
    Russia: geocoded('Russia', 64.7, 97.7, [41.2, 19.6, 81.9, -169]),
  });
  const area = await resolveArea({ place: 'Russia' }, russia);
  assert.equal(area.label, 'Russia');
  assert.ok(area.west > area.east);
});

test('a water named with its state or country is found where the geocoder puts it', async () => {
  const { asked, services } = geocoder({
    'Monterey Bay, California': geocoded(
      'Monterey Bay, California, United States',
      36.8,
      -121.9,
      around(36.8, -121.9),
    ),
    // A bay of the same name on the other side of the world is another bay.
    'Tokyo Bay, Florida': geocoded('Tokyo Bay', 27, -82, around(27, -82)),
    'Baltic, Ohio': geocoded(
      'Baltic, Ohio, United States',
      40.44,
      -81.7,
      [40.43, -81.72, 40.45, -81.69],
    ),
  });
  const bay = await resolveArea(
    { place: 'Monterey Bay, California' },
    { services },
  );
  assert.equal(bay.label, 'Monterey Bay (approximate box)');
  assert.deepEqual(asked, ['Monterey Bay, California']);
  await assert.rejects(
    resolveArea({ place: 'Tokyo Bay, Florida' }, { services }),
    /found only as a point \(27\.0000, -82\.0000\)/,
  );
  const town = await resolveArea({ place: 'Baltic, Ohio' }, { services });
  assert.equal(town.label, 'Baltic, Ohio, United States');
});

test('a question about one spot takes any place, and says where in a sea it is', async () => {
  const { services } = geocoder({
    'Stellwagen Bank': geocoded(
      'Stellwagen Bank',
      42.3,
      -70.3,
      around(42.3, -70.3),
    ),
  });
  assert.deepEqual(
    await resolvePoint({ place: 'Stellwagen Bank' }, { services }),
    { label: 'Stellwagen Bank', lat: 42.3, lon: -70.3 },
  );
  assert.deepEqual(await resolvePoint({ place: 'Gulf of Mexico' }), {
    label: 'a point in the Gulf of Mexico (25.00, -90.00)',
    lat: 25,
    lon: -90,
  });
});

test('a view can be opened on a point, and on a named water', async () => {
  const { services } = geocoder({
    'Stellwagen Bank': geocoded(
      'Stellwagen Bank',
      42.3,
      -70.3,
      around(42.3, -70.3),
    ),
  });
  const catalog = composeCatalog({
    tools: toolsForEdition(),
    services: { ...services, app: { baseUrl: 'http://localhost:4180/' } },
  });
  const bank = await catalog.call('show_in_poseidon', {
    area: { place: 'Stellwagen Bank' },
  });
  assert.match(bank.summary, /^Open Stellwagen Bank in Poseidon: /);
  const strait = await catalog.call('show_in_poseidon', {
    area: { place: 'Strait of Hormuz' },
  });
  assert.match(strait.summary, /^Open the Strait of Hormuz in Poseidon: /);
  assert.equal(strait.data.view.camera.lat, 26.5);
  assert.ok(strait.data.view.camera.altitude_m > 100_000);
});
