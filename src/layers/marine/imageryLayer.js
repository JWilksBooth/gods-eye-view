/**
 * One sea imagery layer: a public raster service (sea surface temperature,
 * sea ice, bathymetry, nautical charts, seamarks, boundaries) draped on the
 * active map surface. Every imagery layer in the catalog (catalog.js) is this
 * module with a different descriptor.
 *
 * The tiles come straight from the service to the browser, as the base maps
 * do; nothing is proxied. A layer follows the map source: it drapes on the
 * globe, or on the 3D tileset when that is what shows, and says so in its row
 * when the active source can host neither.
 */
import * as Cesium from 'cesium';
import { t } from '../../i18n/index.js';
import { msg } from '../../i18n/marker.js';
import { NO_IMAGERY_HOST, resolveImageryHost } from '../../maps/imageryHost.js';

const DEFAULT_OPACITY = 0.8;
const DAY_MS = 24 * 60 * 60_000;

/**
 * The day a dated service is asked for. `default` lets the service pick its
 * newest; a product that fills in through the day reads better a day or two
 * back, when the whole globe has been covered.
 * @param {'default'|'yesterday'|'two-days-ago'} [time]
 * @param {number} [nowMs]
 */
export function seaImageryTime(time = 'default', nowMs = Date.now()) {
  const daysBack = time === 'yesterday' ? 1 : time === 'two-days-ago' ? 2 : 0;
  if (!daysBack) return 'default';
  return new Date(nowMs - daysBack * DAY_MS).toISOString().slice(0, 10);
}

/**
 * The opacities a row offers: faint, the layer's own and solid, so that the
 * one it opens with can be chosen again. A layer that is faint or solid by
 * itself gets a step between the two.
 */
const opacitySteps = (own) => [0.4, own > 0.4 && own < 1 ? own : 0.7, 1];

/** Draw order among sea imagery layers, lowest first (see `order` in the catalog). */
const orders = new WeakMap();

function orderSeaImagery(collection, layer, order) {
  orders.set(layer, order);
  if (typeof collection?.raiseToTop !== 'function') return;
  const mine = [];
  for (let index = 0; index < collection.length; index += 1) {
    const item = collection.get(index);
    if (orders.has(item)) mine.push(item);
  }
  const sorted = [...mine].sort((a, b) => orders.get(a) - orders.get(b));
  if (mine.every((item, index) => item === sorted[index])) return;
  for (const item of sorted) collection.raiseToTop(item);
}

/**
 * Build the Cesium imagery provider a descriptor names.
 * @param {object} imagery The descriptor's `imagery` block.
 * @param {typeof Cesium} cesium
 */
export function createSeaImageryProvider(
  imagery,
  cesium = Cesium,
  nowMs = Date.now(),
) {
  const tilingScheme =
    imagery.scheme === 'geographic'
      ? new cesium.GeographicTilingScheme()
      : new cesium.WebMercatorTilingScheme();
  const rectangle = Array.isArray(imagery.bounds)
    ? cesium.Rectangle.fromDegrees(...imagery.bounds)
    : undefined;
  const common = {
    tilingScheme,
    ...(rectangle ? { rectangle } : {}),
    ...(Number.isFinite(imagery.minimumLevel)
      ? { minimumLevel: imagery.minimumLevel }
      : {}),
    ...(Number.isFinite(imagery.maximumLevel)
      ? { maximumLevel: imagery.maximumLevel }
      : {}),
    credit: imagery.credit,
  };
  if (imagery.kind === 'wms')
    return new cesium.WebMapServiceImageryProvider({
      ...common,
      url: imagery.url,
      layers: imagery.layers,
      parameters: {
        transparent: true,
        format: 'image/png',
        ...(imagery.parameters || {}),
      },
      enablePickFeatures: false,
      tileWidth: imagery.tileSize ?? 256,
      tileHeight: imagery.tileSize ?? 256,
    });
  return new cesium.UrlTemplateImageryProvider({
    ...common,
    url: imagery.url.replace('{sea_time}', seaImageryTime(imagery.time, nowMs)),
    ...(imagery.subdomains ? { subdomains: imagery.subdomains } : {}),
    tileWidth: imagery.tileSize ?? 256,
    tileHeight: imagery.tileSize ?? 256,
    hasAlphaChannel: imagery.opaque !== true,
    enablePickFeatures: false,
  });
}

/**
 * Own one sea imagery overlay and its place on the active map surface.
 * @param {object} options
 * @param {object} options.descriptor One imagery entry of the sea layer catalog.
 */
export function createMarineImageryLayer({
  descriptor,
  cesium = Cesium,
  resolveHost = resolveImageryHost,
  createProvider = createSeaImageryProvider,
} = {}) {
  if (!descriptor?.id || !descriptor.imagery)
    throw new TypeError('A sea imagery layer needs an imagery descriptor');
  const variants = Array.isArray(descriptor.variants)
    ? descriptor.variants
    : [];
  let _variant = variants[0]?.id ?? null;
  /** The descriptor's imagery with the chosen variant's overrides applied. */
  const activeImagery = () => {
    const variant = variants.find((entry) => entry.id === _variant);
    if (!variant) return descriptor.imagery;
    const { id: _id, label: _label, ...overrides } = variant;
    return { ...descriptor.imagery, ...overrides };
  };
  /**
   * Every service drawn now: the definition in use, then the ones it draws
   * `also` (another agency's tiles for waters the first does not cover).
   */
  const activeServices = () => {
    const main = activeImagery();
    return [main, ...(main.also ?? [])];
  };
  const imagery = descriptor.imagery;

  let _viewer = null;
  let _enabled = false;
  let _controller = null;
  let _unsubscribe = null;
  let _mounted = null;
  const ownOpacity = imagery.alpha ?? DEFAULT_OPACITY;
  let _alpha = ownOpacity;
  let _hostNote = null;
  let _error = null;
  let _lastUpdate = null;
  let _tileErrors = 0;
  let _removeErrorListeners = [];
  let _rowControlsListener = null;

  const notify = () => {
    try {
      _rowControlsListener?.();
    } catch {
      /* a panel listener must never break the layer */
    }
  };

  function unmount() {
    for (const remove of _removeErrorListeners.splice(0)) remove();
    if (!_mounted) return;
    for (const layer of _mounted.layers) {
      try {
        _mounted.collection.remove(layer, true);
      } catch {
        /* the collection is already gone */
      }
    }
    _mounted = null;
  }

  function mount({ force = false } = {}) {
    if (!_enabled || !_viewer) return;
    const host = resolveHost({
      viewer: _viewer,
      tileset: _controller?.getImageryHostTileset?.() ?? null,
    });
    if (!force && _mounted && _mounted.collection === host.collection) return;
    unmount();
    if (!host.collection) {
      _hostNote = NO_IMAGERY_HOST;
      notify();
      return;
    }
    _hostNote = null;
    try {
      const providers = activeServices().map((service) =>
        createProvider(service, cesium),
      );
      _mounted = { layers: [], collection: host.collection };
      _tileErrors = 0;
      // A tile outside the service's coverage is an ordinary miss, so errors
      // are counted for the row's status, never retried and never logged.
      const listener = (tileError) => {
        _tileErrors += 1;
        if (tileError) tileError.retry = false;
      };
      for (const provider of providers) {
        const layer = host.collection.addImageryProvider(provider);
        _mounted.layers.push(layer);
        layer.alpha = _alpha;
        orderSeaImagery(host.collection, layer, imagery.order ?? 50);
        provider.errorEvent?.addEventListener(listener);
        _removeErrorListeners.push(() =>
          provider.errorEvent?.removeEventListener(listener),
        );
      }
      _error = null;
      _lastUpdate = Date.now();
    } catch (error) {
      _error = error?.message || msg('Imagery unavailable');
      unmount();
    }
    _viewer.scene.requestRender?.();
    notify();
  }

  return {
    id: descriptor.id,
    name: descriptor.name,
    icon: descriptor.icon,
    source: descriptor.source,
    updateInterval: 0,

    init(viewer) {
      if (_viewer)
        throw new Error(`${descriptor.id} layer is already initialized`);
      _viewer = viewer;
    },

    enable() {
      _enabled = true;
      mount();
    },

    disable() {
      _enabled = false;
      unmount();
      _hostNote = null;
      _viewer?.scene?.requestRender?.();
    },

    async update() {
      if (!_enabled) return false;
      mount();
      return !_error;
    },

    destroy() {
      _enabled = false;
      unmount();
      _unsubscribe?.();
      _unsubscribe = null;
      _controller = null;
      _viewer = null;
      _rowControlsListener = null;
    },

    /** Follow the active map source: remount on whichever surface shows. */
    attachMapStackController(controller) {
      if (_unsubscribe) return;
      _controller = controller || null;
      if (typeof controller?.subscribe === 'function')
        _unsubscribe = controller.subscribe(() => {
          if (_enabled) mount();
        });
    },

    /** `{opacity}` in (0, 1]; `{variant}` one of the descriptor's variants. */
    setParams({ opacity, variant } = {}) {
      if (
        typeof variant === 'string' &&
        variant !== _variant &&
        variants.some((entry) => entry.id === variant)
      ) {
        _variant = variant;
        mount({ force: true });
      }
      const value = Number(opacity);
      if (
        opacity !== undefined &&
        Number.isFinite(value) &&
        value > 0 &&
        value <= 1
      ) {
        _alpha = value;
        for (const layer of _mounted?.layers ?? []) layer.alpha = value;
      }
      _viewer?.scene?.requestRender?.();
      notify();
    },

    getParams() {
      return { opacity: _alpha, ...(_variant ? { variant: _variant } : {}) };
    },

    setRowControlsListener(listener) {
      _rowControlsListener = typeof listener === 'function' ? listener : null;
    },

    getRowControls() {
      return {
        chips: [
          ...variants.map((entry) => ({
            id: `variant-${entry.id}`,
            label: t(entry.label),
            active: entry.id === _variant,
            params: { variant: entry.id },
          })),
          ...opacitySteps(ownOpacity).map((step) => ({
            id: `opacity-${Math.round(step * 100)}`,
            label: `${Math.round(step * 100)}%`,
            active: Math.abs(step - _alpha) < 0.01,
            params: { opacity: step },
          })),
        ],
        legend: (descriptor.legend || []).map((entry, index) => ({
          label: entry.text ?? t(entry.label),
          color: entry.color,
          ...(index === 0 && descriptor.blurb
            ? { blurb: t(descriptor.blurb) }
            : {}),
        })),
        info: _hostNote
          ? t(_hostNote)
          : activeServices()
              .map((service) => service.creditText)
              .filter(Boolean)
              .join(' · '),
        infoTitle: descriptor.blurb ? t(descriptor.blurb) : '',
      };
    },

    getStats() {
      return {
        count: _mounted ? 1 : 0,
        lastUpdate: _lastUpdate,
        error: _error,
        stale: false,
        partial: false,
        sources: [],
        ...(_hostNote ? { hint: _hostNote } : {}),
      };
    },
  };
}
