import { readFileSync } from 'node:fs';
import { applyEditionToHtml, editionTemplateName } from './edition.js';

export const APPLICATION_TEMPLATES = Object.freeze([
  'scene-chrome',
  'cockpit',
  'display-controls',
  'command-dock',
  'layer-panels',
  'context',
  'welcome',
  'provider-settings',
  'hud-loading',
]);
const allowed = new Set(APPLICATION_TEMPLATES);

/**
 * Expand only known component templates; markers cannot name filesystem paths.
 * An edition may substitute its own file for a template (build/edition.js) and
 * then rewrites the assembled document; the default edition does neither.
 * @param {string} html
 * @param {{edition?: string}} [options]
 */
export function expandApplicationHtml(html, { edition } = {}) {
  const expanded = html.replace(
    /^[ \t]*<!-- gev:template ([^\s]+) -->\r?\n?/gm,
    (_, name) => {
      if (!allowed.has(name))
        throw new Error(`Unknown application template: ${name}`);
      return readFileSync(
        new URL(
          `../src/ui/templates/${editionTemplateName(name, edition)}.html`,
          import.meta.url,
        ),
        'utf8',
      );
    },
  );
  return applyEditionToHtml(expanded, edition);
}

/** Assemble static application markup before Vite processes scripts and assets. */
export function applicationHtmlPlugin({ edition } = {}) {
  return {
    name: 'application-component-templates',
    transformIndexHtml: {
      order: 'pre',
      handler: (html) => expandApplicationHtml(html, { edition }),
    },
  };
}
