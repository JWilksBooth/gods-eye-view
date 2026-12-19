/**
 * One sea feature layer: points, seabed lines and area outlines from one or
 * more `/api/marine` datasets, with ambient labels, a click card, kind chips
 * and a legend. Every sea layer in the catalog (catalog.js) is this module
 * with a different descriptor; nothing here knows what a port or a wreck is.
 */
import * as Cesium from 'cesium';
import {
  formatNumber,
  formatRelativeTime,
  msg,
  t,
  translateKnown,
} from '../../i18n/index.js';
import {
  featureDetailLines,
  featureKindStyle,
  featureLabel,
  featurePriority,
  mapMarineAnalystRecord,
} from './model.js';

const PICK_PREFIX = 'sea:';
const CARD_HOST_OPTIONS = Object.freeze({
  cohortLimit: 1,
  collisionCapacity: 1,
  moving: false,
});
/** Horizon culling runs at most this often while the camera moves. */
const CULL_INTERVAL_MS = 120;
/** The camera is at rest once it has been still for this long. */
const VIEW_SETTLE_MS = 350;
/**
 * A load that did not get everything is made again after this long, and after
 * twice as long each further time, unless a source says when.
 */
const RETRY_MS = 60_000;
const RETRY_MIN_MS = 5_000;
const RETRY_MAX_MS = 15 * 60_000;
/**
 * A saved copy served while a newer answer is being fetched: that answer is
 * asked for this soon, at most this many times in a row.
 */
const NEWER_ANSWER_MS = 15_000;
const MAX_NEWER_ANSWER_ASKS = 5;
/** The area a layer that is not scoped to the view asks for. */
const WHOLE_WORLD = 'world';
const ZOOM_IN_HINT = msg('Zoom in to load this layer');
const DEFAULT_LABEL_LIMIT = 40;
const DEFAULT_LABEL_MAX_ALTITUDE_M = 6_000_000;
/** Draped lines are costly: a view draws at most this many, longest first. */
const MAX_SHAPE_PARTS = 2600;
/** A selected feature's live detail is reused for this long. */
const DETAIL_TTL_MS = 5 * 60_000;
const MAX_DETAILS = 60;
/** Lift above the ellipsoid so the horizon test never reads a point as buried. */
const CULL_HEIGHT_M = 120;

const SCALE_BY_DISTANCE = new Cesium.NearFarScalar(4e5, 1.0, 3.2e7, 0.5);

function cameraAltitude(viewer) {
  const height = viewer?.camera?.positionCartographic?.height;
  return Number.isFinite(height) ? height : Number.POSITIVE_INFINITY;
}

/** The view's bounds in degrees, or null when the horizon is in frame. */
function viewBounds(viewer) {
  let rectangle;
  try {
    rectangle = viewer.camera.computeViewRectangle(
      viewer.scene.globe?.ellipsoid ?? Cesium.Ellipsoid.WGS84,
    );
  } catch {
    rectangle = undefined;
  }
  if (!rectangle) return null;
  const west = Cesium.Math.toDegrees(rectangle.west);
  const east = Cesium.Math.toDegrees(rectangle.east);
  const south = Cesium.Math.toDegrees(rectangle.south);
  const north = Cesium.Math.toDegrees(rectangle.north);
  if (![west, east, south, north].every(Number.isFinite)) return null;
  return { west, east, south, north, crossesDateLine: west > east };
}

/**
 * Card labels whose English is already another message elsewhere in the app
 * (`Country` is a radio genre there). Each has its own catalog entry,
 * `sea|<English>`, so a translator can give it the meaning it has at sea.
 */
const SEA_WORDS = Object.freeze({
  Country: () => t('Country', { context: 'sea' }),
});

/** Translate a card label, in its sea meaning when it has one. */
export const seaLabel = (text) =>
  Object.hasOwn(SEA_WORDS, text) ? SEA_WORDS[text]() : t(text);

function boundsContain(bounds, lat, lon) {
  if (!bounds) return true;
  if (lat < bounds.south || lat > bounds.north) return false;
  return bounds.crossesDateLine
    ? lon >= bounds.west || lon <= bounds.east
    : lon >= bounds.west && lon <= bounds.east;
}

/**
 * The area a view-scoped dataset is asked for: the view grown by a margin and
 * snapped outward to a grid, so small camera moves reuse the same answer.
 * Returns null when the view is too wide for the dataset or crosses the
 * antimeridian (the caller shows "zoom in").
 */
export function viewQueryBox(
  bounds,
  { cellDeg = 0.5, maxSpanDeg = 12, adaptive = false } = {},
) {
  if (!bounds) return null;
  const fixed = (value) => Number(value.toFixed(4));
  if (adaptive) return adaptiveQueryBox(bounds, fixed);
  let { west: viewWest, east: viewEast } = bounds;
  if (bounds.crossesDateLine) {
    // A dataset is asked for one box: take the wider side of the antimeridian.
    if (180 - viewWest >= viewEast + 180) viewEast = 180;
    else viewWest = -180;
  }
  const west = Math.max(-180, Math.floor(viewWest / cellDeg) * cellDeg);
  const south = Math.max(-90, Math.floor(bounds.south / cellDeg) * cellDeg);
  const east = Math.min(180, Math.ceil(viewEast / cellDeg) * cellDeg);
  const north = Math.min(90, Math.ceil(bounds.north / cellDeg) * cellDeg);
  if (east - west > maxSpanDeg || north - south > maxSpanDeg) return null;
  if (east <= west || north <= south) return null;
  return [fixed(west), fixed(south), fixed(east), fixed(north)];
}

const ADAPTIVE_CELLS = Object.freeze([0.25, 0.5, 1, 2, 5, 10, 20, 30]);

/**
 * A box for a dataset that samples whatever it is given (the sea state grid):
 * never too wide, snapped to a cell that grows with the view, and allowed to
 * run east past 180° so a Pacific view stays one box.
 */
function adaptiveQueryBox(bounds, fixed) {
  const viewEast = bounds.crossesDateLine ? bounds.east + 360 : bounds.east;
  const span = Math.max(viewEast - bounds.west, bounds.north - bounds.south);
  const cell =
    ADAPTIVE_CELLS.find((size) => size * 4 >= span) ?? ADAPTIVE_CELLS.at(-1);
  let west = Math.floor(bounds.west / cell) * cell;
  let east = Math.ceil(viewEast / cell) * cell;
  if (east - west >= 360) {
    west = -180;
    east = 180;
  } else if (west < -180) {
    west += 360;
    east += 360;
  }
  const south = Math.max(-90, Math.floor(bounds.south / cell) * cell);
  const north = Math.min(90, Math.ceil(bounds.north / cell) * cell);
  if (east <= west || north <= south) return null;
  return [fixed(west), fixed(south), fixed(east), fixed(north)];
}

/**
 * Points bucketed on a grid two radii wide, to ask "is anything within this
 * many kilometres?" without comparing every pair.
 */
export function createPointIndex(radiusKm) {
  const cellDeg = Math.max(1e-6, (radiusKm / 111.32) * 2);
  const cells = new Map();
  const row = (lat) => Math.floor(lat / cellDeg);
  // Longitude degrees shrink toward the poles; the cell is sized for the
  // equator, so neighbours are searched wider at high latitude.
  const column = (lon) => Math.floor(lon / cellDeg);
  return {
    add(point) {
      const key = `${row(point.lat)}:${column(point.lon)}`;
      const cell = cells.get(key);
      if (cell) cell.push(point);
      else cells.set(key, [point]);
    },
    has(point) {
      const cosLat = Math.max(0.05, Math.cos((point.lat * Math.PI) / 180));
      const reach = Math.ceil(1 / (2 * cosLat));
      const r = row(point.lat);
      const c = column(point.lon);
      for (let dr = -1; dr <= 1; dr += 1) {
        for (let dc = -reach; dc <= reach; dc += 1) {
          const cell = cells.get(`${r + dr}:${c + dc}`);
          if (!cell) continue;
          for (const other of cell) {
            const dy = (other.lat - point.lat) * 111.32;
            const dx = (other.lon - point.lon) * 111.32 * cosLat;
            if (dx * dx + dy * dy <= radiusKm * radiusKm) return true;
          }
        }
      }
      return false;
    },
  };
}

/**
 * Own one sea layer's display, its refresh lifecycle and click selection.
 * @param {object} options
 * @param {object} options.descriptor One entry of the sea layer catalog.
 * @param {{getDataset: Function}} options.source The marine dataset source.
 * @param {object} options.overlayHost World overlay: setEntries, setVisible, clearSource, hitTest.
 */
export function createMarineFeatureLayer({
  descriptor,
  source,
  overlayHost,
  screenSpaceEventHandlerFactory = null,
  picking = null,
  pointer = null,
  openExternal = null,
  now = () => Date.now(),
} = {}) {
  if (!descriptor?.id) throw new TypeError('A sea layer needs a descriptor');
  if (typeof source?.getDataset !== 'function')
    throw new TypeError('A sea layer needs a dataset source');
  if (!overlayHost) throw new TypeError('A sea layer needs an overlay host');

  const layerId = descriptor.id;
  const pickPrefix = `${PICK_PREFIX}${layerId}:`;
  const labelSourceId = `sea:${layerId}`;
  const selectedSourceId = `sea:${layerId}:selected`;
  const datasets = descriptor.datasets;
  const kindIds = Object.keys(descriptor.kinds);
  const viewScoped = Boolean(descriptor.view);
  /** A probe layer's points are dropped by the operator, not loaded. */
  const probe = descriptor.probe ?? null;
  /**
   * `merge: {radiusKm, drop: [datasets]}`: two sources often report the same
   * station or platform. A point from a `drop` dataset is left out when a
   * dataset listed before it already has a point within the radius.
   */
  const merge =
    descriptor.merge?.radiusKm > 0 && Array.isArray(descriptor.merge.drop)
      ? descriptor.merge
      : null;

  let _viewer = null;
  let _enabled = false;
  let _manager = null;
  /** The load in flight and its area. @type {{key: string|null, controller: AbortController}|null} */
  let _request = null;
  /** The newest update's result; an update it overtook answers with it too. @type {Promise<boolean>|null} */
  let _newest = null;
  let _retryTimer = null;
  /** Loads in a row that did not get everything. */
  let _shortLoads = 0;
  let _newerAnswerAsks = 0;
  let _points = null;
  let _shapes = null;
  let _clickHandler = null;
  let _selectedId = null;
  let _selectedCardId = null;
  let _count = 0;
  let _lastUpdate = null;
  let _lastError = null;
  let _stale = false;
  let _partial = false;
  let _sources = [];
  let _hint = '';
  let _trimmed = false;
  /** What the server cut short for this view: 'lines', 'points' or null. */
  let _cut = null;
  /** Detail requests in flight, by feature id. @type {Map<string, AbortController>} */
  const _detailRequests = new Map();
  /** The area last loaded, or null when there is none. */
  let _queryKey = null;
  /** Which answers `_features` holds, and whether the globe shows them. */
  let _signature = null;
  let _rendered = false;
  let _classification = Cesium.ClassificationType.BOTH;
  let _mapStackUnsubscribe = null;
  let _removePreRender = null;
  let _removeMoveEnd = null;
  let _settleTimer = null;
  let _lastCullAt = 0;
  let _labelsDirty = true;
  let _rowControlsListener = null;
  const _lastCullCamera = new Cesium.Cartesian3(Number.NaN, 0, 0);
  /** Kinds the operator switched off with the row chips. */
  const _hiddenKinds = new Set();
  /** @type {Map<string, object>} the last usable answer of each dataset, for the area last loaded */
  const _answers = new Map();
  /** @type {Map<string, object>} every loaded feature by id */
  const _features = new Map();
  /** How many of them each dataset gave. */
  const _taken = new Map();
  /** How many loaded features each kind has, for the legend. */
  const _kindCounts = new Map();
  /** @type {Map<string, {at: number, pending?: boolean, props?: object, time?: number|null}>} */
  const _details = new Map();
  /** @type {Map<string, object>} points the operator dropped, oldest first */
  const _probes = new Map();
  /** @type {Array<{feature: object, point: object, cull: Cesium.Cartesian3}>} */
  let _drawn = [];

  const canSelect = () => screenSpaceEventHandlerFactory && picking;
  const visibleFeatures = () =>
    _hiddenKinds.size
      ? [..._features.values()].filter(
          (feature) => !_hiddenKinds.has(feature.kind),
        )
      : [..._features.values()];

  function notifyRowControls() {
    try {
      _rowControlsListener?.();
    } catch {
      /* a panel listener must never break the layer */
    }
  }

  // ── Selection ────────────────────────────────────────────────────────────

  /** The feature as its card shows it: its record plus any live detail. */
  function withDetail(feature) {
    const detail = _details.get(feature.id);
    if (!detail?.props) return feature;
    return {
      ...feature,
      time: Number.isFinite(detail.time) ? detail.time : feature.time,
      props: { ...feature.props, ...detail.props },
    };
  }

  /** Give up the detail requests in flight, less those `keep` names. */
  function abortDetails(keep = () => false) {
    for (const [id, request] of _detailRequests) {
      if (keep(id)) continue;
      _detailRequests.delete(id);
      request.abort();
    }
  }

  /** What a dropped point's dot and label say: being read, read, or not. */
  function setProbeKind(point, kind, { redraw = point.kind !== kind } = {}) {
    point.kind = kind;
    if (!redraw || !_enabled || !_viewer) return;
    countKinds();
    render();
    notifyRowControls();
  }

  /**
   * Ask for a selected feature's live readings (a tide station's water level
   * and next tides) and redraw its card when they arrive.
   */
  function requestDetail(feature) {
    const detail = descriptor.detail;
    if (!detail) return;
    const cached = _details.get(feature.id);
    if (cached && (cached.pending || now() - cached.at < DETAIL_TTL_MS)) return;
    let params = null;
    try {
      params = detail.params(feature);
    } catch {
      params = null;
    }
    if (
      !params ||
      Object.values(params).some((value) => value == null || value === '')
    )
      return;
    // Selecting something else gives up the last card's request. A dropped
    // point keeps its own: its dot shows the reading, selected or not.
    abortDetails((id) => _probes.has(id));
    const request = new AbortController();
    _detailRequests.set(feature.id, request);
    if (_details.size >= MAX_DETAILS)
      _details.delete(_details.keys().next().value);
    _details.set(feature.id, { at: now(), pending: true });
    const asking = _probes.get(feature.id);
    if (asking) setProbeKind(asking, probe.pendingKind ?? asking.kind);
    source
      .getDataset(detail.dataset, { signal: request.signal, params })
      .then(
        (snapshot) => {
          const found = snapshot.features[0];
          _details.set(
            feature.id,
            found
              ? { at: now(), props: found.props, time: found.time }
              : { at: now() },
          );
          // A dropped point becomes its reading, so its dot and label show
          // the sea state there and not only its card.
          const dropped = _probes.get(feature.id);
          if (!dropped) return;
          if (found) {
            dropped.props = found.props;
            dropped.time = found.time ?? null;
          }
          setProbeKind(
            dropped,
            found && Object.hasOwn(descriptor.kinds, found.kind)
              ? found.kind
              : (probe.emptyKind ?? dropped.kind),
            { redraw: true },
          );
        },
        () => {
          const dropped = _probes.get(feature.id);
          // An aborted request was superseded, and a dropped point is asked
          // again when it is clicked; any other failure waits until the
          // detail would have expired anyway.
          if (request.signal.aborted || dropped) _details.delete(feature.id);
          else _details.set(feature.id, { at: now() });
          if (dropped && !request.signal.aborted)
            setProbeKind(
              dropped,
              probe.failedKind ?? probe.emptyKind ?? dropped.kind,
            );
        },
      )
      .finally(() => {
        if (_detailRequests.get(feature.id) === request)
          _detailRequests.delete(feature.id);
        if (_enabled && _selectedId === feature.id) publishSelectedCard();
      });
  }

  function buildCard(record) {
    const feature = withDetail(record);
    const style = featureKindStyle(descriptor, feature.kind);
    const kindLabel = t(style.label);
    // A warning named for its own kind (`Gale Warning` · Gale) says it once.
    const named =
      feature.name &&
      !feature.name.toLowerCase().startsWith(kindLabel.toLowerCase());
    const title = named
      ? `${feature.name} · ${kindLabel}`.slice(0, 80)
      : feature.name || kindLabel;
    const details = featureDetailLines(descriptor, feature, {
      t: seaLabel,
      formatNumber,
      formatRelativeTime,
      nowMs: now(),
    });
    if (_details.get(feature.id)?.pending)
      details.unshift(t('Loading live readings…'));
    if (feature.url && openExternal)
      details.push(t('Click card to open the source'));
    return {
      id: `sea-card:${layerId}:${feature.id}`,
      selected: true,
      // With or without a link, a click on the card is the card's: it must not
      // reach the sea behind it.
      interactive: true,
      ...(feature.url && openExternal
        ? {
            accessibilityLabel: t('Open {title} at its source', { title }),
          }
        : undefined),
      title,
      details,
      accent: style.color,
      priority: Number.MAX_SAFE_INTEGER,
      gapPx: 15,
      placement: 'above',
      // Someone asked for this card: it is readable wherever its marker is.
      slides: true,
      edgeFade: 'none',
      position: Cesium.Cartesian3.fromDegrees(feature.lon, feature.lat),
    };
  }

  function publishSelectedCard() {
    const feature = _selectedId ? _features.get(_selectedId) : null;
    if (!feature || _hiddenKinds.has(feature.kind)) {
      _selectedId = null;
      _selectedCardId = null;
      overlayHost.setEntries(selectedSourceId, [], CARD_HOST_OPTIONS);
      return;
    }
    const card = buildCard(feature);
    if (feature.url && openExternal) {
      const url = feature.url;
      card.activate = () => {
        openExternal(url);
        return true;
      };
    }
    _selectedCardId = card.id;
    overlayHost.setEntries(selectedSourceId, [card], CARD_HOST_OPTIONS);
  }

  function closeCard() {
    if (!_selectedId) return;
    _selectedId = null;
    publishSelectedCard();
  }

  function pickedFeatureId(picked) {
    const pickId = picking.resolvePickId(picked);
    if (typeof pickId !== 'string' || !pickId.startsWith(pickPrefix))
      return null;
    // Shape parts carry a `#n` suffix; every part selects its feature.
    const id = pickId.slice(pickPrefix.length).replace(/#\d+$/, '');
    return _features.has(id) ? id : null;
  }

  /**
   * Drop a point where the operator clicked and ask for its reading. Returns
   * false when the click missed the globe.
   */
  function dropProbe(windowPosition) {
    const cartesian = windowPosition
      ? _viewer.camera.pickEllipsoid(windowPosition, Cesium.Ellipsoid.WGS84)
      : null;
    if (!cartesian) return false;
    const where = Cesium.Cartographic.fromCartesian(cartesian);
    // Two decimals is about a kilometre: as fine as the models behind it.
    const lat = Math.round(Cesium.Math.toDegrees(where.latitude) * 100) / 100;
    const lon = Math.round(Cesium.Math.toDegrees(where.longitude) * 100) / 100;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
    const id = `probe:${lat},${lon}`;
    if (!_probes.has(id)) {
      const limit = Math.max(1, probe.max ?? 8);
      while (_probes.size >= limit) {
        const oldest = _probes.keys().next().value;
        _probes.delete(oldest);
        _features.delete(oldest);
        _details.delete(oldest);
        _detailRequests.get(oldest)?.abort();
      }
      const point = {
        id,
        kind: probe.pendingKind ?? 'other',
        name: `${Math.abs(lat).toFixed(2)}°${lat >= 0 ? 'N' : 'S'} ${Math.abs(lon).toFixed(2)}°${lon >= 0 ? 'E' : 'W'}`,
        lat,
        lon,
        time: null,
        props: {},
      };
      _probes.set(id, point);
      _features.set(id, point);
      _count = _features.size;
      _hint = '';
      countKinds();
      render();
      notifyRowControls();
    }
    _selectedId = id;
    requestDetail(_features.get(id));
    publishSelectedCard();
    return true;
  }

  function installClickHandler() {
    if (!canSelect() || _clickHandler || !_viewer) return;
    picking.registerPickOwner?.(layerId, (pickId) =>
      String(pickId).startsWith(pickPrefix),
    );
    _clickHandler = screenSpaceEventHandlerFactory(_viewer);
    _clickHandler.setInputAction((click) => {
      if (pointer && !pointer.isPointerFree()) return;
      // The topmost card or label takes the click, whatever it covers. This
      // layer answers for its own; another layer's is left to that layer.
      const hit = overlayHost.hitTest?.(click.position?.x, click.position?.y);
      if (hit) {
        const feature = _features.get(_selectedId);
        if (hit.entryId === _selectedCardId && feature?.url && openExternal)
          openExternal(feature.url);
        return;
      }
      const picked = _viewer.scene.pick(click.position);
      const id = picked ? pickedFeatureId(picked) : null;
      if (id) {
        _selectedId = id;
        requestDetail(_features.get(id));
        publishSelectedCard();
        return;
      }
      if (picked) {
        const pickId = picking.resolvePickId(picked);
        if (pickId && picking.isOwnedByOtherLayer(layerId, pickId)) {
          // One sea card at a time: another sea layer's takes this one's place.
          if (String(pickId).startsWith(PICK_PREFIX)) closeCard();
          return;
        }
      }
      if (probe && dropProbe(click.position)) return;
      closeCard();
    }, Cesium.ScreenSpaceEventType.LEFT_CLICK);
  }

  function removeClickHandler() {
    picking?.unregisterPickOwner?.(layerId);
    if (_clickHandler) {
      _clickHandler.destroy();
      _clickHandler = null;
    }
  }

  // ── Drawing ──────────────────────────────────────────────────────────────

  function ensureCollections() {
    if (!_viewer) return;
    if (!_points) {
      _points = new Cesium.PointPrimitiveCollection({
        blendOption: Cesium.BlendOption.TRANSLUCENT,
      });
      _points.show = _enabled;
      _viewer.scene.primitives.add(_points);
    }
    if (!_shapes) {
      _shapes = new Cesium.CustomDataSource(`sea-${layerId}`);
      _shapes.show = _enabled;
      _viewer.dataSources.add(_shapes);
    }
  }

  function releaseCollections(viewer = _viewer) {
    if (_points) {
      try {
        viewer?.scene?.primitives?.remove(_points);
      } catch {
        /* scene gone */
      }
      _points = null;
    }
    if (_shapes) {
      try {
        viewer?.dataSources?.remove(_shapes, true);
      } catch {
        /* collection gone */
      }
      _shapes = null;
    }
    _drawn = [];
  }

  function addShape(feature, style, color) {
    const parts = feature.geometry.paths || feature.geometry.rings;
    const closed = feature.geometry.type === 'areas';
    let part = 0;
    for (const ring of parts) {
      if (!Array.isArray(ring) || ring.length < 2) continue;
      const flat = [];
      for (const [lon, lat] of ring) flat.push(lon, lat);
      if (closed && ring.length > 2) flat.push(ring[0][0], ring[0][1]);
      _shapes.entities.add({
        id: `${pickPrefix}${feature.id}#${part}`,
        polyline: {
          positions: Cesium.Cartesian3.fromDegreesArray(flat),
          width: style.width ?? 2,
          material: color.withAlpha(style.alpha ?? 0.9),
          clampToGround: true,
          classificationType: _classification,
          arcType: Cesium.ArcType.GEODESIC,
        },
      });
      part += 1;
    }
  }

  const vertexCount = (feature) => {
    let total = 0;
    for (const part of feature.geometry.paths || feature.geometry.rings || [])
      total += part.length;
    return total;
  };

  /**
   * Which shaped features a view can afford to drape, or null when it can
   * afford them all. The longest are kept: they are what reads from afar.
   */
  function shapeBudget(features) {
    let parts = 0;
    const shaped = [];
    for (const feature of features) {
      if (!feature.geometry) continue;
      shaped.push(feature);
      parts += (feature.geometry.paths || feature.geometry.rings || []).length;
    }
    _trimmed = parts > MAX_SHAPE_PARTS;
    if (!_trimmed) return null;
    shaped.sort((a, b) => vertexCount(b) - vertexCount(a));
    const kept = new Set();
    let used = 0;
    for (const feature of shaped) {
      const count = (feature.geometry.paths || feature.geometry.rings).length;
      if (used + count > MAX_SHAPE_PARTS) continue;
      used += count;
      kept.add(feature.id);
    }
    return kept;
  }

  function render() {
    if (!_viewer) return;
    _rendered = false;
    ensureCollections();
    _points.removeAll();
    _shapes.entities.suspendEvents();
    _shapes.entities.removeAll();
    _drawn = [];
    const outline = Cesium.Color.BLACK.withAlpha(0.75);
    const colors = new Map();
    const shown = visibleFeatures();
    const drawable = shapeBudget(shown);
    for (const feature of shown) {
      const style = featureKindStyle(descriptor, feature.kind);
      let color = colors.get(style.color);
      if (!color) {
        color = Cesium.Color.fromCssColorString(style.color);
        colors.set(style.color, color);
      }
      const hasShape = Boolean(feature.geometry);
      if (hasShape && (!drawable || drawable.has(feature.id)))
        addShape(feature, style, color);
      // A shape keeps a small anchor dot so it can be found, picked and
      // labelled from far away; `anchor: false` in the style drops it.
      if (hasShape && style.anchor === false) continue;
      const point = _points.add({
        id: `${pickPrefix}${feature.id}`,
        position: Cesium.Cartesian3.fromDegrees(feature.lon, feature.lat),
        pixelSize: hasShape
          ? Math.max(4, (style.size ?? 8) - 3)
          : (style.size ?? 8),
        color: color.withAlpha(0.95),
        outlineColor: outline,
        outlineWidth: 1.5,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
        scaleByDistance: SCALE_BY_DISTANCE,
      });
      _drawn.push({
        feature,
        point,
        cull: Cesium.Cartesian3.fromDegrees(
          feature.lon,
          feature.lat,
          CULL_HEIGHT_M,
        ),
      });
    }
    _shapes.entities.resumeEvents();
    _lastCullCamera.x = Number.NaN;
    cullHorizon(true);
    _labelsDirty = true;
    publishLabels();
    if (_selectedId) publishSelectedCard();
    _rendered = true;
    _viewer.scene.requestRender?.();
  }

  /** Hide points on the far side of the globe: they draw without a depth test. */
  function cullHorizon(force = false) {
    if (!_viewer || !_points || !_drawn.length) return;
    const camera = _viewer.camera.positionWC;
    const at = now();
    if (!force) {
      if (at - _lastCullAt < CULL_INTERVAL_MS) return;
      if (Cesium.Cartesian3.equalsEpsilon(camera, _lastCullCamera, 0, 25))
        return;
    }
    _lastCullAt = at;
    Cesium.Cartesian3.clone(camera, _lastCullCamera);
    const occluder = new Cesium.EllipsoidalOccluder(
      Cesium.Ellipsoid.WGS84,
      camera,
    );
    for (const entry of _drawn)
      entry.point.show = occluder.isPointVisible(entry.cull);
  }

  function publishLabels() {
    if (!_enabled || !_viewer) return;
    _labelsDirty = false;
    const limit = descriptor.labelLimit ?? DEFAULT_LABEL_LIMIT;
    const maxAltitude =
      descriptor.labelMaxAltitudeM ?? DEFAULT_LABEL_MAX_ALTITUDE_M;
    if (limit <= 0 || cameraAltitude(_viewer) > maxAltitude) {
      overlayHost.setEntries(labelSourceId, [], {
        cohortLimit: 1,
        collisionCapacity: 1,
        moving: false,
      });
      return;
    }
    const bounds = viewBounds(_viewer);
    const candidates = [];
    for (const feature of visibleFeatures()) {
      if (!boundsContain(bounds, feature.lat, feature.lon)) continue;
      const title = featureLabel(descriptor, feature);
      if (!title) continue;
      candidates.push({ feature, title });
    }
    candidates.sort(
      (a, b) =>
        featurePriority(descriptor, b.feature) -
          featurePriority(descriptor, a.feature) ||
        a.feature.id.localeCompare(b.feature.id),
    );
    const entries = candidates.slice(0, limit).map(({ feature, title }) => ({
      id: `sea:${layerId}:${feature.id}`,
      position: Cesium.Cartesian3.fromDegrees(feature.lon, feature.lat),
      variant: 'label',
      title: title.slice(0, 60),
      accent: featureKindStyle(descriptor, feature.kind).color,
      priority: featurePriority(descriptor, feature),
      collisionGroup: 'ambient-label',
      paintLane: 'ambient-label',
      interactive: false,
      edgeFade: 'keyhole',
      horizonCull: true,
      terrainOcclusion: false,
      gapPx: 12,
      verticalOnly: true,
      placement: 'above',
    }));
    overlayHost.setEntries(labelSourceId, entries, {
      cohortLimit: Math.max(1, limit),
      collisionCapacity: Math.max(1, Math.ceil(limit / 2)),
      moving: false,
    });
  }

  function countKinds() {
    _kindCounts.clear();
    for (const feature of _features.values())
      _kindCounts.set(feature.kind, (_kindCounts.get(feature.kind) || 0) + 1);
  }

  function clearOverlays() {
    abortDetails();
    _selectedId = null;
    _selectedCardId = null;
    overlayHost.clearSource(labelSourceId);
    overlayHost.setVisible(labelSourceId, false);
    overlayHost.clearSource(selectedSourceId);
    overlayHost.setVisible?.(selectedSourceId, false);
  }

  // ── Camera ───────────────────────────────────────────────────────────────

  function onCameraSettled() {
    if (!_enabled) return;
    _labelsDirty = true;
    cullHorizon(true);
    publishLabels();
    if (!viewScoped) return;
    const asked = _request ? _request.key : _queryKey;
    if (queryKeyForView() !== asked) reload();
  }

  function watchCamera() {
    if (!_viewer) return;
    if (!_removePreRender)
      _removePreRender = _viewer.scene.preRender.addEventListener(() => {
        if (_enabled) cullHorizon(false);
      });
    if (!_removeMoveEnd)
      _removeMoveEnd = _viewer.camera.moveEnd.addEventListener(() => {
        clearTimeout(_settleTimer);
        _settleTimer = setTimeout(onCameraSettled, VIEW_SETTLE_MS);
      });
  }

  function unwatchCamera() {
    clearTimeout(_settleTimer);
    _settleTimer = null;
    _removePreRender?.();
    _removePreRender = null;
    _removeMoveEnd?.();
    _removeMoveEnd = null;
  }

  function classificationForScene() {
    const globe = _viewer?.scene?.globe;
    if (!globe) return Cesium.ClassificationType.BOTH;
    return globe.show === false
      ? Cesium.ClassificationType.CESIUM_3D_TILE
      : Cesium.ClassificationType.TERRAIN;
  }

  function applyClassification() {
    const next = classificationForScene();
    if (next === _classification) return;
    _classification = next;
    if (!_shapes) return;
    for (const entity of _shapes.entities.values)
      if (entity.polyline) entity.polyline.classificationType = next;
    _viewer?.scene?.requestRender?.();
  }

  // ── Loading ──────────────────────────────────────────────────────────────

  /** The query a view-scoped layer would make now, or null when it has none. */
  function viewQuery() {
    if (!viewScoped || !_viewer) return null;
    if (cameraAltitude(_viewer) > descriptor.view.maxAltitudeM) return null;
    return viewQueryBox(viewBounds(_viewer), descriptor.view);
  }

  function queryKeyForView() {
    const box = viewQuery();
    return box ? box.join(',') : null;
  }

  /** Every dataset's answer or error. Rejects only when the load is given up. */
  function load(params, signal) {
    return Promise.all(
      datasets.map(async (dataset) => {
        try {
          return {
            dataset,
            snapshot: await source.getDataset(dataset, { signal, params }),
          };
        } catch (error) {
          if (signal.aborted) throw error;
          return { dataset, error };
        }
      }),
    );
  }

  const errorText = (error) => String(error?.message || error).slice(0, 160);

  /**
   * What to show of a dataset: its new answer, or, when that failed, the last
   * one it gave for this area, marked as the old copy it is.
   */
  function usableAnswer({ dataset, snapshot, error }) {
    if (snapshot?.ok || snapshot?.stale) {
      _answers.set(dataset, snapshot);
      return snapshot;
    }
    const held = _answers.get(dataset);
    // Switched off at the server, or already an old copy there and now given
    // up as too old: not something to go on showing here.
    if (!held || (snapshot && (snapshot.error === 'disabled' || held.stale))) {
      _answers.delete(dataset);
      return snapshot ?? null;
    }
    return {
      ...held,
      ok: false,
      stale: true,
      error: snapshot ? snapshot.error : errorText(error),
    };
  }

  /**
   * What tells one set of answers from another: the area and each answer's
   * date. Null when an answer has no date to go by.
   */
  function signatureOf(key, answers) {
    const parts = [key];
    for (const { snapshot } of answers) {
      const usable = Boolean(snapshot?.ok || snapshot?.stale);
      if (usable && !Number.isFinite(snapshot.fetchedAt)) return null;
      parts.push(usable ? snapshot.fetchedAt : 'none');
    }
    return parts.join('|');
  }

  /** Replace the loaded features with those of `answers`, in their order. */
  function takeFeatures(answers) {
    _signature = null;
    _features.clear();
    _taken.clear();
    const earlier = merge ? createPointIndex(merge.radiusKm) : null;
    for (const { dataset, snapshot } of answers) {
      let added = 0;
      const droppable = Boolean(earlier && merge.drop.includes(dataset));
      const kept = [];
      for (const feature of snapshot?.features ?? []) {
        if (!Object.hasOwn(descriptor.kinds, feature.kind)) {
          if (!descriptor.kinds.other) continue;
          feature.kind = 'other';
        }
        if (_features.has(feature.id)) continue;
        if (droppable && !feature.geometry && earlier.has(feature)) continue;
        // Which feed it came from, for the card's source line.
        if (descriptor.sourceNames) feature.dataset = dataset;
        _features.set(feature.id, feature);
        if (earlier && !feature.geometry) kept.push(feature);
        added += 1;
      }
      // Added after the pass, so a source never thins its own points.
      if (earlier) for (const feature of kept) earlier.add(feature);
      _taken.set(dataset, added);
    }
    // Dropped points are the operator's, so a refresh keeps them.
    for (const point of _probes.values()) _features.set(point.id, point);
  }

  /**
   * A dataset's name in the source list: its own where one publisher has
   * several, else its publisher's, which reads the same in every language.
   */
  const datasetName = (dataset) =>
    descriptor.datasetNames?.[dataset] ??
    descriptor.sourceNames?.[dataset] ??
    (datasets.length === 1 ? descriptor.source : undefined);

  const sourceState = ({ dataset, snapshot, error }) =>
    snapshot
      ? {
          id: dataset,
          label: snapshot.label,
          ok: snapshot.ok,
          stale: snapshot.stale,
          ...(snapshot.partial ? { partial: true } : {}),
          count: _taken.get(dataset) ?? 0,
          fetchedAt: snapshot.fetchedAt,
          error: snapshot.ok ? null : snapshot.error,
          attribution: snapshot.attribution,
        }
      : {
          id: dataset,
          label: datasetName(dataset) ?? dataset,
          ok: false,
          stale: false,
          count: 0,
          error: errorText(error),
        };

  /** What the server left out of a view it had more for than one answer takes. */
  function cutShort(answers) {
    const cut = viewScoped
      ? answers.filter(({ snapshot }) => snapshot?.meta?.truncated === true)
      : [];
    if (!cut.length) return null;
    return cut.some(({ snapshot }) =>
      snapshot.features.some((feature) => feature.geometry?.type === 'lines'),
    )
      ? 'lines'
      : 'points';
  }

  /** Everything the row shows, to tell whether it needs repainting. */
  const rowState = () =>
    JSON.stringify([_hint, _cut, _trimmed, _lastError, _lastUpdate, _sources]);

  /** Show a finished load and plan the next one. Returns the update's result. */
  function show(key, results, quiet) {
    if (key !== _queryKey) {
      _answers.clear();
      _shortLoads = 0;
    }
    _queryKey = key;
    const before = rowState();
    const answers = results.map((result) => ({
      ...result,
      snapshot: usableAnswer(result),
    }));
    const signature = signatureOf(key, answers);
    const unchanged =
      _rendered && signature !== null && signature === _signature;
    if (!unchanged) takeFeatures(answers);
    const usable = answers
      .map(({ snapshot }) => snapshot)
      .filter((snapshot) => snapshot?.ok || snapshot?.stale);
    _sources = answers.map(sourceState);
    const failed = _sources.filter(
      (entry) => !entry.ok && entry.error !== 'disabled',
    );
    _lastError =
      !usable.length && failed.length
        ? failed[0].error || msg('Sea data source unavailable')
        : null;
    _stale = usable.length > 0 && usable.every((snapshot) => !snapshot.ok);
    _partial =
      !_stale &&
      !_lastError &&
      (failed.length > 0 || _sources.some((entry) => entry.partial));
    _cut = cutShort(answers);
    _hint = probe && !_probes.size ? (probe.hint ?? '') : '';
    _count = _lastError ? 0 : _features.size;
    if (_stale) {
      const dates = usable
        .map((snapshot) => snapshot.fetchedAt)
        .filter(Number.isFinite);
      _lastUpdate = dates.length ? Math.max(...dates) : now();
    } else if (!_lastError && !(quiet && unchanged)) _lastUpdate = now();
    if (unchanged) {
      // The same answers are already on the globe; a card tells their age.
      if (_selectedId) publishSelectedCard();
    } else {
      countKinds();
      render();
      _signature = signature;
    }
    if (!unchanged || rowState() !== before) notifyRowControls();
    const missing = planNextLoad(results, quiet);
    // A layer whose sources are down stays on and asks again. Only one that
    // would be refused every time is turned down.
    return !_lastError || missing;
  }

  /** The view is too wide to load anything for: say so and show nothing. */
  function showZoomInHint() {
    _queryKey = null;
    _signature = null;
    _answers.clear();
    _features.clear();
    _taken.clear();
    _shortLoads = 0;
    _hint = ZOOM_IN_HINT;
    _cut = null;
    _sources = [];
    _count = 0;
    _stale = false;
    _partial = false;
    _lastError = null;
    _lastUpdate = now();
    countKinds();
    render();
    notifyRowControls();
  }

  function loadLater(wait, start) {
    clearTimeout(_retryTimer);
    _retryTimer = setTimeout(() => {
      _retryTimer = null;
      start();
    }, wait);
    // Node only: a waiting load does not keep a process alive.
    _retryTimer?.unref?.();
  }

  /**
   * Load again for what is still to come: a newer answer the server is
   * fetching, soon and without a word in the row; a dataset that failed or
   * lacks some of its sources, after longer each time or when it says.
   * @returns {boolean} whether something is missing that may yet come
   */
  function planNextLoad(results, quiet) {
    const missing = results.filter(({ snapshot, error }) =>
      snapshot
        ? snapshot.partial || (!snapshot.ok && snapshot.error !== 'disabled')
        : error?.retryable !== false,
    );
    const newerComing = results.some(({ snapshot }) => snapshot?.refreshing);
    if (!missing.length) _shortLoads = 0;
    else if (!quiet || !_shortLoads) _shortLoads += 1;
    if (!newerComing) _newerAnswerAsks = 0;
    if (newerComing && _newerAnswerAsks < MAX_NEWER_ANSWER_ASKS) {
      _newerAnswerAsks += 1;
      loadLater(NEWER_ANSWER_MS, () => void startUpdate({ quiet: true }));
    } else if (missing.length) {
      const told = missing
        .map(({ error }) => error?.retryAfterMs)
        .filter((wait) => wait > 0);
      const wait = told.length
        ? Math.max(...told)
        : RETRY_MS * 2 ** (_shortLoads - 1);
      loadLater(Math.min(Math.max(wait, RETRY_MIN_MS), RETRY_MAX_MS), reload);
    }
    return missing.length > 0;
  }

  /** Stop loading and forget what was loaded. */
  function stopLoading() {
    _request?.controller.abort();
    _request = null;
    _newest = null;
    clearTimeout(_retryTimer);
    _retryTimer = null;
    _shortLoads = 0;
    _newerAnswerAsks = 0;
    _queryKey = null;
    _answers.clear();
    _taken.clear();
    _signature = null;
    _rendered = false;
    _cut = null;
  }

  function startUpdate(options) {
    const run = runUpdate(options);
    _newest = run;
    return run;
  }

  /**
   * Load again on the layer's own account. After a failure the manager runs
   * the update, so the error it noted clears along with the layer's.
   */
  function reload() {
    const before = _newest;
    if (_lastError && !_request) void _manager?.refreshLayer?.(layerId);
    if (_newest === before) void layer.update();
  }

  async function runUpdate({ quiet = false } = {}) {
    _request?.controller.abort();
    clearTimeout(_retryTimer);
    _retryTimer = null;
    if (!quiet) _newerAnswerAsks = 0;
    const key = viewScoped ? queryKeyForView() : WHOLE_WORLD;
    const request = { key, controller: new AbortController() };
    _request = request;
    // An update overtaken by a newer one ends as that one does; a layer
    // switched off meanwhile has no result.
    const overtaken = () => (_enabled ? (_newest ?? false) : false);
    try {
      if (key === null) {
        showZoomInHint();
        return true;
      }
      if (_hint === ZOOM_IN_HINT) {
        _hint = '';
        notifyRowControls();
      }
      const results = await load(
        viewScoped ? { bbox: key } : null,
        request.controller.signal,
      );
      if (_request !== request) return overtaken();
      return show(key, results, quiet);
    } catch (error) {
      if (_request !== request) return overtaken();
      console.warn(`[Data:${layerId}] Fetch error:`, error);
      _lastError = error?.message || msg('Sea data source unavailable');
      _stale = false;
      return false;
    } finally {
      if (_request === request) _request = null;
    }
  }

  const layer = {
    id: layerId,
    name: descriptor.name,
    icon: descriptor.icon,
    source: descriptor.source,
    updateInterval: descriptor.updateInterval ?? 15 * 60_000,

    init(viewer) {
      if (_viewer) throw new Error(`${layerId} layer is already initialized`);
      _viewer = viewer;
      _classification = classificationForScene();
      overlayHost.setVisible(labelSourceId, false);
    },

    enable() {
      _enabled = true;
      ensureCollections();
      if (_points) _points.show = true;
      if (_shapes) _shapes.show = true;
      overlayHost.setVisible(labelSourceId, true);
      overlayHost.setVisible?.(selectedSourceId, true);
      applyClassification();
      installClickHandler();
      watchCamera();
    },

    disable() {
      _enabled = false;
      stopLoading();
      removeClickHandler();
      unwatchCamera();
      clearOverlays();
      // Dropped, not hidden: a hidden data source is still walked every frame.
      releaseCollections();
      _features.clear();
      _probes.clear();
      _kindCounts.clear();
      _details.clear();
      _trimmed = false;
      _count = 0;
    },

    async update() {
      return _enabled && _viewer ? startUpdate() : false;
    },

    destroy(viewer = _viewer) {
      _enabled = false;
      stopLoading();
      removeClickHandler();
      unwatchCamera();
      clearOverlays();
      releaseCollections(viewer);
      _mapStackUnsubscribe?.();
      _mapStackUnsubscribe = null;
      _features.clear();
      _probes.clear();
      _kindCounts.clear();
      _details.clear();
      _viewer = null;
      _manager = null;
      _count = 0;
      _lastUpdate = null;
      _lastError = null;
      _stale = false;
      _partial = false;
      _sources = [];
      _rowControlsListener = null;
    },

    /** The manager, whose own error a reload has to clear (see reload). */
    attachDataManager(manager) {
      _manager = manager;
    },

    /** Follow the active map source: seabed lines drape on whichever surface shows. */
    attachMapStackController(controller) {
      if (typeof controller?.subscribe !== 'function' || _mapStackUnsubscribe)
        return;
      _mapStackUnsubscribe = controller.subscribe(() => applyClassification());
    },

    /** Show or hide kinds: `{kinds: [...]}` lists the kinds left visible. */
    setParams({ kinds } = {}) {
      if (!Array.isArray(kinds)) return;
      const shown = new Set(kinds.filter((kind) => kindIds.includes(kind)));
      _hiddenKinds.clear();
      for (const kind of kindIds) if (!shown.has(kind)) _hiddenKinds.add(kind);
      if (_enabled && _viewer) render();
      notifyRowControls();
    },

    getParams() {
      return { kinds: kindIds.filter((kind) => !_hiddenKinds.has(kind)) };
    },

    setRowControlsListener(listener) {
      _rowControlsListener = typeof listener === 'function' ? listener : null;
    },

    /** The features now drawn, for panels and tools. */
    getFeatures() {
      return _enabled ? visibleFeatures() : [];
    },

    /** Snapshot features as plain JSON-safe objects for the analyst query engine. */
    getAnalystRecords(maxCount = 2000) {
      if (!_enabled) return [];
      const limit = Number.isFinite(maxCount)
        ? Math.max(1, Math.floor(maxCount))
        : 2000;
      const result = [];
      for (const feature of visibleFeatures()) {
        if (result.length >= limit) break;
        result.push(mapMarineAnalystRecord(descriptor, feature));
      }
      return result;
    },

    getRowControls() {
      const counts = _kindCounts;
      const shownKinds = kindIds.filter((kind) => !_hiddenKinds.has(kind));
      const chips =
        kindIds.length > 1 && descriptor.kindChips !== false
          ? kindIds.map((kind) => {
              const active = !_hiddenKinds.has(kind);
              return {
                id: kind,
                label: t(descriptor.kinds[kind].label),
                active,
                params: {
                  kinds: active
                    ? shownKinds.filter((id) => id !== kind)
                    : [...shownKinds, kind],
                },
              };
            })
          : [];
      const credits = [
        ...new Set(_sources.map((entry) => entry.attribution).filter(Boolean)),
      ];
      return {
        chips,
        legend: kindIds.map((kind, index) => ({
          label: t(descriptor.kinds[kind].label),
          color: descriptor.kinds[kind].color,
          count: counts.get(kind) || 0,
          ...(index === 0 && descriptor.blurb
            ? { blurb: t(descriptor.blurb) }
            : {}),
        })),
        info: _hint
          ? t(_hint)
          : _trimmed || _cut === 'lines'
            ? t('Showing the longest lines in view. Zoom in for the rest.')
            : _cut
              ? t('Showing part of what is in view. Zoom in for the rest.')
              : credits.join(' · '),
        infoTitle: _sources
          .map((entry) => {
            const name = datasetName(entry.id);
            const given = entry.ok
              ? formatNumber(entry.count)
              : entry.stale
                ? t('stale')
                : t('unavailable');
            return `${name ? translateKnown(name) : entry.label}: ${given}${
              entry.partial ? ` · ${t('partial')}` : ''
            }`;
          })
          .join('\n'),
      };
    },

    getStats() {
      return {
        count: _count,
        lastUpdate: _lastUpdate,
        error: _lastError,
        stale: _stale,
        partial: _partial,
        sources: _sources,
      };
    },
  };
  return layer;
}
