/**
 * Build-side edition support: the document an edition serves, and the palette
 * its stylesheets are painted in. The default edition changes nothing: its
 * markup and CSS pass through byte for byte.
 */

import { editionById } from '../src/edition/index.js';

/**
 * Literal replacements that turn the default document into an edition's.
 * Every entry must match at least once, so a template that drifts away from
 * what an edition rewrites fails the build instead of shipping half-branded.
 * @param {ReturnType<typeof editionById>} edition
 * @returns {Array<[string, string]>}
 */
function documentReplacements(edition) {
  const assets = edition.assets;
  const logoMarkup = (className) =>
    edition.logoGaze
      ? `<span class="${className} brand-logo" data-logo-gaze data-logo-src="${edition.logo}" aria-hidden="true"><img src="${edition.logo}" alt="" /></span>`
      : `<span class="${className} brand-logo" aria-hidden="true"><img src="${edition.logo}" alt="" /></span>`;
  const defaultLogo = (className) =>
    `<span class="${className} brand-logo" data-logo-gaze data-logo-src="/logo.svg" aria-hidden="true"><img src="/logo.svg" alt="" /></span>`;
  return [
    ['<html lang="en">', `<html lang="en" data-edition="${edition.id}">`],
    ['<title>Osiris</title>', `<title>${edition.name}</title>`],
    // The edition's own sheet, after the shared one so it has the last word.
    [
      '<link rel="stylesheet" href="/style.css" />',
      `<link rel="stylesheet" href="/style.css" />\n  <link rel="stylesheet" href="/src/ui/styles/${edition.id}.css" />`,
    ],
    [
      '<meta name="apple-mobile-web-app-title" content="Osiris" />',
      `<meta name="apple-mobile-web-app-title" content="${edition.name}" />`,
    ],
    [
      '<meta name="theme-color" content="#020a04" />',
      `<meta name="theme-color" content="${edition.themeColor}" />`,
    ],
    ['href="/icons/icon-32.png"', `href="${assets}/icons/icon-32.png"`],
    ['href="/icons/icon-180.png"', `href="${assets}/icons/icon-180.png"`],
    [
      '<link rel="icon" type="image/svg+xml" href="/logo.svg" />',
      `<link rel="icon" type="image/svg+xml" href="${edition.logo}" />`,
    ],
    ['href="/manifest.webmanifest"', `href="${assets}/manifest.webmanifest"`],
    [defaultLogo('title-logo'), logoMarkup('title-logo')],
    [defaultLogo('loader-logo'), logoMarkup('loader-logo')],
    [
      '<span translate="no">OSIRIS</span>',
      `<span translate="no">${edition.wordmark}</span>`,
    ],
    [
      '<h2 translate="no">OSIRIS</h2>',
      `<h2 translate="no">${edition.wordmark}</h2>`,
    ],
    [
      '<p class="subtitle scene-text-holdout" data-i18n>NO PLACE LEFT BEHIND</p>',
      `<p class="subtitle scene-text-holdout" data-i18n>${edition.tagline}</p>`,
    ],
  ];
}

/**
 * Rewrite the assembled application document for an edition.
 * @param {string} html The document after its component templates expanded.
 * @param {string} [editionId]
 * @returns {string}
 */
export function applyEditionToHtml(html, editionId) {
  const edition = editionById(editionId);
  if (edition.id === 'osiris') return html;
  let result = html;
  for (const [from, to] of documentReplacements(edition)) {
    if (!result.includes(from))
      throw new Error(
        `Edition ${edition.id}: the document no longer contains ${JSON.stringify(from)}`,
      );
    result = result.replaceAll(from, to);
  }
  return result;
}

// ── Palette ─────────────────────────────────────────────────────────────────

/**
 * The hue band the default theme's accent family lives in (phosphor green and
 * its tints), in degrees, and where the ocean palette moves it. Anything
 * outside the band keeps its colour: ambers, reds, whites and the data
 * layers' own cyans all mean something and are left alone.
 */
const GREEN_BAND = Object.freeze({ from: 95, to: 165 });
const OCEAN_HUE_SHIFT = 58;
/** Below this saturation a colour is a grey, not part of the accent family. */
const MIN_SATURATION = 0.08;

function rgbToHsl(r, g, b) {
  const red = r / 255;
  const green = g / 255;
  const blue = b / 255;
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const lightness = (max + min) / 2;
  const delta = max - min;
  if (delta === 0) return [0, 0, lightness];
  const saturation = delta / (1 - Math.abs(2 * lightness - 1));
  let hue;
  if (max === red) hue = ((green - blue) / delta) % 6;
  else if (max === green) hue = (blue - red) / delta + 2;
  else hue = (red - green) / delta + 4;
  return [(hue * 60 + 360) % 360, Math.min(1, saturation), lightness];
}

function hslToRgb(hue, saturation, lightness) {
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const sector = hue / 60;
  const x = chroma * (1 - Math.abs((sector % 2) - 1));
  const [r, g, b] =
    sector < 1
      ? [chroma, x, 0]
      : sector < 2
        ? [x, chroma, 0]
        : sector < 3
          ? [0, chroma, x]
          : sector < 4
            ? [0, x, chroma]
            : sector < 5
              ? [x, 0, chroma]
              : [chroma, 0, x];
  const m = lightness - chroma / 2;
  return [r, g, b].map((value) =>
    Math.max(0, Math.min(255, Math.round((value + m) * 255))),
  );
}

/**
 * Move one sRGB colour from the green family to the ocean family, or return
 * it unchanged when it is not in the family.
 * @param {number} r
 * @param {number} g
 * @param {number} b
 * @returns {[number, number, number]}
 */
export function oceanColor(r, g, b) {
  const [hue, saturation, lightness] = rgbToHsl(r, g, b);
  if (
    saturation < MIN_SATURATION ||
    hue < GREEN_BAND.from ||
    hue > GREEN_BAND.to
  )
    return [r, g, b];
  return /** @type {[number, number, number]} */ (
    hslToRgb((hue + OCEAN_HUE_SHIFT) % 360, saturation, lightness)
  );
}

const HEX = /#([0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b/g;
const RGB =
  /\brgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(\s*(?:,\s*[\d.]+%?\s*)?)\)/g;
/** A bare `r, g, b` triplet stored in a custom property such as --accent-rgb. */
const TRIPLET = /^\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*$/;

const toHex = (value) => value.toString(16).padStart(2, '0');

function remapHex(match, digits) {
  const full =
    digits.length <= 4
      ? [...digits].map((digit) => digit + digit).join('')
      : digits;
  const [r, g, b] = [0, 2, 4].map((at) => parseInt(full.slice(at, at + 2), 16));
  const [nr, ng, nb] = oceanColor(r, g, b);
  if (nr === r && ng === g && nb === b) return match;
  return `#${toHex(nr)}${toHex(ng)}${toHex(nb)}${full.slice(6)}`;
}

/**
 * Repaint every green-family colour in one CSS value.
 * @param {string} value A declaration value.
 * @returns {string}
 */
export function oceanCssValue(value) {
  const triplet = TRIPLET.exec(value);
  if (triplet) {
    const [r, g, b] = triplet.slice(1, 4).map(Number);
    const next = oceanColor(r, g, b);
    return next[0] === r && next[1] === g && next[2] === b
      ? value
      : next.join(', ');
  }
  return value.replace(HEX, remapHex).replace(RGB, (match, r, g, b, alpha) => {
    const [nr, ng, nb] = oceanColor(Number(r), Number(g), Number(b));
    if (nr === Number(r) && ng === Number(g) && nb === Number(b)) return match;
    const head = match.startsWith('rgba') ? 'rgba' : 'rgb';
    return `${head}(${nr}, ${ng}, ${nb}${alpha ?? ''})`;
  });
}

/**
 * A PostCSS plugin that repaints the stylesheets for an edition's palette.
 * Returns null for an edition that keeps the stylesheets as written.
 * @param {string} [editionId]
 * @returns {object|null}
 */
export function editionPalettePlugin(editionId) {
  const edition = editionById(editionId);
  if (edition.palette !== 'ocean') return null;
  return {
    postcssPlugin: 'gev-edition-palette',
    Declaration(declaration) {
      const next = oceanCssValue(declaration.value);
      if (next !== declaration.value) declaration.value = next;
    },
  };
}

/**
 * Component template names for an edition: a template the edition replaces
 * resolves to its own file.
 * @param {string} name
 * @param {string} [editionId]
 * @returns {string}
 */
export function editionTemplateName(name, editionId) {
  return editionById(editionId).templates[name] ?? name;
}
