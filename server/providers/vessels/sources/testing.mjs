/**
 * Test helpers for the vessel sources: a minimal Mapbox Vector Tile writer
 * for Open Waters' `vessels` layer, hand-stepped timers and a recording fetch.
 * Imported by the tests only.
 */
import { PbfWriter } from 'pbf';

const zigzag = (value) => (value << 1) ^ (value >> 31);

/**
 * Encode point features into one vector tile layer.
 * @param {Array<{x: number, y: number, properties: Record<string, string|number|boolean>}>} features
 *   Tile-local coordinates (0 to `extent`).
 * @param {{layer?: string, extent?: number}} [options]
 * @returns {Uint8Array}
 */
export function encodeVesselTile(
  features,
  { layer = 'vessels', extent = 4096 } = {},
) {
  const keys = new Map();
  const values = [];
  const encoded = features.map(({ x, y, properties }) => {
    const tags = [];
    for (const [key, value] of Object.entries(properties)) {
      if (!keys.has(key)) keys.set(key, keys.size);
      tags.push(keys.get(key), values.length);
      values.push(value);
    }
    // One MoveTo command (id 1, count 1), then the zigzag-encoded point.
    return { tags, geometry: [9, zigzag(x), zigzag(y)] };
  });
  const tile = new PbfWriter();
  tile.writeMessage(
    3,
    (_, out) => {
      out.writeVarintField(15, 2);
      out.writeStringField(1, layer);
      out.writeVarintField(5, extent);
      for (const feature of encoded)
        out.writeMessage(
          2,
          (item, message) => {
            message.writePackedVarint(2, item.tags);
            message.writeVarintField(3, 1);
            message.writePackedVarint(4, item.geometry);
          },
          feature,
        );
      for (const key of keys.keys()) out.writeStringField(3, key);
      for (const value of values)
        out.writeMessage(
          4,
          (item, message) => {
            if (typeof item === 'boolean') message.writeBooleanField(7, item);
            else if (typeof item !== 'number')
              message.writeStringField(1, String(item));
            else if (Number.isInteger(item) && item >= 0)
              message.writeVarintField(5, item);
            else message.writeDoubleField(3, item);
          },
          value,
        );
    },
    null,
  );
  return tile.finish();
}

/**
 * Timers a test fires by hand. `fire()` runs the oldest pending callback and
 * returns the delay it was set with, or null when nothing is pending.
 */
export function manualTimers() {
  const pending = [];
  return {
    pending,
    setTimeout(callback, delayMs) {
      const handle = { callback, delayMs };
      pending.push(handle);
      return handle;
    },
    clearTimeout(handle) {
      const index = pending.indexOf(handle);
      if (index >= 0) pending.splice(index, 1);
    },
    async fire() {
      const handle = pending.shift();
      if (!handle) return null;
      await handle.callback();
      return handle.delayMs;
    },
  };
}

/** Let promise chains started by a fired timer run to their end. */
export async function settle(turns = 6) {
  for (let turn = 0; turn < turns; turn += 1)
    await new Promise((resolve) => setImmediate(resolve));
}

/**
 * A fetch stand-in: records each call and answers from `respond(url, init)`,
 * which returns a Response or throws.
 */
export function recordingFetch(respond) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return respond(String(url), init);
  };
  return { calls, fetchImpl };
}
