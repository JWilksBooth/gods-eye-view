/**
 * The voice session's tools for the standalone server: the app actions plus
 * the running edition's catalog tools that voice offers (see
 * src/tools/surfaces.js), which the browser runs through the same catalog.
 */

import {
  toFunctionTools,
  toolsForEdition,
  toolsForSurface,
} from '../../src/tools/index.js';
import { realtimeSessionTools } from '../providers/openai/tools.js';

export function standaloneVoiceTools() {
  return realtimeSessionTools(
    toFunctionTools(toolsForSurface(toolsForEdition(), 'voice')),
  );
}
