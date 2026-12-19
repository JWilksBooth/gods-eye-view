/**
 * The sea layer catalog: one descriptor per layer the sea edition adds.
 *
 * A feature descriptor names the `/api/marine` datasets a layer reads, the
 * kinds it draws (colour, size, legend label) and the fields its card shows;
 * an imagery descriptor names one public raster service. Every sea layer is
 * the generic feature layer (featureLayer.js) or imagery layer
 * (imageryLayer.js) given one of these.
 *
 * Pure data: no Cesium, no DOM. The tools read it too.
 */
import { msg } from '../../i18n/marker.js';

const GREY = '#6b7785';

const field = (key, label, format, companions) =>
  Object.freeze({
    key,
    label,
    ...(format ? { format } : {}),
    ...(companions ? { also: Object.freeze(companions) } : {}),
  });
/** A value that shares its field's card line: `Waves: 2 m · from SW 225°`. */
const also = (key, format, label) =>
  Object.freeze({
    key,
    ...(format ? { format } : {}),
    ...(label ? { label } : {}),
  });
const FROM = msg('from');
const TOWARD = msg('toward');
const GUSTS = msg('gusts');

/** Buoys report wind in metres per second; a mariner reads knots. */
const KNOTS_PER_MPS = 3600 / 1852;

// Card fields several layers share.
const COUNTRY = field('country', msg('Country'));
const STATUS = field('status', msg('Status'));
const OPERATOR = field('operator', msg('Operated by'));
const SOURCE = field('source', msg('Record'));
const SINCE = field('since', msg('Since'), 'year');
const WATER_DEPTH = field('waterDepth', msg('Water depth'), 'm');
const WATER_DEPTH_AT_POINT = field('depth', msg('Water depth'), 'm');

/** A zoomed-in view: dense seabed records are asked for by area. */
const REGIONAL_VIEW = Object.freeze({
  maxAltitudeM: 3_000_000,
  cellDeg: 2,
  maxSpanDeg: 30,
});
const LOCAL_VIEW = Object.freeze({
  maxAltitudeM: 1_500_000,
  cellDeg: 1,
  maxSpanDeg: 12,
});

const priorityByProp = (key) => (feature) => {
  const value = Number(feature.props?.[key]);
  return Number.isFinite(value) ? value : 0;
};

export const SEA_FEATURE_LAYERS = Object.freeze([
  // ── Ports and navigation ────────────────────────────────────────────────
  {
    id: 'sea-ports',
    group: 'ports',
    name: msg('Ports'),
    icon: '⚓',
    source: 'NGA World Port Index',
    datasets: ['nga-wpi'],
    updateInterval: 6 * 60 * 60_000,
    labelLimit: 45,
    blurb: msg(
      'Every port in the World Port Index: harbor size, depths, facilities and services.',
    ),
    kinds: {
      large: {
        label: msg('Large harbor'),
        color: '#ffd166',
        size: 11,
        priority: 4,
      },
      medium: {
        label: msg('Medium harbor'),
        color: '#f4a261',
        size: 9,
        priority: 3,
      },
      small: {
        label: msg('Small harbor'),
        color: '#7fd1e8',
        size: 7,
        priority: 2,
      },
      verysmall: {
        label: msg('Very small harbor'),
        color: '#5b8fa3',
        size: 5,
        priority: 1,
      },
      other: {
        label: msg('Unclassified port'),
        color: GREY,
        size: 5,
        priority: 0,
      },
    },
    fields: [
      COUNTRY,
      field('locode', msg('UN/LOCODE'), 'id'),
      field('waterBody', msg('Water body')),
      field('harborType', msg('Harbor type')),
      field('shelter', msg('Shelter')),
      field('channelDepth', msg('Channel depth'), 'm'),
      field('anchorageDepth', msg('Anchorage depth'), 'm'),
      field('cargoPierDepth', msg('Cargo pier depth'), 'm'),
      field('maxVesselLength', msg('Max vessel length'), 'm'),
      field('maxVesselDraft', msg('Max vessel draft'), 'm'),
      field('tidalRange', msg('Tidal range'), 'm'),
      field('facilities', msg('Facilities')),
      field('pilotage', msg('Pilotage compulsory'), 'yesno'),
    ],
    maxCardLines: 9,
  },
  {
    id: 'sea-port-traffic',
    group: 'ports',
    name: msg('Port traffic'),
    icon: '◍',
    source: 'IMF PortWatch',
    datasets: ['portwatch-ports'],
    updateInterval: 6 * 60 * 60_000,
    labelLimit: 40,
    priorityOf: priorityByProp('vessels'),
    blurb: msg(
      'Commercial ports ranked by the ships that called there in a year, from AIS.',
    ),
    kinds: {
      major: { label: msg('10,000+ calls a year'), color: '#ff5d8f', size: 12 },
      busy: { label: msg('2,500+ calls a year'), color: '#ffb347', size: 9 },
      regular: { label: msg('500+ calls a year'), color: '#7fd1e8', size: 7 },
      minor: {
        label: msg('Under 500 calls a year'),
        color: '#5b8fa3',
        size: 5,
      },
      other: { label: msg('No count'), color: GREY, size: 5 },
    },
    fields: [
      COUNTRY,
      field('vessels', msg('Vessel calls a year')),
      field('container', msg('Container ships')),
      field('tanker', msg('Tankers')),
      field('dryBulk', msg('Dry bulk carriers')),
      field('generalCargo', msg('General cargo ships')),
      field('roro', msg('Ro-ro ships')),
      field('topIndustry', msg('Top industry')),
      field('importShare', msg('Share of national sea imports'), 'pct'),
      field('exportShare', msg('Share of national sea exports'), 'pct'),
    ],
    maxCardLines: 9,
  },
  {
    id: 'sea-chokepoints',
    group: 'ports',
    name: msg('Chokepoints & disruptions'),
    icon: '⧖',
    source: 'IMF PortWatch',
    datasets: ['portwatch-chokepoints', 'portwatch-disruptions'],
    // One publisher, several datasets: each by its own name in the source list.
    datasetNames: {
      'portwatch-chokepoints': msg('Chokepoints'),
      'portwatch-disruptions': msg('Port disruptions'),
    },
    updateInterval: 60 * 60_000,
    labelLimit: 40,
    labelMaxAltitudeM: 40_000_000,
    blurb: msg(
      'The straits and canals world trade squeezes through, with daily ship transits, and events that have disrupted ports.',
    ),
    kinds: {
      chokepoint: {
        label: msg('Chokepoint'),
        color: '#ff4fd8',
        size: 12,
        priority: 9,
      },
      red: {
        label: msg('Red alert event'),
        color: '#ef4444',
        size: 8,
        priority: 5,
        width: 2,
      },
      orange: {
        label: msg('Orange alert event'),
        color: '#fb923c',
        size: 7,
        priority: 4,
        width: 2,
      },
      green: {
        label: msg('Green alert event'),
        color: '#4ade80',
        size: 6,
        priority: 3,
        width: 1.5,
      },
      other: {
        label: msg('Other event'),
        color: GREY,
        size: 6,
        priority: 1,
        width: 1.5,
      },
    },
    labelOf: (feature) =>
      feature.kind === 'chokepoint' && Number.isFinite(feature.props?.transits)
        ? `${feature.name} · ${feature.props.transits}`
        : feature.name,
    fields: [
      field('transits', msg('Ships through (latest day)')),
      field('weekAverage', msg('Average of the week before')),
      field('change', msg('Change from that average'), 'pct'),
      field('tanker', msg('Tankers')),
      field('container', msg('Container ships')),
      field('dryBulk', msg('Dry bulk carriers')),
      field('day', msg('Day counted')),
      field('type', msg('Event')),
      field('severity', msg('Severity')),
      COUNTRY,
      field('portsAffected', msg('Ports affected')),
      field('from', msg('From'), 'date'),
      field('to', msg('To'), 'date'),
    ],
    maxCardLines: 9,
  },
  {
    id: 'sea-shipping-lanes',
    group: 'vessels',
    name: msg('Shipping lanes'),
    icon: '≋',
    source: 'Global Shipping Lanes (Benden)',
    datasets: ['shipping-lanes'],
    updateInterval: 24 * 60 * 60_000,
    labelLimit: 0,
    blurb: msg(
      'The main routes merchant ships follow between the oceans, drawn in three ranks.',
    ),
    kinds: {
      major: {
        label: msg('Major lane'),
        color: '#f472b6',
        size: 4,
        width: 2.4,
        alpha: 0.9,
        anchor: false,
      },
      middle: {
        label: msg('Secondary lane'),
        color: '#c084fc',
        size: 4,
        width: 1.5,
        alpha: 0.8,
        anchor: false,
      },
      minor: {
        label: msg('Minor lane'),
        color: '#818cf8',
        size: 4,
        width: 1,
        alpha: 0.7,
        anchor: false,
      },
    },
    fields: [field('rank', msg('Rank'))],
  },
  {
    id: 'sea-marinas',
    group: 'ports',
    name: msg('Marinas'),
    icon: '⛵',
    source: 'EMODnet',
    datasets: ['emodnet-marinas'],
    updateInterval: 12 * 60 * 60_000,
    labelLimit: 40,
    labelMaxAltitudeM: 1_500_000,
    priorityOf: priorityByProp('berths'),
    blurb: msg('Recreational harbors and their berths (Europe).'),
    kinds: {
      marina: { label: msg('Marina'), color: '#c59bff', size: 7 },
    },
    fields: [COUNTRY, field('berths', msg('Berths')), SOURCE],
  },

  {
    id: 'sea-lighthouses',
    group: 'ports',
    name: msg('Lighthouses'),
    icon: '♜',
    source: 'Wikidata',
    datasets: ['wikidata-lighthouses'],
    updateInterval: 24 * 60 * 60_000,
    labelLimit: 30,
    labelMaxAltitudeM: 700_000,
    priorityOf: priorityByProp('rangeNm'),
    blurb: msg(
      'Lighthouses of the world with the reach and height of their lights, from Wikidata.',
    ),
    kinds: {
      major: {
        label: msg('Major light (15+ nm)'),
        color: '#fde047',
        size: 6,
      },
      lighthouse: { label: msg('Lighthouse'), color: '#fef3c7', size: 4 },
    },
    fields: [
      field('rangeNm', msg('Light range'), 'nm'),
      field('focalHeightM', msg('Light above the sea'), 'm'),
      field('towerHeightM', msg('Tower height'), 'm'),
      field('built', msg('Built'), 'year'),
      field('arlhs', msg('ARLHS number'), 'id'),
      field('ngaNumber', msg('NGA light list number'), 'id'),
    ],
  },
  {
    id: 'sea-navaids',
    group: 'ports',
    name: msg('Aids to navigation'),
    icon: '◈',
    source: 'US Coast Guard · NOAA',
    datasets: ['us-aids-to-navigation'],
    view: { maxAltitudeM: 450_000, cellDeg: 0.5, maxSpanDeg: 4 },
    updateInterval: 24 * 60 * 60_000,
    labelLimit: 30,
    labelMaxAltitudeM: 60_000,
    blurb: msg(
      'Every light, buoy, daybeacon and range in the US Coast Guard light list. Zoom in to a harbor or coast to load them.',
    ),
    kinds: {
      light: { label: msg('Light'), color: '#fde047', size: 6, priority: 5 },
      range: {
        label: msg('Range light'),
        color: '#fb923c',
        size: 5,
        priority: 4,
      },
      'lighted-buoy': {
        label: msg('Lighted buoy'),
        color: '#4ade80',
        size: 5,
        priority: 3,
      },
      buoy: { label: msg('Buoy'), color: '#f87171', size: 4, priority: 2 },
      daybeacon: {
        label: msg('Daybeacon'),
        color: '#93c5fd',
        size: 4,
        priority: 1,
      },
      other: { label: msg('Other aid'), color: GREY, size: 4, priority: 0 },
    },
    fields: [
      field('characteristic', msg('Light')),
      field('rangeNm', msg('Light range'), 'nm'),
      field('heightFt', msg('Height'), 'ft'),
      field('structure', msg('Structure')),
      field('remark', msg('Note')),
      field('lightList', msg('Light list number'), 'id'),
    ],
  },
  {
    id: 'sea-routing',
    group: 'ports',
    name: msg('Traffic lanes & anchorages'),
    icon: '⇅',
    source: 'NOAA Marine Cadastre',
    datasets: ['us-routing-measures', 'us-anchorages', 'us-pilot-boarding'],
    datasetNames: {
      'us-routing-measures': msg('Traffic lanes'),
      'us-anchorages': msg('Anchorages'),
      'us-pilot-boarding': msg('Pilot boarding areas'),
    },
    view: { maxAltitudeM: 2_500_000, cellDeg: 2, maxSpanDeg: 24 },
    updateInterval: 24 * 60 * 60_000,
    labelLimit: 18,
    labelMaxAltitudeM: 250_000,
    blurb: msg(
      'Traffic separation schemes, fairways, areas to be avoided, anchorages and pilot boarding areas in US waters.',
    ),
    kinds: {
      lane: {
        label: msg('Traffic lane'),
        color: '#c084fc',
        size: 4,
        width: 1.6,
        anchor: false,
        priority: 5,
      },
      separation: {
        label: msg('Separation zone'),
        color: '#f472b6',
        size: 4,
        width: 1.4,
        anchor: false,
        priority: 4,
      },
      fairway: {
        label: msg('Fairway or route'),
        color: '#60a5fa',
        size: 4,
        width: 1.4,
        anchor: false,
        priority: 3,
      },
      precautionary: {
        label: msg('Precautionary area'),
        color: '#facc15',
        size: 4,
        width: 1.4,
        anchor: false,
        priority: 3,
      },
      avoid: {
        label: msg('Area to be avoided'),
        color: '#f87171',
        size: 4,
        width: 1.6,
        anchor: false,
        priority: 6,
      },
      anchorage: {
        label: msg('Anchorage'),
        color: '#2dd4bf',
        size: 4,
        width: 1.2,
        anchor: false,
        priority: 2,
      },
      pilot: {
        label: msg('Pilot boarding area'),
        color: '#fb923c',
        size: 5,
        width: 1.4,
        priority: 2,
      },
      other: {
        label: msg('Other routing measure'),
        color: GREY,
        size: 4,
        width: 1,
        anchor: false,
        priority: 0,
      },
    },
    fields: [
      field('type', msg('Type')),
      field('location', msg('Location')),
      field('rule', msg('Regulation')),
      field('citation', msg('Citation')),
      field('note', msg('Note')),
    ],
  },

  // ── Undersea and offshore ───────────────────────────────────────────────
  {
    id: 'sea-platforms',
    group: 'offshore',
    name: msg('Offshore platforms'),
    icon: '▣',
    source: 'EMODnet · BOEM · NSTA · Sodir · NGA',
    // National registers first: EMODnet repeats their platforms, and its copy
    // is left out where one of them already has the structure.
    datasets: [
      'boem-platforms',
      'nsta-surface',
      'sodir-facilities',
      'emodnet-platforms',
      'nga-modu',
    ],
    merge: { radiusKm: 0.2, drop: ['emodnet-platforms'] },
    sourceNames: {
      'boem-platforms': 'US BOEM',
      'nsta-surface': 'UK NSTA',
      'sodir-facilities': 'Sodir (Norway)',
      'emodnet-platforms': 'EMODnet',
      'nga-modu': 'NGA',
    },
    updateInterval: 12 * 60 * 60_000,
    labelLimit: 35,
    labelMaxAltitudeM: 2_500_000,
    blurb: msg(
      'Oil and gas platforms, floating production units, subsea installations and mobile drilling rigs.',
    ),
    kinds: {
      platform: {
        label: msg('Fixed platform'),
        color: '#ffb347',
        size: 7,
        priority: 4,
      },
      floating: {
        label: msg('Floating production'),
        color: '#ffd166',
        size: 8,
        priority: 5,
      },
      mobile: {
        label: msg('Mobile drilling unit'),
        color: '#ff6b6b',
        size: 8,
        priority: 6,
      },
      subsea: {
        label: msg('Subsea installation'),
        color: '#c084fc',
        size: 5,
        priority: 2,
      },
      planned: {
        label: msg('Planned'),
        color: '#7fd1e8',
        size: 6,
        priority: 1,
      },
      decommissioned: {
        label: msg('Removed or decommissioned'),
        color: GREY,
        size: 5,
        priority: 0,
      },
    },
    fields: [
      COUNTRY,
      STATUS,
      field('structure', msg('Structure')),
      field('function', msg('Function')),
      OPERATOR,
      field('product', msg('Product')),
      field('field', msg('Field')),
      field('system', msg('Pipeline system')),
      WATER_DEPTH,
      SINCE,
      field('removed', msg('Removed'), 'year'),
      field('mmsi', msg('MMSI'), 'id'),
      field('reported', msg('Position reported'), 'date'),
      SOURCE,
    ],
    maxCardLines: 9,
  },
  {
    id: 'sea-wind-farms',
    group: 'offshore',
    name: msg('Offshore wind'),
    icon: '✣',
    source: 'EMODnet · BOEM · Marine Cadastre',
    datasets: ['emodnet-wind-farms', 'us-wind-turbines', 'us-wind-leases'],
    sourceNames: {
      'emodnet-wind-farms': 'EMODnet',
      'us-wind-turbines': 'NOAA / BOEM Marine Cadastre',
      'us-wind-leases': 'US BOEM',
    },
    updateInterval: 12 * 60 * 60_000,
    labelLimit: 35,
    labelMaxAltitudeM: 2_500_000,
    priorityOf: priorityByProp('capacityMw'),
    blurb: msg('Offshore wind farms, lease areas and individual turbines.'),
    kinds: {
      operational: {
        label: msg('Operating'),
        color: '#5eead4',
        size: 7,
        width: 2,
      },
      construction: {
        label: msg('Under construction'),
        color: '#fde047',
        size: 6,
        width: 2,
      },
      planned: {
        label: msg('Planned or leased'),
        color: '#93c5fd',
        size: 5,
        width: 1.5,
        alpha: 0.75,
      },
      decommissioned: {
        label: msg('Decommissioned'),
        color: GREY,
        size: 5,
        width: 1.5,
      },
    },
    fields: [
      COUNTRY,
      STATUS,
      field('capacityMw', msg('Capacity'), 'mw'),
      field('turbines', msg('Turbines')),
      field('foundation', msg('Type')),
      OPERATOR,
      field('lease', msg('Lease')),
      field('state', msg('State')),
      SINCE,
      field('coastKm', msg('Distance to coast'), 'km'),
      SOURCE,
    ],
  },
  {
    id: 'sea-pipelines',
    group: 'offshore',
    name: msg('Seabed pipelines'),
    icon: '≋',
    source: 'EMODnet · BOEM · NSTA · Sodir',
    datasets: [
      'emodnet-pipelines',
      'sodir-pipelines',
      'boem-pipelines',
      'nsta-pipelines',
    ],
    sourceNames: {
      'emodnet-pipelines': 'EMODnet',
      'sodir-pipelines': 'Sodir (Norway)',
      'boem-pipelines': 'US BOEM',
      'nsta-pipelines': 'UK NSTA',
    },
    view: REGIONAL_VIEW,
    updateInterval: 12 * 60 * 60_000,
    labelLimit: 18,
    labelMaxAltitudeM: 900_000,
    priorityOf: priorityByProp('lengthKm'),
    blurb: msg(
      'Oil, gas and service pipelines on the seabed: Europe, the UK and Norwegian shelves and the US Gulf and Pacific.',
    ),
    kinds: {
      oil: {
        label: msg('Oil'),
        color: '#ff8c42',
        size: 5,
        width: 2,
        anchor: false,
      },
      gas: {
        label: msg('Gas'),
        color: '#ffe066',
        size: 5,
        width: 2,
        anchor: false,
      },
      service: {
        label: msg('Water, chemicals, control'),
        color: '#7fd1e8',
        size: 4,
        width: 1.5,
        anchor: false,
      },
      pipeline: {
        label: msg('Unspecified'),
        color: '#c9a26b',
        size: 4,
        width: 1.5,
        anchor: false,
      },
    },
    fields: [
      COUNTRY,
      STATUS,
      field('medium', msg('Carries')),
      OPERATOR,
      field('diameterIn', msg('Diameter'), 'in'),
      field('lengthKm', msg('Length'), 'km'),
      WATER_DEPTH,
      field('from', msg('Starts at')),
      field('to', msg('Ends at')),
      field('system', msg('System')),
      SINCE,
      field('note', msg('Note')),
      SOURCE,
    ],
    maxCardLines: 9,
  },
  {
    id: 'sea-seabed-cables',
    group: 'offshore',
    name: msg('Power & telecom cables'),
    icon: '⌁',
    source: 'EMODnet',
    datasets: ['emodnet-telecom-cables', 'emodnet-power-cables'],
    datasetNames: {
      'emodnet-telecom-cables': msg('Telecom cables'),
      'emodnet-power-cables': msg('Power cables'),
    },
    view: { maxAltitudeM: 5_000_000, cellDeg: 4, maxSpanDeg: 60 },
    updateInterval: 12 * 60 * 60_000,
    labelLimit: 16,
    labelMaxAltitudeM: 900_000,
    blurb: msg(
      'Charted routes of seabed power interconnectors and telecom cables from national hydrographic offices (Europe). The Submarine Cables layer shows the world’s telecom systems.',
    ),
    kinds: {
      power: {
        label: msg('Power cable'),
        color: '#facc15',
        size: 4,
        width: 2,
        anchor: false,
      },
      telecom: {
        label: msg('Telecom cable'),
        color: '#38bdf8',
        size: 4,
        width: 1.5,
        anchor: false,
      },
    },
    fields: [
      STATUS,
      OPERATOR,
      field('voltageKv', msg('Voltage'), 'kv'),
      SINCE,
      SOURCE,
    ],
  },
  {
    id: 'sea-wrecks',
    group: 'offshore',
    name: msg('Wrecks & seabed hazards'),
    icon: '✖',
    source: 'UKHO · EMODnet · OSPAR',
    datasets: ['ukho-wrecks', 'emodnet-heritage-wrecks', 'emodnet-munitions'],
    sourceNames: {
      'ukho-wrecks': 'UKHO via EMODnet',
      'emodnet-heritage-wrecks': 'EMODnet',
      'emodnet-munitions': 'OSPAR via EMODnet',
    },
    view: LOCAL_VIEW,
    updateInterval: 12 * 60 * 60_000,
    labelLimit: 30,
    labelMaxAltitudeM: 400_000,
    blurb: msg(
      'Charted shipwrecks worldwide, protected heritage wrecks and dumped munitions.',
    ),
    kinds: {
      dangerous: {
        label: msg('Dangerous wreck'),
        color: '#ff5d5d',
        size: 6,
        priority: 3,
      },
      wreck: { label: msg('Wreck'), color: '#c9d1d9', size: 5, priority: 2 },
      heritage: {
        label: msg('Heritage wreck'),
        color: '#d4a373',
        size: 6,
        priority: 4,
      },
      munitions: {
        label: msg('Dumped munitions'),
        color: '#f97316',
        size: 5,
        priority: 1,
      },
    },
    fields: [
      field('category', msg('Category')),
      field('what', msg('What')),
      field('vessel', msg('Vessel')),
      field('flag', msg('Flag')),
      field('sunk', msg('Sunk'), 'year'),
      field('depth', msg('Depth over wreck'), 'm'),
      field('waterDepth', msg('Water depth'), 'm'),
      field('lengthM', msg('Length'), 'm'),
      field('tonnage', msg('Tonnage')),
      field('cargo', msg('Cargo carried')),
      field('state', msg('Water cover')),
      field('protection', msg('Protection')),
      field('story', msg('Story')),
      field('note', msg('Note')),
      field('reported', msg('Reported')),
      SOURCE,
    ],
    maxCardLines: 9,
  },
  {
    id: 'sea-famous-wrecks',
    group: 'offshore',
    name: msg('Famous shipwrecks'),
    icon: '☠',
    source: 'Wikidata',
    datasets: ['wikidata-wrecks'],
    updateInterval: 24 * 60 * 60_000,
    labelLimit: 28,
    labelMaxAltitudeM: 12_000_000,
    priorityOf: priorityByProp('wikis'),
    blurb: msg(
      'Shipwrecks with a Wikipedia article, coloured by the age they were lost in. The best known are labelled first.',
    ),
    kinds: {
      ancient: { label: msg('Before 1500'), color: '#d4a373', size: 6 },
      sail: { label: msg('Age of sail'), color: '#fde68a', size: 6 },
      steam: { label: msg('1850 to 1913'), color: '#7dd3fc', size: 6 },
      ww1: { label: msg('First World War'), color: '#fb923c', size: 6 },
      interwar: { label: msg('1919 to 1938'), color: '#a3e635', size: 6 },
      ww2: { label: msg('Second World War'), color: '#f87171', size: 6 },
      modern: { label: msg('Since 1946'), color: '#e879f9', size: 6 },
      undated: { label: msg('Undated'), color: '#94a3b8', size: 4 },
    },
    fields: [
      field('lost', msg('Lost'), 'year'),
      field('wikis', msg('Wikipedia editions')),
      SOURCE,
    ],
  },
  {
    id: 'sea-restricted-areas',
    group: 'hazards',
    name: msg('Military & danger areas'),
    icon: '◭',
    source: 'EMODnet · NOAA',
    datasets: ['emodnet-military-areas', 'us-danger-zones'],
    sourceNames: {
      'emodnet-military-areas': 'EMODnet',
      'us-danger-zones': 'NOAA Marine Cadastre',
    },
    view: { maxAltitudeM: 6_000_000, cellDeg: 4, maxSpanDeg: 60 },
    updateInterval: 12 * 60 * 60_000,
    labelLimit: 16,
    labelMaxAltitudeM: 1_200_000,
    blurb: msg(
      'Charted military exercise, firing and submarine practice areas in European seas, and danger zones and restricted areas in US waters.',
    ),
    kinds: {
      military: {
        label: msg('Military area'),
        color: '#f87171',
        size: 4,
        width: 1.5,
        alpha: 0.8,
        anchor: false,
      },
      danger: {
        label: msg('Danger zone'),
        color: '#fb923c',
        size: 4,
        width: 1.5,
        alpha: 0.8,
        anchor: false,
      },
      restricted: {
        label: msg('Restricted area'),
        color: '#facc15',
        size: 4,
        width: 1.3,
        alpha: 0.8,
        anchor: false,
      },
    },
    fields: [
      COUNTRY,
      field('state', msg('State')),
      field('use', msg('Use')),
      field('agency', msg('Used by')),
      STATUS,
      SOURCE,
    ],
  },
  {
    id: 'sea-seafloor',
    group: 'ocean',
    name: msg('Seafloor features'),
    icon: '▲',
    source: 'GEBCO Gazetteer',
    datasets: ['gebco-undersea-features'],
    updateInterval: 24 * 60 * 60_000,
    labelLimit: 45,
    labelMaxAltitudeM: 12_000_000,
    priorityOf: priorityByProp('relief'),
    blurb: msg(
      'Named seamounts, ridges, trenches, canyons and basins of the deep ocean.',
    ),
    kinds: {
      seamount: {
        label: msg('Seamount, guyot, knoll'),
        color: '#a78bfa',
        size: 6,
      },
      ridge: {
        label: msg('Ridge, rise, fracture zone'),
        color: '#f59e0b',
        size: 6,
      },
      trench: { label: msg('Trench, trough, deep'), color: '#3b82f6', size: 7 },
      canyon: {
        label: msg('Canyon, channel, valley'),
        color: '#22d3ee',
        size: 6,
      },
      basin: { label: msg('Basin, plain, fan'), color: '#64748b', size: 6 },
      plateau: {
        label: msg('Plateau, bank, shoal'),
        color: '#34d399',
        size: 6,
      },
      other: { label: msg('Other feature'), color: GREY, size: 5 },
    },
    fields: [
      field('feature', msg('Feature')),
      field('minDepth', msg('Shallowest'), 'm'),
      field('maxDepth', msg('Deepest'), 'm'),
      field('relief', msg('Relief'), 'm'),
      field('size', msg('Size')),
      field('discovered', msg('Discovered'), 'year'),
      field('history', msg('Name')),
    ],
  },

  // ── Ocean observations ──────────────────────────────────────────────────
  {
    id: 'sea-buoys',
    group: 'ocean',
    name: msg('Buoys & coastal stations'),
    icon: '◉',
    source: 'NOAA NDBC',
    datasets: ['ndbc-buoys'],
    updateInterval: 10 * 60_000,
    labelLimit: 45,
    labelMaxAltitudeM: 9_000_000,
    blurb: msg(
      'Live wind, waves, pressure and water temperature from moored buoys, coastal stations and tsunami buoys.',
    ),
    labelOf: (feature) => {
      const parts = [];
      const wave = feature.props?.waveHeight;
      const water = feature.props?.waterTemp;
      const wind = feature.props?.windSpeed;
      if (Number.isFinite(wave)) parts.push(`${wave.toFixed(1)} m`);
      if (Number.isFinite(water)) parts.push(`${water.toFixed(1)}°C`);
      if (!parts.length && Number.isFinite(wind))
        parts.push(`${(wind * KNOTS_PER_MPS).toFixed(0)} kn`);
      return parts.length ? parts.join(' · ') : null;
    },
    priorityOf: (feature) =>
      (Number.isFinite(feature.props?.waveHeight)
        ? 10 + feature.props.waveHeight
        : 0) + (Number.isFinite(feature.props?.waterTemp) ? 1 : 0),
    kinds: {
      buoy: { label: msg('Moored buoy'), color: '#facc15', size: 7 },
      fixed: { label: msg('Coastal station'), color: '#38bdf8', size: 6 },
      dart: { label: msg('Tsunami buoy (DART)'), color: '#f43f5e', size: 7 },
      oilrig: { label: msg('Platform station'), color: '#ffb347', size: 6 },
      usv: { label: msg('Uncrewed vessel'), color: '#a3e635', size: 6 },
      other: { label: msg('Other station'), color: GREY, size: 5 },
    },
    fields: [
      field('@time', msg('Observed'), 'ago'),
      field('waveHeight', msg('Waves'), 'm', [
        also('wavePeriod', 's'),
        also('waveDir', 'bearing', FROM),
      ]),
      field('windSpeed', msg('Wind'), 'knFromMps', [
        also('windDir', 'bearing', FROM),
        also('windGust', 'knFromMps', GUSTS),
      ]),
      field('pressure', msg('Pressure'), 'hPa'),
      field('airTemp', msg('Air'), 'degC'),
      field('waterTemp', msg('Water'), 'degC'),
      field('visibility', msg('Visibility'), 'nm'),
      field('owner', msg('Operated by')),
    ],
    maxCardLines: 9,
  },
  {
    id: 'sea-tides',
    group: 'ocean',
    name: msg('Tide stations'),
    icon: '∿',
    source: 'NOAA CO-OPS · IOC',
    datasets: ['coops-stations', 'ioc-sea-level'],
    // The IOC network relays NOAA's own gauges; the NOAA record has the tides.
    merge: { radiusKm: 1.5, drop: ['ioc-sea-level'] },
    sourceNames: {
      'coops-stations': 'NOAA CO-OPS',
      'ioc-sea-level': 'IOC Sea Level Monitoring',
    },
    updateInterval: 12 * 60 * 60_000,
    labelLimit: 30,
    labelMaxAltitudeM: 1_500_000,
    blurb: msg(
      'Tide gauges around the world. Select a US station for its live level and the next high and low waters.',
    ),
    // Only the US stations have a live reading and predictions to fetch.
    detail: {
      dataset: 'coops-station',
      params: (feature) => ({
        id: feature.props?.source === 'IOC' ? null : feature.props?.station,
      }),
    },
    kinds: {
      waterlevel: {
        label: msg('Live water level'),
        color: '#22d3ee',
        size: 7,
        priority: 3,
      },
      lake: {
        label: msg('Great Lakes level'),
        color: '#93c5fd',
        size: 6,
        priority: 2,
      },
      prediction: {
        label: msg('Tide predictions'),
        color: '#5b8fa3',
        size: 4,
        priority: 1,
      },
      gauge: {
        label: msg('Tide gauge, reporting'),
        color: '#34d399',
        size: 6,
        priority: 2,
      },
      'gauge-quiet': {
        label: msg('Tide gauge, silent'),
        color: GREY,
        size: 4,
        priority: 0,
      },
    },
    fields: [
      field('@time', msg('Observed'), 'ago'),
      field('waterLevel', msg('Water level above MLLW'), 'm'),
      field('gaugeLevel', msg('Level on the gauge'), 'm'),
      field('sensor', msg('Sensor')),
      COUNTRY,
      field('tide1', msg('Next')),
      field('tide2', msg('Then')),
      field('tide3', msg('Then')),
      field('waterTemp', msg('Water'), 'degC'),
      field('airTemp', msg('Air'), 'degC'),
      field('pressure', msg('Pressure'), 'hPa'),
      field('windSpeed', msg('Wind'), 'knFromMps', [
        also('windDir', 'bearing', FROM),
      ]),
      field('tideType', msg('Station type')),
    ],
    maxCardLines: 9,
  },
  {
    id: 'sea-probe',
    group: 'ocean',
    name: msg('Sea probe'),
    icon: '⌖',
    source: 'Open-Meteo · NOAA NCEI',
    datasets: [],
    updateInterval: 0,
    labelLimit: 12,
    labelMaxAltitudeM: 40_000_000,
    blurb: msg(
      'Click anywhere on the water for the depth below and the waves, swell, current, sea temperature and wind at that point.',
    ),
    probe: {
      max: 8,
      pendingKind: 'pending',
      emptyKind: 'unknown',
      failedKind: 'failed',
      hint: msg('Click the sea to read conditions at that point.'),
    },
    detail: {
      dataset: 'sea-point',
      params: (feature) => ({ lat: feature.lat, lon: feature.lon }),
    },
    labelOf: (feature) => {
      const parts = [];
      const wave = feature.props?.waveHeight;
      const depth = feature.props?.depth;
      if (Number.isFinite(wave)) parts.push(`${wave.toFixed(1)} m`);
      if (Number.isFinite(depth)) parts.push(`▾ ${Math.round(depth)} m`);
      return parts.length ? parts.join(' · ') : feature.name;
    },
    kinds: {
      pending: { label: msg('Reading the sea…'), color: '#e2e8f0', size: 8 },
      calm: { label: msg('Calm: under 0.5 m'), color: '#7dd3fc', size: 9 },
      slight: { label: msg('Slight: 0.5–1.25 m'), color: '#38bdf8', size: 9 },
      moderate: {
        label: msg('Moderate: 1.25–2.5 m'),
        color: '#a3e635',
        size: 10,
      },
      rough: { label: msg('Rough: 2.5–4 m'), color: '#facc15', size: 11 },
      veryrough: {
        label: msg('Very rough: 4–6 m'),
        color: '#fb923c',
        size: 12,
      },
      high: { label: msg('High: over 6 m'), color: '#ef4444', size: 13 },
      unknown: { label: msg('No sea data here'), color: GREY, size: 7 },
      failed: {
        label: msg('No answer: click to try again'),
        color: GREY,
        size: 7,
      },
    },
    kindChips: false,
    fields: [
      WATER_DEPTH_AT_POINT,
      field('elevation', msg('Land elevation'), 'm'),
      field('waveHeight', msg('Waves'), 'm', [
        also('wavePeriod', 's'),
        also('waveDir', 'bearing', FROM),
      ]),
      field('swellHeight', msg('Swell'), 'm', [
        also('swellDir', 'bearing', FROM),
      ]),
      field('currentKn', msg('Current'), 'kn', [
        also('currentDir', 'bearing', TOWARD),
      ]),
      field('seaTemp', msg('Sea surface'), 'degC'),
      field('windKn', msg('Wind'), 'kn', [
        also('windDir', 'bearing', FROM),
        also('gustKn', 'kn', GUSTS),
      ]),
      field('airTemp', msg('Air'), 'degC'),
      field('pressure', msg('Pressure'), 'hPa'),
      field('waveHeightMax24h', msg('Highest waves, next 24 h'), 'm'),
    ],
    maxCardLines: 9,
  },
  {
    id: 'sea-observing',
    group: 'ocean',
    name: msg('Ocean observing network'),
    icon: '◌',
    source: 'NOAA OSMC',
    datasets: ['osmc-platforms'],
    updateInterval: 20 * 60_000,
    labelLimit: 40,
    labelMaxAltitudeM: 6_000_000,
    blurb: msg(
      'Every drifting buoy, mooring, ship, float and ice buoy that reported from the ocean in the last six hours.',
    ),
    labelOf: (feature) => {
      const parts = [];
      const wave = feature.props?.waveHeight;
      const water = feature.props?.seaTemp;
      if (Number.isFinite(wave)) parts.push(`${wave.toFixed(1)} m`);
      if (Number.isFinite(water)) parts.push(`${water.toFixed(1)}°C`);
      return parts.length ? parts.join(' · ') : null;
    },
    priorityOf: (feature) =>
      (Number.isFinite(feature.props?.waveHeight)
        ? 10 + feature.props.waveHeight
        : 0) + (Number.isFinite(feature.props?.seaTemp) ? 1 : 0),
    kinds: {
      drifter: { label: msg('Drifting buoy'), color: '#38bdf8', size: 5 },
      moored: { label: msg('Moored buoy'), color: '#facc15', size: 6 },
      ship: { label: msg('Observing ship'), color: '#f472b6', size: 6 },
      float: {
        label: msg('Profiling float or glider'),
        color: '#a78bfa',
        size: 5,
      },
      ice: { label: msg('Ice buoy'), color: '#e0f2fe', size: 5 },
      shore: { label: msg('Shore station'), color: '#34d399', size: 5 },
      tsunami: { label: msg('Tsunami station'), color: '#f43f5e', size: 6 },
      usv: { label: msg('Uncrewed vessel'), color: '#a3e635', size: 6 },
      other: { label: msg('Other platform'), color: GREY, size: 4 },
    },
    fields: [
      field('@time', msg('Observed'), 'ago'),
      field('type', msg('Platform')),
      COUNTRY,
      field('seaTemp', msg('Sea surface'), 'degC'),
      field('waveHeight', msg('Waves'), 'm'),
      field('windKn', msg('Wind'), 'kn', [also('windDir', 'bearing', FROM)]),
      field('airTemp', msg('Air'), 'degC'),
      field('pressure', msg('Pressure'), 'hPa'),
      field('waterLevel', msg('Water level'), 'm'),
    ],
    maxCardLines: 9,
  },
  {
    id: 'sea-icebergs',
    group: 'ocean',
    name: msg('Giant icebergs'),
    icon: '❄',
    source: 'US National Ice Center',
    datasets: ['usnic-icebergs'],
    updateInterval: 6 * 60 * 60_000,
    labelLimit: 30,
    priorityOf: priorityByProp('areaKm2'),
    blurb: msg(
      'The named Antarctic icebergs the US National Ice Center tracks by satellite, with their size and last fixed position.',
    ),
    kinds: {
      giant: {
        label: msg('Over 1,000 km²'),
        color: '#f0f9ff',
        size: 11,
      },
      iceberg: { label: msg('Tracked iceberg'), color: '#bae6fd', size: 7 },
    },
    fields: [
      field('areaKm2', msg('Surface area'), 'km2'),
      field('lengthNm', msg('Length'), 'nm'),
      field('widthNm', msg('Width'), 'nm'),
      field('@time', msg('Position fixed'), 'date'),
    ],
  },
  {
    id: 'sea-state',
    group: 'ocean',
    name: msg('Sea state'),
    icon: '🌊',
    source: 'Open-Meteo marine',
    datasets: ['sea-state'],
    view: { maxAltitudeM: 30_000_000, adaptive: true },
    updateInterval: 30 * 60_000,
    labelLimit: 48,
    labelMaxAltitudeM: 40_000_000,
    blurb: msg(
      'Wave height, swell, surface current and sea temperature from ocean models, sampled across the view.',
    ),
    priorityOf: priorityByProp('waveHeight'),
    kinds: {
      calm: { label: msg('Calm: under 0.5 m'), color: '#7dd3fc', size: 8 },
      slight: { label: msg('Slight: 0.5–1.25 m'), color: '#38bdf8', size: 8 },
      moderate: {
        label: msg('Moderate: 1.25–2.5 m'),
        color: '#a3e635',
        size: 9,
      },
      rough: { label: msg('Rough: 2.5–4 m'), color: '#facc15', size: 10 },
      veryrough: {
        label: msg('Very rough: 4–6 m'),
        color: '#fb923c',
        size: 11,
      },
      high: { label: msg('High: over 6 m'), color: '#ef4444', size: 12 },
      unknown: { label: msg('No wave data'), color: GREY, size: 6 },
    },
    kindChips: false,
    fields: [
      field('waveHeight', msg('Waves'), 'm', [
        also('wavePeriod', 's'),
        also('waveDir', 'bearing', FROM),
      ]),
      field('swellHeight', msg('Swell'), 'm', [
        also('swellPeriod', 's'),
        also('swellDir', 'bearing', FROM),
      ]),
      field('windWaveHeight', msg('Wind waves'), 'm'),
      field('seaTemp', msg('Sea surface'), 'degC'),
      field('currentKn', msg('Current'), 'kn', [
        also('currentDir', 'bearing', TOWARD),
      ]),
    ],
    maxCardLines: 9,
  },

  // ── Hazards ─────────────────────────────────────────────────────────────
  {
    id: 'sea-marine-warnings',
    group: 'hazards',
    name: msg('Marine weather warnings (US)'),
    icon: '⚑',
    source: 'NOAA National Weather Service',
    datasets: ['nws-marine-hazards'],
    updateInterval: 5 * 60_000,
    labelLimit: 14,
    labelMaxAltitudeM: 5_000_000,
    blurb: msg(
      'Gale, storm and small craft warnings, hazardous seas, high surf and coastal flood alerts in force over US coastal waters. Select one for what the forecasters expect.',
    ),
    // The outline says where; the bulletin's own words are fetched on demand.
    detail: {
      dataset: 'nws-alert',
      params: (feature) => ({
        id: feature.props?.alertId,
        lat: feature.lat,
        lon: feature.lon,
      }),
    },
    kinds: {
      'hurricane-wind': {
        label: msg('Hurricane-force wind'),
        color: '#d946ef',
        size: 6,
        width: 2.5,
        priority: 9,
      },
      tropical: {
        label: msg('Tropical storm or hurricane'),
        color: '#f43f5e',
        size: 6,
        width: 2.5,
        priority: 8,
      },
      tsunami: {
        label: msg('Tsunami'),
        color: '#e11d48',
        size: 6,
        width: 2.5,
        priority: 8,
      },
      special: {
        label: msg('Special marine warning'),
        color: '#f97316',
        size: 6,
        width: 2.5,
        priority: 7,
      },
      storm: {
        label: msg('Storm-force wind'),
        color: '#ef4444',
        size: 5,
        width: 2,
        priority: 6,
      },
      gale: {
        label: msg('Gale'),
        color: '#fb923c',
        size: 5,
        width: 2,
        priority: 5,
      },
      seas: {
        label: msg('Hazardous seas or surf'),
        color: '#22d3ee',
        size: 4,
        width: 1.5,
        priority: 4,
      },
      'small-craft': {
        label: msg('Small craft advisory'),
        color: '#facc15',
        size: 4,
        width: 1.5,
        priority: 3,
      },
      'coastal-flood': {
        label: msg('Coastal flood or low water'),
        color: '#4ade80',
        size: 4,
        width: 1.5,
        priority: 2,
      },
      visibility: {
        label: msg('Fog, smoke or freezing spray'),
        color: '#cbd5e1',
        size: 4,
        width: 1.5,
        priority: 2,
      },
      other: {
        label: msg('Other marine hazard'),
        color: '#9aa4ad',
        size: 4,
        width: 1.5,
        priority: 1,
      },
    },
    fields: [
      field('summary', msg('Expect')),
      field('areas', msg('Waters')),
      field('onset', msg('From'), 'date'),
      field('ends', msg('Until'), 'date'),
      field('@time', msg('Issued'), 'ago'),
      field('sender', msg('Issued by')),
    ],
  },
  {
    id: 'sea-local-notices',
    group: 'hazards',
    name: msg('Local notices to mariners (US)'),
    icon: '✉',
    source: 'US Coast Guard',
    datasets: ['uscg-local-notices'],
    view: REGIONAL_VIEW,
    updateInterval: 30 * 60_000,
    labelLimit: 30,
    labelMaxAltitudeM: 600_000,
    blurb: msg(
      'What the US Coast Guard is telling mariners now: wrecks and shoaling, dredging and construction, safety zones, rocket launch areas, bridge work, and lights and buoys that are missing, damaged or dark. Zoom in to a coast to load them.',
    ),
    kinds: {
      hazard: {
        label: msg('Hazard to navigation'),
        color: '#ef4444',
        size: 8,
        width: 2,
        priority: 8,
      },
      'safety-zone': {
        label: msg('Safety zone'),
        color: '#f97316',
        size: 7,
        width: 2,
        priority: 7,
      },
      space: {
        label: msg('Rocket launch area'),
        color: '#d946ef',
        size: 7,
        width: 2,
        priority: 6,
      },
      naval: {
        label: msg('Naval activity'),
        color: '#f43f5e',
        size: 7,
        width: 2,
        priority: 6,
      },
      construction: {
        label: msg('Dredging or construction'),
        color: '#facc15',
        size: 6,
        width: 1.5,
        priority: 5,
      },
      bridge: {
        label: msg('Bridge notice'),
        color: '#38bdf8',
        size: 6,
        width: 1.5,
        priority: 4,
      },
      event: {
        label: msg('Marine event'),
        color: '#a78bfa',
        size: 6,
        width: 1.5,
        priority: 3,
      },
      aid: {
        label: msg('Light or buoy fault'),
        color: '#a3e635',
        size: 5,
        priority: 2,
      },
      other: {
        label: msg('Other notice'),
        color: '#9aa4ad',
        size: 5,
        width: 1.5,
        priority: 1,
      },
    },
    fields: [
      field('fault', msg('Fault')),
      field('note', msg('Notice')),
      field('waterway', msg('Waterway')),
      field('begins', msg('From'), 'date'),
      field('until', msg('Until'), 'date'),
      field('lightList', msg('Light list number'), 'id'),
      field('@time', msg('Reported'), 'ago'),
    ],
  },
  {
    id: 'sea-whale-zones',
    group: 'hazards',
    name: msg('Whale speed zones (US)'),
    icon: '🐋',
    source: 'NOAA Fisheries',
    datasets: [
      'noaa-whale-slow-zones',
      'noaa-whale-seasonal-areas',
      'noaa-whale-listening',
    ],
    datasetNames: {
      'noaa-whale-slow-zones': msg('Slow zones'),
      'noaa-whale-seasonal-areas': msg('Seasonal areas'),
      'noaa-whale-listening': msg('Listening stations'),
    },
    updateInterval: 15 * 60_000,
    labelLimit: 20,
    labelMaxAltitudeM: 8_000_000,
    blurb: msg(
      'Where vessels are asked or required to slow to 10 knots for North Atlantic right whales, and the buoys listening for their calls.',
    ),
    kinds: {
      'sighting-zone': {
        label: msg('Slow zone: whales seen, 10 kn asked'),
        color: '#fb923c',
        size: 6,
        width: 2,
        priority: 5,
      },
      'slow-zone': {
        label: msg('Slow zone: whales heard, 10 kn asked'),
        color: '#facc15',
        size: 6,
        width: 2,
        priority: 5,
      },
      seasonal: {
        label: msg('Seasonal area: 10 kn required, vessels 65 ft and over'),
        color: '#f87171',
        size: 5,
        width: 1.5,
        alpha: 0.85,
        priority: 3,
      },
      detected: {
        label: msg('Right whales heard here'),
        color: '#22d3ee',
        size: 10,
        priority: 6,
      },
      possible: {
        label: msg('Right whales possibly heard'),
        color: '#93c5fd',
        size: 8,
        priority: 4,
      },
      quiet: {
        label: msg('Listening, none heard'),
        color: '#64748b',
        size: 7,
        priority: 1,
      },
    },
    fields: [
      field('speed', msg('Speed limit'), 'kn'),
      field('expires', msg('In force until'), 'date'),
      field('note', msg('Note')),
      field('@time', msg('Last listened'), 'ago'),
    ],
  },
  {
    id: 'sea-cyclones',
    group: 'hazards',
    name: msg('Cyclones worldwide'),
    icon: '🌀',
    source: 'GDACS',
    datasets: ['gdacs-cyclones'],
    updateInterval: 30 * 60_000,
    labelLimit: 12,
    labelMaxAltitudeM: 40_000_000,
    blurb: msg(
      'Every current tropical cyclone in every ocean basin: its centre, track, forecast cone and the areas inside each wind speed.',
    ),
    priorityOf: priorityByProp('maxWindKmh'),
    // Only a storm's centre carries its name on the globe.
    labelOf: (feature) => (feature.geometry ? null : feature.name),
    kinds: {
      red: { label: msg('Storm on red alert'), color: '#ef4444', size: 14 },
      orange: {
        label: msg('Storm on orange alert'),
        color: '#fb923c',
        size: 13,
      },
      green: { label: msg('Storm on green alert'), color: '#a3e635', size: 12 },
      track: {
        label: msg('Track'),
        color: '#e2e8f0',
        width: 2.5,
        anchor: false,
      },
      cone: {
        label: msg('Forecast cone'),
        color: '#93c5fd',
        width: 1.5,
        alpha: 0.8,
        anchor: false,
      },
      'wind-60': {
        label: msg('Winds over 60 km/h'),
        color: '#facc15',
        width: 1.5,
        anchor: false,
      },
      'wind-90': {
        label: msg('Winds over 90 km/h'),
        color: '#fb923c',
        width: 1.5,
        anchor: false,
      },
      'wind-120': {
        label: msg('Winds over 120 km/h'),
        color: '#ef4444',
        width: 2,
        anchor: false,
      },
    },
    kindChips: false,
    fields: [
      STATUS,
      field('maxWindKn', msg('Strongest wind'), 'kn', [
        also('maxWindKmh', 'kmh'),
      ]),
      field('alert', msg('Alert level')),
      field('area', msg('Affecting')),
      field('since', msg('Tracked since'), 'date'),
      field('@time', msg('Latest advisory'), 'ago'),
      field('agency', msg('Forecast centre')),
    ],
  },
  {
    id: 'sea-security',
    group: 'hazards',
    name: msg('Security incidents'),
    icon: '⚠',
    source: 'UKMTO',
    datasets: ['ukmto-incidents'],
    updateInterval: 15 * 60_000,
    labelLimit: 14,
    labelMaxAltitudeM: 9_000_000,
    blurb: msg(
      'Attacks, hijackings, boardings and suspicious approaches reported by merchant ships to UK Maritime Trade Operations in the last year.',
    ),
    kinds: {
      hijack: {
        label: msg('Hijacking'),
        color: '#e879f9',
        size: 10,
        priority: 6,
      },
      attack: { label: msg('Attack'), color: '#ef4444', size: 9, priority: 5 },
      boarding: {
        label: msg('Illegal boarding'),
        color: '#fb923c',
        size: 8,
        priority: 4,
      },
      suspicious: {
        label: msg('Suspicious approach'),
        color: '#facc15',
        size: 7,
        priority: 3,
      },
      advisory: {
        label: msg('Advisory'),
        color: '#7dd3fc',
        size: 6,
        priority: 2,
      },
      other: { label: msg('Other report'), color: GREY, size: 5, priority: 1 },
    },
    fields: [
      field('@time', msg('Reported'), 'date'),
      field('place', msg('Place')),
      field('vesselType', msg('Vessel type')),
      field('vessel', msg('Vessel')),
      field('crewHeld', msg('Crew held')),
      field('details', msg('Report')),
    ],
    maxCardLines: 9,
  },
  {
    id: 'sea-rescue',
    group: 'hazards',
    name: msg('Lifeboat stations'),
    icon: '✚',
    source: 'RNLI',
    datasets: ['rnli-lifeboat-stations'],
    updateInterval: 24 * 60 * 60_000,
    labelLimit: 24,
    labelMaxAltitudeM: 500_000,
    blurb: msg(
      'The RNLI lifeboat stations around the coasts of the UK and Ireland and the boats they launch.',
    ),
    kinds: {
      'all-weather': {
        label: msg('All-weather lifeboat'),
        color: '#fb923c',
        size: 7,
        priority: 2,
      },
      inshore: {
        label: msg('Inshore lifeboat'),
        color: '#fde047',
        size: 6,
        priority: 1,
      },
      other: { label: msg('Other station'), color: GREY, size: 5, priority: 0 },
    },
    fields: [
      field('allWeatherBoat', msg('All-weather boat')),
      field('inshoreBoat', msg('Inshore boat')),
      field('county', msg('County')),
      field('region', msg('Region')),
      OPERATOR,
    ],
  },
  {
    id: 'sea-nav-warnings',
    group: 'hazards',
    name: msg('Navigational warnings'),
    icon: '⚠',
    source: 'NGA Maritime Safety',
    datasets: ['nga-nav-warnings'],
    updateInterval: 30 * 60_000,
    labelLimit: 35,
    labelMaxAltitudeM: 9_000_000,
    blurb: msg(
      'In-force broadcast warnings to mariners: rocket and gunnery areas, drifting hazards, cable and survey work, failed lights and buoys.',
    ),
    kinds: {
      operations: {
        label: msg('Hazardous operations'),
        color: '#ef4444',
        size: 8,
        priority: 6,
        width: 2,
      },
      security: {
        label: msg('Security incident'),
        color: '#f43f5e',
        size: 8,
        priority: 7,
        width: 2,
      },
      drifting: {
        label: msg('Drifting or sunken hazard'),
        color: '#fb923c',
        size: 7,
        priority: 5,
        width: 2,
      },
      ice: {
        label: msg('Ice'),
        color: '#bae6fd',
        size: 7,
        priority: 4,
        width: 2,
      },
      works: {
        label: msg('Cable, survey or drilling work'),
        color: '#facc15',
        size: 6,
        priority: 3,
        width: 1.5,
      },
      navaid: {
        label: msg('Light or buoy fault'),
        color: '#a3e635',
        size: 6,
        priority: 2,
        width: 1.5,
      },
      other: {
        label: msg('Other warning'),
        color: '#9aa4ad',
        size: 5,
        priority: 1,
        width: 1.5,
      },
    },
    fields: [
      field('series', msg('Series')),
      field('region', msg('Region')),
      field('issued', msg('Issued'), 'date'),
      field('cancels', msg('Cancels'), 'date'),
      field('text', msg('Text')),
    ],
  },
  {
    id: 'sea-tsunami',
    group: 'hazards',
    name: msg('Tsunami bulletins'),
    icon: '◎',
    source: 'NOAA tsunami warning centers',
    datasets: ['tsunami-bulletins'],
    updateInterval: 5 * 60_000,
    labelLimit: 20,
    labelMaxAltitudeM: 40_000_000,
    blurb: msg(
      'The latest messages from the US National and Pacific tsunami warning centers.',
    ),
    kinds: {
      warning: {
        label: msg('Warning'),
        color: '#ef4444',
        size: 14,
        priority: 4,
      },
      advisory: {
        label: msg('Advisory'),
        color: '#fb923c',
        size: 12,
        priority: 3,
      },
      watch: { label: msg('Watch'), color: '#facc15', size: 12, priority: 2 },
      information: {
        label: msg('Information statement'),
        color: '#38bdf8',
        size: 10,
        priority: 1,
      },
    },
    fields: [
      field('@time', msg('Issued'), 'ago'),
      field('category', msg('Category')),
      field('magnitude', msg('Preliminary magnitude')),
      field('region', msg('Region')),
      field('note', msg('Note')),
      field('center', msg('Issued by')),
    ],
  },
  {
    id: 'sea-spills',
    group: 'hazards',
    name: msg('Spill responses'),
    icon: '◈',
    source: 'NOAA IncidentNews',
    datasets: ['noaa-spill-incidents'],
    updateInterval: 3 * 60 * 60_000,
    labelLimit: 25,
    labelMaxAltitudeM: 3_000_000,
    blurb: msg(
      'Oil and chemical spills, sinkings and groundings NOAA responded to in the last three years.',
    ),
    kinds: {
      oil: { label: msg('Oil'), color: '#f59e0b', size: 7 },
      chemical: { label: msg('Chemical'), color: '#a855f7', size: 7 },
      other: { label: msg('Other'), color: '#9aa4ad', size: 6 },
    },
    fields: [
      field('opened', msg('Opened'), 'date'),
      field('threat', msg('Threat')),
      field('commodity', msg('Commodity')),
      field('location', msg('Location')),
      field('maxReleaseGallons', msg('Potential release (gallons)')),
      field('summary', msg('Summary')),
    ],
  },
]);

const GIBS = 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best';
const gibs = (layer, level, extension = 'png') =>
  `${GIBS}/${layer}/default/{sea_time}/GoogleMapsCompatible_Level${level}/{z}/{y}/{x}.${extension}`;
const CMEMS = 'https://wmts.marine.copernicus.eu/teroWmts';
const cmems = (layer, style) =>
  `${CMEMS}?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=${layer}&STYLE=${style}&FORMAT=image/png&TILEMATRIXSET=EPSG:3857&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}`;
const NCEI_TILES =
  'https://tiles.arcgis.com/tiles/C8EMgrsFcRFL6LrL/arcgis/rest/services';
const EMODNET_WMS = 'https://ows.emodnet-humanactivities.eu/wms';
const WDPA_EXPORT =
  'https://data-gis.unep-wcmc.org/server/rest/services/ProtectedSites/The_World_Database_of_Protected_Areas/MapServer/export';
/** GBIF occurrence density as hexagons: `taxa` is one or more `taxonKey=`. */
const gbifDensity = (taxa) =>
  `https://api.gbif.org/v2/map/occurrence/density/{z}/{x}/{y}@1x.png?${taxa}&bin=hex&hexPerTile=30&style=purpleYellow-noborder.poly&srs=EPSG:3857`;

const scale = (entries) =>
  entries.map(([text, color]) => Object.freeze({ text, color }));

const TEMPERATURE_SCALE = scale([
  ['0 °C', '#2b1f7a'],
  ['8 °C', '#2f7fd1'],
  ['16 °C', '#59d6a3'],
  ['24 °C', '#f2d34b'],
  ['32 °C', '#c2261b'],
]);

export const SEA_IMAGERY_LAYERS = Object.freeze([
  {
    id: 'sea-bathymetry',
    group: 'ocean',
    name: msg('Bathymetry'),
    icon: '▰',
    source: 'GEBCO · NOAA NCEI',
    blurb: msg(
      'Shaded relief of the whole ocean floor from the GEBCO grid: trenches, ridges and shelves.',
    ),
    imagery: {
      url: `${NCEI_TILES}/GEBCO_basemap_NCEI/MapServer/tile/{z}/{y}/{x}`,
      maximumLevel: 10,
      alpha: 1,
      opaque: true,
      order: 10,
      credit: 'GEBCO Compilation Group · NOAA NCEI',
      creditText: 'GEBCO · NOAA NCEI',
    },
    legend: scale([
      ['0 m', '#bfe6f5'],
      ['-2,000 m', '#5aa7d6'],
      ['-4,000 m', '#2b6cb0'],
      ['-6,000 m', '#1e3a8a'],
      ['-10,000 m', '#0b1445'],
    ]),
  },
  {
    id: 'sea-depth-contours',
    group: 'ocean',
    name: msg('Depth contours'),
    icon: '≋',
    source: 'GEBCO · NOAA NCEI',
    blurb: msg('Labelled depth contours of the ocean floor.'),
    imagery: {
      url: `${NCEI_TILES}/GEBCO_contours/MapServer/tile/{z}/{y}/{x}`,
      maximumLevel: 10,
      alpha: 0.9,
      order: 30,
      credit: 'GEBCO Compilation Group · NOAA NCEI',
      creditText: 'GEBCO · NOAA NCEI',
    },
  },
  {
    id: 'sea-surface-temperature',
    group: 'ocean',
    name: msg('Sea surface temperature'),
    icon: '◈',
    source: 'NASA GIBS · MUR',
    blurb: msg(
      'Yesterday’s sea surface temperature at 1 km from the multi-sensor MUR analysis.',
    ),
    imagery: {
      url: gibs('GHRSST_L4_MUR_Sea_Surface_Temperature', 7),
      maximumLevel: 7,
      alpha: 0.8,
      order: 40,
      credit: 'NASA GIBS · JPL MUR SST',
      creditText: 'NASA GIBS · JPL MUR',
    },
    legend: TEMPERATURE_SCALE,
  },
  {
    id: 'sea-temperature-anomaly',
    group: 'ocean',
    name: msg('Temperature anomaly'),
    icon: '◈',
    source: 'NASA GIBS · MUR',
    blurb: msg(
      'How far the sea surface is from its normal temperature for the date: marine heatwaves show red.',
    ),
    imagery: {
      url: gibs('GHRSST_L4_MUR_Sea_Surface_Temperature_Anomalies', 7),
      maximumLevel: 7,
      alpha: 0.8,
      order: 41,
      credit: 'NASA GIBS · JPL MUR SST',
      creditText: 'NASA GIBS · JPL MUR',
    },
    legend: scale([
      ['-5 °C', '#2b3fbf'],
      ['-2 °C', '#7fb2e6'],
      ['0 °C', '#f1f1f1'],
      ['+2 °C', '#f0a070'],
      ['+5 °C', '#b5201b'],
    ]),
  },
  {
    id: 'sea-ice',
    group: 'ocean',
    name: msg('Sea ice'),
    icon: '❄',
    source: 'NASA GIBS · MUR',
    blurb: msg('Yesterday’s sea ice concentration around both poles.'),
    imagery: {
      url: gibs('GHRSST_L4_MUR_Sea_Ice_Concentration', 7),
      maximumLevel: 7,
      alpha: 0.85,
      order: 42,
      credit: 'NASA GIBS · JPL MUR',
      creditText: 'NASA GIBS · JPL MUR',
    },
    legend: scale([
      ['15%', '#1d3b6e'],
      ['50%', '#6f9fd0'],
      ['100%', '#ffffff'],
    ]),
  },
  {
    id: 'sea-chlorophyll',
    group: 'ocean',
    name: msg('Chlorophyll'),
    icon: '✿',
    source: 'NASA GIBS · PACE',
    blurb: msg(
      'Phytoplankton at the sea surface from NASA’s PACE satellite: blooms, upwelling and river plumes.',
    ),
    imagery: {
      url: gibs('OCI_PACE_Chlorophyll_a', 7),
      time: 'two-days-ago',
      maximumLevel: 7,
      alpha: 0.85,
      order: 43,
      credit: 'NASA GIBS · PACE OCI',
      creditText: 'NASA GIBS · PACE',
    },
    legend: scale([
      ['0.01 mg/m³', '#3b1f7a'],
      ['0.1', '#2f7fd1'],
      ['1', '#59d66a'],
      ['10', '#f2d34b'],
      ['20+', '#c2261b'],
    ]),
  },
  {
    id: 'sea-currents',
    group: 'ocean',
    name: msg('Ocean currents'),
    icon: '➤',
    source: 'Copernicus Marine',
    blurb: msg(
      'Surface current speed and direction from the Copernicus global ocean forecast.',
    ),
    imagery: {
      url: cmems(
        'GLOBAL_ANALYSISFORECAST_PHY_001_024/cmems_mod_glo_phy_anfc_merged-uv_PT1H-i_202211/sea_water_velocity',
        'cmap:speed,vectorStyle:solidAndVector',
      ),
      maximumLevel: 8,
      alpha: 0.8,
      order: 44,
      credit: 'E.U. Copernicus Marine Service',
      creditText: 'E.U. Copernicus Marine Service',
    },
    legend: scale([
      ['0 m/s', '#fffbd5'],
      ['0.5', '#9fd98a'],
      ['1', '#2b9a8c'],
      ['1.5+', '#1f2f6b'],
    ]),
  },
  {
    id: 'sea-wave-height',
    group: 'ocean',
    name: msg('Wave height'),
    icon: '🌊',
    source: 'Copernicus Marine',
    blurb: msg(
      'Significant wave height across every ocean from the Copernicus global wave forecast.',
    ),
    imagery: {
      url: cmems(
        'GLOBAL_ANALYSISFORECAST_WAV_001_027/cmems_mod_glo_wav_anfc_0.083deg_PT3H-i_202411/VHM0',
        'cmap:amp',
      ),
      maximumLevel: 7,
      alpha: 0.8,
      order: 45,
      credit: 'E.U. Copernicus Marine Service',
      creditText: 'E.U. Copernicus Marine Service',
    },
    legend: scale([
      ['0 m', '#f6ede3'],
      ['3 m', '#e08a5b'],
      ['6 m', '#a82f3f'],
      ['10+ m', '#3c0912'],
    ]),
  },
  {
    id: 'sea-salinity',
    group: 'ocean',
    name: msg('Salinity'),
    icon: '∴',
    source: 'Copernicus Marine',
    blurb: msg(
      'Surface salinity: fresh river plumes and melt water against the salty subtropical gyres.',
    ),
    imagery: {
      url: cmems(
        'GLOBAL_ANALYSISFORECAST_PHY_001_024/cmems_mod_glo_phy_anfc_0.083deg_PT1H-m_202406/so',
        'cmap:haline',
      ),
      maximumLevel: 7,
      alpha: 0.8,
      order: 46,
      credit: 'E.U. Copernicus Marine Service',
      creditText: 'E.U. Copernicus Marine Service',
    },
    legend: scale([
      ['30 PSU', '#2a186c'],
      ['34', '#1f8f8a'],
      ['37', '#b8e06a'],
      ['40', '#fdef9a'],
    ]),
  },
  {
    id: 'sea-level',
    group: 'ocean',
    name: msg('Sea surface height'),
    icon: '∿',
    source: 'Copernicus Marine',
    blurb: msg(
      'The height of the sea surface above the geoid: eddies, gyres and the paths of the great currents.',
    ),
    imagery: {
      url: cmems(
        'GLOBAL_ANALYSISFORECAST_PHY_001_024/cmems_mod_glo_phy_anfc_0.083deg_PT1H-m_202406/zos',
        'cmap:balance',
      ),
      maximumLevel: 7,
      alpha: 0.8,
      order: 47,
      credit: 'E.U. Copernicus Marine Service',
      creditText: 'E.U. Copernicus Marine Service',
    },
    legend: scale([
      ['-1.5 m', '#1b2a7a'],
      ['0 m', '#f1ecec'],
      ['+1.5 m', '#7a1420'],
    ]),
  },
  {
    id: 'sea-seamarks',
    group: 'ports',
    name: msg('Seamarks'),
    icon: '⚑',
    source: 'OpenSeaMap',
    blurb: msg(
      'Buoys, beacons, lights and harbor marks from OpenSeaMap. Zoom in to a coast or harbor to see them.',
    ),
    imagery: {
      url: 'https://tiles.openseamap.org/seamark/{z}/{x}/{y}.png',
      minimumLevel: 9,
      maximumLevel: 18,
      alpha: 1,
      order: 80,
      credit: 'OpenSeaMap contributors (CC BY-SA 2.0)',
      creditText: '© OpenSeaMap contributors',
    },
  },
  {
    id: 'sea-nautical-charts',
    group: 'ports',
    name: msg('Nautical charts (US)'),
    icon: '▦',
    source: 'NOAA ENC',
    blurb: msg(
      'NOAA electronic navigational charts drawn in paper-chart style: soundings, channels, hazards and aids to navigation in US waters.',
    ),
    imagery: {
      kind: 'wms',
      url: 'https://gis.charttools.noaa.gov/arcgis/rest/services/MCS/NOAAChartDisplay/MapServer/exts/MaritimeChartService/WMSServer',
      layers: '0,1,2,3,4,5,6,7',
      bounds: [-180, 0, -60, 75],
      minimumLevel: 4,
      maximumLevel: 18,
      alpha: 0.9,
      order: 60,
      credit: 'NOAA Office of Coast Survey',
      creditText: 'NOAA Office of Coast Survey · not for navigation',
    },
  },
  {
    id: 'sea-ocean-names',
    group: 'bounds',
    name: msg('Ocean place names'),
    icon: 'A',
    source: 'Esri Ocean Reference',
    blurb: msg(
      'Names of seas, straits, basins and coasts, with depth soundings as you zoom in.',
    ),
    imagery: {
      url: 'https://services.arcgisonline.com/arcgis/rest/services/Ocean/World_Ocean_Reference/MapServer/tile/{z}/{y}/{x}',
      maximumLevel: 13,
      alpha: 1,
      order: 90,
      credit:
        'Esri, GEBCO, NOAA, National Geographic, Garmin, HERE, Geonames.org',
      creditText: 'Esri · GEBCO · NOAA',
    },
  },
  {
    id: 'sea-eez',
    group: 'bounds',
    name: msg('Maritime boundaries'),
    icon: '▭',
    source: 'Marine Regions',
    blurb: msg(
      'Exclusive economic zone limits, territorial seas at 12 nautical miles and the high seas.',
    ),
    imagery: {
      kind: 'wms',
      url: 'https://geo.vliz.be/geoserver/MarineRegions/wms',
      layers: 'MarineRegions:eez_boundaries,MarineRegions:eez_12nm',
      maximumLevel: 12,
      alpha: 0.9,
      order: 70,
      credit: 'Flanders Marine Institute (VLIZ), Marine Regions (CC BY 4.0)',
      creditText: 'Marine Regions · VLIZ',
    },
  },
  {
    id: 'sea-traffic-density',
    group: 'vessels',
    name: msg('Shipping density'),
    icon: '▒',
    source: 'EMODnet (EMSA AIS) · NOAA',
    blurb: msg(
      'Where ships spend their time, averaged from a year of AIS: European seas by kind of vessel, and US waters.',
    ),
    imagery: {
      kind: 'wms',
      url: EMODNET_WMS,
      layers: 'emodnet:vesseldensity_allavg',
      bounds: [-45, 20, 70, 85],
      maximumLevel: 11,
      alpha: 0.75,
      order: 50,
      credit: 'EMODnet Human Activities, EMSA (CC BY 4.0)',
      creditText: 'EMODnet · EMSA',
    },
    variants: [
      {
        id: 'all',
        label: msg('All vessels'),
        layers: 'emodnet:vesseldensity_allavg',
        // The two mosaics never overlap: one ends where the other begins.
        also: [
          {
            kind: 'template',
            url: 'https://coast.noaa.gov/arcgis/rest/services/MarineCadastre/AISVesselTransitCounts2025/MapServer/tile/{z}/{y}/{x}',
            bounds: [-180, 5, -60, 72],
            maximumLevel: 13,
            credit: 'NOAA Marine Cadastre, US Coast Guard AIS',
            creditText: 'NOAA Marine Cadastre',
          },
        ],
      },
      {
        id: 'cargo',
        label: msg('Cargo'),
        layers: 'emodnet:vesseldensity_09avg',
      },
      {
        id: 'tanker',
        label: msg('Tanker'),
        layers: 'emodnet:vesseldensity_10avg',
      },
      {
        id: 'passenger',
        label: msg('Passenger'),
        layers: 'emodnet:vesseldensity_08avg',
      },
      {
        id: 'fishing',
        label: msg('Fishing'),
        layers: 'emodnet:vesseldensity_01avg',
      },
      {
        id: 'sailing',
        label: msg('Sailing'),
        layers: 'emodnet:vesseldensity_04avg',
      },
      {
        id: 'pleasure',
        label: msg('Pleasure craft'),
        layers: 'emodnet:vesseldensity_05avg',
      },
    ],
    legend: [
      { label: msg('Few ships'), color: '#1f3b73' },
      { label: msg('Busy'), color: '#f2d34b' },
      { label: msg('Busiest lanes'), color: '#d93a2b' },
    ],
  },
  {
    id: 'sea-protected-areas',
    group: 'bounds',
    name: msg('Marine protected areas'),
    icon: '❖',
    source: 'Protected Planet (UNEP-WCMC, IUCN)',
    blurb: msg(
      'Marine and coastal protected areas from the World Database on Protected Areas. The service draws slowly over crowded coasts.',
    ),
    imagery: {
      url: `${WDPA_EXPORT}?bbox={westProjected},{southProjected},{eastProjected},{northProjected}&bboxSR=3857&imageSR=3857&size=512,512&format=png32&transparent=true&layers=show:1&layerDefs=1:realm IN ('Marine','Coastal')&f=image`,
      tileSize: 512,
      maximumLevel: 12,
      alpha: 0.7,
      order: 58,
      credit:
        'UNEP-WCMC and IUCN, Protected Planet: The World Database on Protected Areas',
      creditText: 'UNEP-WCMC · IUCN',
    },
    legend: [{ label: msg('Protected area'), color: '#1d5fbf' }],
  },
  {
    id: 'sea-marine-life',
    group: 'ocean',
    name: msg('Marine life sightings'),
    icon: '🐋',
    source: 'GBIF',
    blurb: msg(
      'Where whales, sharks, turtles, seals, seabirds and corals have been recorded, from every dataset shared through GBIF.',
    ),
    imagery: {
      url: gbifDensity('taxonKey=733'),
      maximumLevel: 12,
      alpha: 0.85,
      order: 52,
      credit: 'GBIF.org occurrence records',
      creditText: 'GBIF.org',
    },
    variants: [
      {
        id: 'whales',
        label: msg('Whales & dolphins'),
        url: gbifDensity('taxonKey=733'),
      },
      {
        id: 'sharks',
        label: msg('Sharks & rays'),
        url: gbifDensity('taxonKey=121'),
      },
      {
        id: 'turtles',
        label: msg('Sea turtles'),
        url: gbifDensity('taxonKey=9413'),
      },
      {
        id: 'seals',
        label: msg('Seals & sea lions'),
        url: gbifDensity('taxonKey=5310&taxonKey=5309'),
      },
      {
        id: 'seabirds',
        label: msg('Albatrosses & petrels'),
        url: gbifDensity('taxonKey=7192755'),
      },
      {
        id: 'penguins',
        label: msg('Penguins'),
        url: gbifDensity('taxonKey=7190978'),
      },
      {
        id: 'corals',
        label: msg('Stony corals'),
        url: gbifDensity('taxonKey=714'),
      },
    ],
    legend: [
      { label: msg('Few records'), color: '#5e3c99' },
      { label: msg('Many records'), color: '#fdd835' },
    ],
  },
  {
    id: 'sea-storm-surge',
    group: 'hazards',
    name: msg('Storm surge forecast'),
    icon: '⤒',
    source: 'Environment and Climate Change Canada',
    blurb: msg(
      'How far wind and pressure are pushing the sea above or below the tide along every coast, from the Canadian global storm surge forecast.',
    ),
    imagery: {
      kind: 'wms',
      url: 'https://geo.weather.gc.ca/geomet',
      layers: 'GDSPS_15km_StormSurge',
      maximumLevel: 7,
      alpha: 0.75,
      order: 48,
      credit: 'Environment and Climate Change Canada, MSC GeoMet',
      creditText: 'ECCC MSC GeoMet',
    },
    legend: [
      { label: msg('Below the tide'), color: '#2b6fff' },
      { label: msg('Near normal'), color: '#7dffb0' },
      { label: msg('Raised'), color: '#ffd21f' },
      { label: msg('Strongly raised'), color: '#e23b1b' },
    ],
  },
]);

/** Every sea layer, in panel order. */
export const SEA_LAYERS = Object.freeze([
  ...SEA_FEATURE_LAYERS,
  ...SEA_IMAGERY_LAYERS,
]);

export const SEA_LAYER_IDS = Object.freeze(SEA_LAYERS.map((layer) => layer.id));

const BY_ID = new Map(SEA_LAYERS.map((layer) => [layer.id, layer]));

/** One sea layer's descriptor, or null. */
export function seaLayerById(id) {
  return BY_ID.get(id) ?? null;
}
