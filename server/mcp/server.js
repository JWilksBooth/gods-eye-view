/**
 * The local MCP server: an edition's tools over services backed by a running
 * app.
 */

import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DEFAULT_EDITION_ID, activeEdition } from '../../src/edition/index.js';
import {
  composeCatalog,
  catalogForSurface,
  toolsForEdition,
} from '../../src/tools/index.js';
import {
  createGlobePanelResource,
  panelRuntime,
} from '../../src/tools/panel.js';
import { createMcpServer } from '../../src/tools/mcp/index.js';
import { createLocalToolServices, defaultApiBase } from './services.js';

/**
 * What the server tells a client about its tools, in the edition's name and
 * with the edition's show tool. The default edition's text is the text the
 * server has always sent.
 */
export function instructionsFor(edition) {
  const { name } = edition;
  return (
    `Tools answer questions from ${name}'s live public ` +
    `${edition.seaOnly ? 'sea data' : 'data'}. Location ` +
    'tools take an area: a place name, a bbox, or lat/lon with radius_km. ' +
    'Results are capped; check truncated and total before concluding there is nothing more. ' +
    `Answers that can be shown in ${name} include data.view; to show one, call ` +
    `${edition.mcp.showTool} with that view, adding layers, style, a camera or marks as ` +
    `needed. It shows live ${name} where the client displays apps and ` +
    'returns a link everywhere.' +
    (edition.seaOnly
      ? ' A total of null means unknown, not none; the summary says why. ' +
        'list_sea_layers names the sea layers a view can turn on.'
      : '')
  );
}

/**
 * Construct the local MCP server for an edition's tools: Core's, unless the
 * process runs (or the caller names) another edition.
 */
export function createLocalMcpServer({
  edition = activeEdition(),
  apiBase = defaultApiBase(edition),
  fetchImpl,
  panelKey = randomBytes(32).toString('base64url'),
} = {}) {
  const { version } = JSON.parse(
    readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
  );
  // Unless given one, each server makes a new key for its panel. The panel's
  // page carries it and panel_request requires it; any client may read the
  // page, so it keeps the tool from clients that only list it, and is not
  // access control. The stdio entry passes the install's shared key
  // (panelKey.js), so separate processes of one client agree.
  return createMcpServer({
    catalog: catalogForSurface(
      composeCatalog({
        tools: toolsForEdition({ edition }),
        services: createLocalToolServices({ apiBase, fetchImpl, panelKey }),
      }),
      'mcp',
    ),
    name: edition.mcp.name,
    version,
    instructions: instructionsFor(edition),
    // Clients configured before the project was renamed Osiris still call
    // the tool by its former name. Kept for one release. Only the default
    // edition ever had that name.
    aliases:
      edition.id === DEFAULT_EDITION_ID
        ? { show_in_gods_eye_view: edition.mcp.showTool }
        : {},
    resources: [createGlobePanelResource({ runtime: panelRuntime, panelKey })],
  });
}
