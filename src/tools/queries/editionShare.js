/**
 * The show tool under an edition's own name: `show_in_poseidon` opens a view
 * in Poseidon the way `show_in_osiris` opens one in Osiris.
 */

import { REGISTERED_LAYER_IDS } from '../../data/layerState.js';
import { SEA_PANEL_LAYER_IDS } from '../../layers/marine/panel.js';
import { viewUrl } from '../../view/index.js';
import { defineTool, ToolError } from '../catalog.js';
import { resolveViewArguments, showInOsiris } from './share.js';

/**
 * The show tool's arguments for the sea edition: the layers its panel lists,
 * and nothing to follow, as it shows neither aircraft nor satellites.
 *
 * Sea layer ids are registered only in a process started as the sea edition
 * (src/data/layerState.js reads it at import); in any other process a view
 * cannot carry them, so they are not offered.
 */
function seaViewArguments() {
  const { follow, ...kept } = showInOsiris.inputSchema.properties;
  const ids = SEA_PANEL_LAYER_IDS.filter((id) =>
    REGISTERED_LAYER_IDS.includes(id),
  );
  return {
    ...kept,
    layers: {
      ...kept.layers,
      maxItems: ids.length,
      items: { type: 'string', enum: ids },
      description:
        'Layers to turn on, such as "sea-ports" or "ais-live-vessels"; ' +
        'list_sea_layers says what each sea layer shows.',
    },
  };
}

/**
 * The tool that shows a view in an edition's app, named as the edition names
 * it. The default edition's is the tool Core has always had, itself.
 */
export function showToolFor(edition) {
  if (edition.mcp.showTool === showInOsiris.name) return showInOsiris;
  const { name } = edition;
  return defineTool({
    name: edition.mcp.showTool,
    title: `Show in ${name}`,
    description:
      `Shows a view in ${name}: in clients that display apps, the live ` +
      `${name} globe in the conversation; everywhere, a link that opens ` +
      'it. Pass the view another answer returned, or describe one: an area ' +
      'framed from above or a camera position, with chosen data layers, ' +
      'visual style and map, and with marks drawn on the map.',
    inputSchema: {
      type: 'object',
      properties: edition.seaOnly
        ? seaViewArguments()
        : showInOsiris.inputSchema.properties,
      additionalProperties: false,
    },
    requires: showInOsiris.requires,
    ui: showInOsiris.ui,
    async run(args, { services, signal, tools }) {
      let base;
      try {
        base = new URL(services.app.baseUrl).href;
      } catch {
        throw new ToolError(
          'unavailable',
          "The app's address is not configured",
        );
      }
      const { view, label } = await resolveViewArguments(args, {
        services,
        signal,
        tools,
      });
      const url = viewUrl(base, view);
      return {
        summary: `Open ${label} in ${name}: ${url}`,
        data: { url, view },
      };
    },
  });
}
