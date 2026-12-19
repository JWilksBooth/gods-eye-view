/**
 * @module vesselCategories
 * @description What kind of traffic an AIS vessel is: its category (cargo,
 * tanker, recreational and so on) and the broader group each category belongs
 * to, which is what the vessel layer's filter switches. No browser
 * dependencies, so the layer, its cards and the query tools classify alike.
 */

import { msg } from '../i18n/marker.js';
import { normalizeVesselType } from './vesselTypes.js';

const category = (id, label, color, group) =>
  Object.freeze({ id, label, color, group });

/**
 * Categories in legend order. `color` is the hue of the vessel's chevron and
 * of its card accent.
 * @type {ReadonlyArray<{id: string, label: string, color: string, group: string}>}
 */
export const VESSEL_CATEGORIES = Object.freeze([
  category('cargo', msg('Cargo'), '#39d5ff', 'commercial'),
  category('tanker', msg('Tanker'), '#ffb347', 'commercial'),
  category('passenger', msg('Passenger'), '#ff7adf', 'commercial'),
  category('fishing', msg('Fishing'), '#7cff9b', 'fishing'),
  category('recreational', msg('Recreational'), '#c59bff', 'recreational'),
  category('service', msg('Tugs & service'), '#f7f0a3', 'service'),
  category('government', msg('Military & patrol'), '#ff6b6b', 'government'),
  category('highspeed', msg('High-speed craft'), '#ffd166', 'commercial'),
  category('other', msg('Other / unknown'), '#8fb7c9', 'other'),
]);

/**
 * Groups in filter order; every category belongs to exactly one.
 * @type {ReadonlyArray<{id: string, label: string}>}
 */
export const VESSEL_CATEGORY_GROUPS = Object.freeze(
  [
    ['commercial', msg('Commercial')],
    ['fishing', msg('Fishing')],
    ['recreational', msg('Recreational')],
    ['service', msg('Service')],
    ['government', msg('Government')],
    ['other', msg('Other')],
  ].map(([id, label]) => Object.freeze({ id, label })),
);

const FALLBACK_CATEGORY = 'other';
const CATEGORY_BY_ID = new Map(
  VESSEL_CATEGORIES.map((entry) => [entry.id, entry]),
);
const STYLE_BY_ID = new Map(
  VESSEL_CATEGORIES.map((entry) => [
    entry.id,
    Object.freeze({ color: entry.color, accent: rgbTriplet(entry.color) }),
  ]),
);

/** '#39d5ff' as the 'r, g, b' form a card accent takes. */
function rgbTriplet(hex) {
  return [1, 3, 5]
    .map((start) => Number.parseInt(hex.slice(start, start + 2), 16))
    .join(', ');
}

// How a type reads as a category. normalizeVesselType turns an ITU-R M.1371
// code into its family name ("52" is "TUG"), so one list covers both the codes
// and the types a feed sends as text. The first match wins: a fishery patrol
// vessel is a patrol vessel, a high-speed passenger ferry a high-speed craft.
const TYPE_RULES = Object.freeze([
  [
    'government',
    /military|nav(?:y|al)|warship|coast\s*guard|patrol|law\s*enforce|search\s*(?:and|&)\s*rescue|\bsar\b/i,
  ],
  ['highspeed', /high[\s-]*speed|\bhsc\b/i],
  ['tanker', /tanker/i],
  ['cargo', /cargo|container|bulk|carrier/i],
  ['passenger', /passenger|ferry|cruise/i],
  ['fishing', /fishing|trawler/i],
  [
    'service',
    /tug|tow|pilot|supply|service|dredg|tender|pollution|div(?:e|ing)|medical/i,
  ],
  ['recreational', /sail|yacht|pleasure/i],
]);

// A feed names few distinct types, so each is matched once.
const TYPE_CATEGORY_CACHE_MAX = 512;
const typeCategoryCache = new Map();

function categoryOfType(text) {
  let id = typeCategoryCache.get(text);
  if (id) return id;
  id =
    TYPE_RULES.find(([, pattern]) => pattern.test(text))?.[0] ||
    FALLBACK_CATEGORY;
  if (typeCategoryCache.size >= TYPE_CATEGORY_CACHE_MAX)
    typeCategoryCache.clear();
  typeCategoryCache.set(text, id);
  return id;
}

/**
 * The category of a vessel. Its AIS type decides when it reports one. A
 * vessel that reports none is sorted by what else is known: an MMSI of the
 * form 111xxxxxx is a search-and-rescue aircraft, and a Class B transponder
 * is the small-craft kind, fitted mostly to sailing and pleasure boats.
 * @param {{type?: string|number, aisClass?: string, mmsi?: string|number}} [vessel]
 * @returns {string} A `VESSEL_CATEGORIES` id.
 */
export function vesselCategory(vessel) {
  const { type, aisClass, mmsi } = vessel ?? {};
  const text = normalizeVesselType(type);
  if (text) return categoryOfType(text);
  if (/^111\d{6}$/.test(String(mmsi ?? ''))) return 'government';
  return String(aisClass ?? '').toUpperCase() === 'B'
    ? 'recreational'
    : FALLBACK_CATEGORY;
}

/**
 * The group a category belongs to.
 * @param {string} categoryId
 * @returns {string} A `VESSEL_CATEGORY_GROUPS` id; 'other' for an unknown id.
 */
export function vesselCategoryGroup(categoryId) {
  return (
    CATEGORY_BY_ID.get(categoryId) || CATEGORY_BY_ID.get(FALLBACK_CATEGORY)
  ).group;
}

/**
 * A category's colour, as CSS hex and as an 'r, g, b' accent.
 * @param {string} categoryId
 * @returns {{color: string, accent: string}}
 */
export function vesselCategoryStyle(categoryId) {
  return STYLE_BY_ID.get(categoryId) || STYLE_BY_ID.get(FALLBACK_CATEGORY);
}
