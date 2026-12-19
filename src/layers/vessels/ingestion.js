import { AIS_FIRST_CONNECT_LABEL } from './recordPolicy.js';
import { viewAreaMovedEnough } from './viewArea.js';

// A portable export (package.json): no i18n here. The text stays English data
// and the layer panel shows it translated.
const msg = (text) => text;

/** Bounds on when a server may have the layer ask again ahead of its poll. */
const ASK_AGAIN_MIN_MS = 1_000;
const ASK_AGAIN_MAX_MS = 60_000;

/** Own source requests and classified feed state through explicit operations. */
export function createIngestion({
  feed,
  readSource,
  readViewer,
  readArea = () => null,
  getRowLimit,
  readCount,
  applyRows,
  classifySnapshot,
  isDefinitiveTransportFailure,
  isGraceEligibleTransport,
  markUnavailable,
  settleFirstConnect,
  now,
  setSourceLabel,
  setTimer = (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimer = (timer) => clearTimeout(timer),
  // The page knows whether it is on screen; this module runs without one too.
  isHidden = () => false,
}) {
  async function loadLivePositions(viewer) {
    if (!viewer || feed.loading) return;
    // Whatever was due next is superseded by this request.
    cancelAskAgain();
    feed.loading = true;
    feed.loadingLabel = feed.loaded ? 'refreshing...' : 'loading...';
    const requestController = new AbortController();
    const requestSessionId = feed.sessionId;
    feed.abort = requestController;

    try {
      // Combine the layer's teardown-abort with a hard timeout so a hung upstream
      // can't wedge the poll indefinitely (parity with the track fetch + flights).
      const signal =
        typeof AbortSignal.any === 'function'
          ? AbortSignal.any([
              requestController.signal,
              AbortSignal.timeout(10000),
            ])
          : requestController.signal;
      // Ask for the vessels in view; a wide view asks for every vessel.
      const area = readArea(viewer);
      feed.lastArea = area;
      const snapshot = await readSource().getSnapshot(
        { maxRows: getRowLimit(), ...(area ? { area } : {}) },
        { signal },
      );
      if (!ownsAisRequest(requestController, requestSessionId)) return;
      setSourceLabel(snapshot.source);
      // Map observations into the existing display store; source fields stop here.
      applyAisFeedSnapshot(viewer, {
        rows: snapshot.records.map(vesselDisplayRow),
        observedAtMs: snapshot.observedAtMs,
        freshness: snapshot.freshness,
        complete: snapshot.complete,
        rawRowCount: snapshot.rawRowCount,
        reason: snapshot.reason,
        status: snapshot.transportStatus,
        lastMessageAt: snapshot.lastMessageAt,
        nextAttemptAt: snapshot.nextAttemptAt,
        refreshing: snapshot.stale,
        newestPositionAt:
          snapshot.observedAtMs == null
            ? null
            : new Date(snapshot.observedAtMs).toISOString(),
        silentForMs: snapshot.silentForMs,
        reconnectAttempt: snapshot.reconnectAttempt,
      });
      scheduleAskAgain(viewer, snapshot.askAgainMs);
    } catch (error) {
      if (
        ownsAisRequest(requestController, requestSessionId) &&
        error?.name !== 'AbortError'
      ) {
        markUnavailable(error?.message || msg('AIS live load failed'));
        console.warn('[Data:ais-live-vessels]', feed.error, error);
      }
    } finally {
      if (
        feed.abort === requestController &&
        feed.sessionId === requestSessionId
      ) {
        feed.loading = false;
        feed.loadingLabel =
          feed.firstConnectPhase === 'loading' ? AIS_FIRST_CONNECT_LABEL : '';
        feed.abort = null;
        if (feed.movedWhileLoading) {
          feed.movedWhileLoading = false;
          void refreshIfMoved(viewer);
        }
      }
    }
  }

  /**
   * Ask again ahead of the next regular poll, when the server said more
   * vessels are on their way: the area just moved to, or the rest of the
   * world just after a start. A hidden page waits for its regular poll.
   */
  function scheduleAskAgain(viewer, afterMs) {
    if (!Number.isFinite(afterMs) || afterMs <= 0 || !feed.enabled) return;
    feed.askAgainTimer = setTimer(
      () => {
        feed.askAgainTimer = null;
        if (feed.enabled && !isHidden())
          void loadLivePositions(viewer || readViewer());
      },
      Math.min(Math.max(afterMs, ASK_AGAIN_MIN_MS), ASK_AGAIN_MAX_MS),
    );
  }

  function cancelAskAgain() {
    if (feed.askAgainTimer === null) return;
    clearTimer(feed.askAgainTimer);
    feed.askAgainTimer = null;
  }

  /** The layer is going off: nothing more is due from this session. */
  function forgetNextRequest() {
    cancelAskAgain();
    feed.movedWhileLoading = false;
  }

  /** True while a request still owns this enabled layer lifecycle. */

  function ownsAisRequest(controller, sessionId) {
    return (
      feed.enabled &&
      feed.sessionId === sessionId &&
      feed.abort === controller &&
      !controller.signal.aborted
    );
  }

  /** Apply a classified snapshot while preserving warm state on zero accepted rows. */

  function applyAisFeedSnapshot(viewer, payload) {
    const snapshot = classifySnapshot(payload);
    feed.loaded = true;
    feed.loadingLabel = '';
    feed.transportStatus = snapshot.transportStatus;
    feed.nextAttemptAt = Number(payload?.nextAttemptAt) || null;
    feed.lastMessageAt = snapshot.lastMessageAt;
    feed.rawRowCount = snapshot.rawRowCount;
    feed.acceptedRowCount = snapshot.acceptedRowCount;
    feed.partial = payload?.complete === false;

    if (snapshot.acceptedRowCount === 0 && !snapshot.emptyCoverage) {
      feed.count = readCount();
      feed.stale = feed.count > 0 || Boolean(payload?.refreshing);
      if (isDefinitiveTransportFailure(snapshot.transportStatus)) {
        markUnavailable(snapshot.error);
        return { reconciled: false, ...snapshot };
      }
      if (
        feed.firstConnectPhase === 'loading' &&
        isGraceEligibleTransport(snapshot.transportStatus)
      ) {
        feed.error = null;
        feed.loadingLabel = AIS_FIRST_CONNECT_LABEL;
        return { reconciled: false, ...snapshot };
      }
      if (feed.firstConnectPhase === 'loading') {
        markUnavailable(snapshot.error);
        return { reconciled: false, ...snapshot };
      }
      feed.error = snapshot.error;
      return { reconciled: false, ...snapshot };
    }

    settleFirstConnect('ready');
    applyRows(viewer, snapshot.acceptedRows, {
      complete: payload?.complete !== false,
    });
    feed.count = readCount();
    feed.stale =
      Boolean(payload?.refreshing) ||
      payload?.freshness === 'stale' ||
      snapshot.transportStatus === 'stale' ||
      payload?.freshness === 'unknown';
    feed.newestPositionAt = payload?.newestPositionAt || null;
    // Not unconditionally null: a degraded feed keeps its reason even though the
    // cached vessels are still drawable, so the chip cannot go quiet on an
    // outage the user is still looking at.
    feed.error = snapshot.error || payload?.reason || null;
    feed.lastUpdate = Object.hasOwn(payload, 'observedAtMs')
      ? payload.observedAtMs
      : now();
    return { reconciled: true, ...snapshot };
  }

  function vesselDisplayRow(record) {
    return {
      mmsi: record.id,
      reference: record.reference,
      lat: record.latitude,
      lon: record.longitude,
      name: record.name,
      imo: record.imo,
      type: record.type,
      destination: record.destination,
      speed: record.speedMps == null ? null : record.speedMps / 0.514444,
      course: record.courseDeg,
      heading: record.headingDeg,
      last_position_epoch:
        record.observedAtMs == null ? null : record.observedAtMs / 1000,
      last_position_UTC:
        record.observedAtMs == null
          ? ''
          : new Date(record.observedAtMs).toISOString(),
      callsign: record.callsign ?? '',
      nav_status: record.navStatus ?? null,
      length: record.lengthM ?? null,
      beam: record.beamM ?? null,
      draught: record.draughtM ?? null,
      eta: record.eta ?? '',
      ais_class: record.aisClass ?? '',
      source: record.feed ?? '',
    };
  }
  /** Ask again when the view moved away from the last area asked for. */
  function refreshIfMoved(viewer) {
    if (!feed.enabled) return Promise.resolve();
    if (feed.loading) {
      // The answer on its way is for the old view: look again once it lands.
      feed.movedWhileLoading = true;
      return Promise.resolve();
    }
    const active = viewer || readViewer();
    if (!viewAreaMovedEnough(feed.lastArea ?? null, readArea(active)))
      return Promise.resolve();
    return loadLivePositions(active);
  }

  const methods = {
    update(viewer) {
      if (!feed.enabled) return Promise.resolve();
      return loadLivePositions(viewer || readViewer());
    },
  };

  return {
    loadLivePositions,
    refreshIfMoved,
    forgetNextRequest,
    ownsAisRequest,
    applyAisFeedSnapshot,
    vesselDisplayRow,
    methods,
  };
}

/** Construct request admission and first-position status for one vessel layer. */
export function createVesselFeed() {
  return {
    enabled: false,
    loading: false,
    loaded: false,
    stale: false,
    partial: false,
    error: null,
    loadingLabel: '',
    lastUpdate: null,
    count: 0,
    newestPositionAt: null,
    transportStatus: null,
    nextAttemptAt: null,
    lastMessageAt: null,
    rawRowCount: 0,
    acceptedRowCount: 0,
    sessionId: 0,
    firstConnectPhase: 'idle',
    firstConnectStartedAt: null,
    firstConnectDeadline: null,
    firstConnectTimer: null,
    abort: null,
    /** The area last asked for, null for every vessel. */
    lastArea: null,
    /** The camera came to rest while a request was out. */
    movedWhileLoading: false,
    /** Pending early request the server asked for, if any. */
    askAgainTimer: null,
    /** Stops listening for camera moves. */
    removeViewListener: null,
  };
}
