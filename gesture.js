(function () {
  "use strict";

  const DEFAULT_WS_URL = "ws://127.0.0.1:8765";
  const LANE_COUNT = 5;
  const LANE_WIDTH = 1 / LANE_COUNT;
  const LANE_BOUNDARY_MARGIN = 0.03;

  // Separate pinch close and open thresholds (normalized by palm size)
  const PINCH_CLOSE_THRESHOLD = 0.32;
  const PINCH_OPEN_THRESHOLD = 0.48;

  // Right wrist vertical range mapped to tone brightness (y=0 top -> bright, y=1 bottom -> warm)
  const WRIST_Y_BRIGHT = 0.2;
  const WRIST_Y_WARM = 0.85;
  const NEUTRAL_BRIGHTNESS = 0.5;
  const GESTURE_SOURCE_ID = "gesture";
  const DEFAULT_STALE_TIMEOUT_MS = 450;

  function resolveUrlConfig() {
    try {
      const params = new URLSearchParams(window.location.search);
      const override = params.get("ws");
      if (override && /^wss?:\/\//i.test(override)) {
        return { url: override, explicit: true };
      }
    } catch (_err) {
      // Ignore URL parsing issues.
    }
    return { url: DEFAULT_WS_URL, explicit: false };
  }

  const initialUrlConfig = resolveUrlConfig();
  let wsUrl = initialUrlConfig.url;
  let explicitWsUrl = initialUrlConfig.explicit;
  let socket = null;
  let trackingEnabled = false;
  let trackingBackend = "none"; // "none" | "python" | "browser"
  let connectionState = "off"; // "off" | "connecting" | "connected" | "stale" | "disconnected"
  let selectedLane = null;
  let pinchActive = false;
  let playingLane = null;
  let brightness = NEUTRAL_BRIGHTNESS;
  let requireOpenHand = true;
  let dataStale = false;
  let staleTimeoutMs = DEFAULT_STALE_TIMEOUT_MS;
  let staleTimer = null;
  let reconnectTimer = null;
  let connectProbeTimer = null;

  const stateListeners = new Set();
  const frameListeners = new Set();

  function notifyFrame(frame) {
    frameListeners.forEach((fn) => {
      try {
        fn(frame, getState());
      } catch (_err) {
        // Keep gesture loop resilient.
      }
    });
  }

  function clamp01(value) {
    return Math.max(0, Math.min(1, Number(value)));
  }

  function mapWristYToBrightness(wristY) {
    const y = clamp01(wristY);
    return clamp01((WRIST_Y_WARM - y) / (WRIST_Y_WARM - WRIST_Y_BRIGHT));
  }

  /**
   * Hysteresis pinch state transition using separate close and open thresholds.
   */
  function updatePinchState(pinchDistance, currentlyPinched) {
    if (typeof pinchDistance !== "number" || !Number.isFinite(pinchDistance)) {
      return false;
    }
    if (!currentlyPinched && pinchDistance <= PINCH_CLOSE_THRESHOLD) {
      return true;
    }
    if (currentlyPinched && pinchDistance >= PINCH_OPEN_THRESHOLD) {
      return false;
    }
    return currentlyPinched;
  }

  /**
   * Map a normalized horizontal finger position [0..1] to lane index [0..4]
   * with a boundary margin (hysteresis) so holding near an edge will not flicker.
   */
  function mapXToLane(x, currentLane, margin) {
    const clampedX = clamp01(x);
    const edgeMargin = typeof margin === "number" ? margin : LANE_BOUNDARY_MARGIN;

    if (
      typeof currentLane === "number" &&
      currentLane >= 0 &&
      currentLane < LANE_COUNT
    ) {
      const low = currentLane * LANE_WIDTH;
      const high = (currentLane + 1) * LANE_WIDTH;
      if (clampedX >= low - edgeMargin && clampedX <= high + edgeMargin) {
        return currentLane;
      }
    }

    const rawIndex = Math.floor(clampedX * LANE_COUNT);
    return Math.max(0, Math.min(LANE_COUNT - 1, rawIndex));
  }

  function getState() {
    return {
      url: wsUrl,
      trackingEnabled,
      trackingBackend,
      connectionState,
      selectedLane,
      pinchActive,
      playingLane,
      brightness,
      requireOpenHand,
      dataStale
    };
  }

  function notify() {
    const snapshot = getState();
    stateListeners.forEach((fn) => {
      try {
        fn(snapshot);
      } catch (_err) {
        // Keep gesture loop resilient to listener exceptions.
      }
    });
  }

  function setSelectedLane(nextLane) {
    if (selectedLane === nextLane) return;
    selectedLane = nextLane;
    if (window.Habi && typeof window.Habi.setSelectedLane === "function") {
      window.Habi.setSelectedLane(selectedLane);
    }
  }

  function applyBrightness(nextBrightness) {
    const clamped = clamp01(nextBrightness);
    brightness = clamped;
    if (window.HabiAudio && typeof window.HabiAudio.setBrightness === "function") {
      window.HabiAudio.setBrightness(clamped);
    }
  }

  function releaseGestureNote() {
    if (playingLane === null) return;
    const laneToStop = playingLane;
    playingLane = null;
    if (window.Habi && typeof window.Habi.stopLaneNote === "function") {
      window.Habi.stopLaneNote(laneToStop, GESTURE_SOURCE_ID);
    }
  }

  function syncGestureNote() {
    if (!pinchActive || selectedLane === null) {
      releaseGestureNote();
      return;
    }

    if (playingLane === selectedLane) {
      return;
    }

    if (playingLane !== null) {
      releaseGestureNote();
    }

    playingLane = selectedLane;
    if (window.Habi && typeof window.Habi.startLaneNote === "function") {
      window.Habi.startLaneNote(playingLane, GESTURE_SOURCE_ID);
    }
  }

  function clearReconnectTimer() {
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function clearStaleTimer() {
    if (staleTimer !== null) {
      window.clearTimeout(staleTimer);
      staleTimer = null;
    }
  }

  function handleTrackingInterruption(options) {
    const clearSelection = Boolean(options && options.clearSelection);
    const markStale = Boolean(options && options.markStale);

    pinchActive = false;
    requireOpenHand = true;
    releaseGestureNote();
    applyBrightness(NEUTRAL_BRIGHTNESS);

    if (clearSelection) {
      setSelectedLane(null);
    }

    if (markStale) {
      dataStale = true;
      if (trackingEnabled && connectionState === "connected") {
        connectionState = "stale";
      }
    }
    notifyFrame(null);
  }

  function armStaleWatchdog() {
    clearStaleTimer();
    if (!trackingEnabled) return;
    staleTimer = window.setTimeout(() => {
      staleTimer = null;
      if (!trackingEnabled) return;
      handleTrackingInterruption({ clearSelection: true, markStale: true });
      notify();
    }, staleTimeoutMs);
  }

  function processFrame(frame) {
    if (!frame || typeof frame !== "object") return;

    if (dataStale) {
      dataStale = false;
      if (
        trackingEnabled &&
        (trackingBackend === "browser" || (socket && socket.readyState === WebSocket.OPEN))
      ) {
        connectionState = "connected";
      }
    }
    armStaleWatchdog();

    const left = frame.left;
    const right = frame.right;
    const leftVisible = Boolean(
      left &&
      left.visible &&
      left.index_tip &&
      typeof left.index_tip.x === "number"
    );
    const rightVisible = Boolean(
      right &&
      right.visible &&
      typeof right.pinch_distance === "number"
    );

    if (leftVisible) {
      const nextLane = mapXToLane(left.index_tip.x, selectedLane);
      setSelectedLane(nextLane);
    } else {
      setSelectedLane(null);
    }

    // If either hand disappears, immediately release the gesture note and
    // require an open right hand before accepting a new pinch on return.
    if (!leftVisible || !rightVisible) {
      pinchActive = false;
      requireOpenHand = true;
      releaseGestureNote();
      applyBrightness(NEUTRAL_BRIGHTNESS);
      if (!leftVisible) {
        setSelectedLane(null);
      }
      notifyFrame(frame);
      notify();
      return;
    }

    if (right.wrist && typeof right.wrist.y === "number") {
      applyBrightness(mapWristYToBrightness(right.wrist.y));
    }

    if (requireOpenHand) {
      if (right.pinch_distance >= PINCH_OPEN_THRESHOLD) {
        requireOpenHand = false;
      }
      pinchActive = false;
    } else {
      pinchActive = updatePinchState(right.pinch_distance, pinchActive);
    }

    syncGestureNote();
    notifyFrame(frame);
    notify();
  }

  function scheduleReconnect() {
    clearReconnectTimer();
    if (!trackingEnabled) return;
    reconnectTimer = window.setTimeout(() => {
      reconnectTimer = null;
      if (trackingEnabled) {
        openSocket();
      }
    }, 1500);
  }

  function clearConnectProbeTimer() {
    if (connectProbeTimer !== null) {
      window.clearTimeout(connectProbeTimer);
      connectProbeTimer = null;
    }
  }

  function stopBrowserTracker() {
    if (window.HabiBrowserTracker && window.HabiBrowserTracker.isRunning()) {
      window.HabiBrowserTracker.stop();
    }
    if (trackingBackend === "browser") {
      trackingBackend = "none";
    }
  }

  async function startBrowserFallback() {
    if (!trackingEnabled) return false;
    if (!window.HabiBrowserTracker || !window.HabiBrowserTracker.isSupported()) {
      return false;
    }

    closeSocket();
    trackingBackend = "browser";
    connectionState = "connecting";
    requireOpenHand = true;
    dataStale = false;
    notify();

    try {
      const started = await window.HabiBrowserTracker.start({
        onFrame: (frame) => {
          if (!trackingEnabled || trackingBackend !== "browser") return;
          if (connectionState !== "connected") {
            connectionState = "connected";
          }
          processFrame(frame);
        }
      });
      if (started && trackingEnabled && trackingBackend === "browser") {
        connectionState = "connected";
        notify();
        return true;
      }
      return false;
    } catch (_err) {
      trackingBackend = "none";
      if (trackingEnabled) {
        connectionState = "disconnected";
        notify();
        scheduleReconnect();
      }
      return false;
    }
  }

  function closeSocket() {
    clearReconnectTimer();
    clearStaleTimer();
    clearConnectProbeTimer();
    if (!socket) return;
    const oldSocket = socket;
    socket = null;
    oldSocket.onopen = null;
    oldSocket.onmessage = null;
    oldSocket.onerror = null;
    oldSocket.onclose = null;
    try {
      oldSocket.close();
    } catch (_err) {
      // Ignore close errors.
    }
  }

  function openSocket(options) {
    const allowBrowserFallback = Boolean(options && options.allowBrowserFallback);
    closeSocket();
    stopBrowserTracker();
    dataStale = false;
    requireOpenHand = true;
    trackingBackend = "python";
    connectionState = "connecting";
    notify();

    let ws;
    try {
      ws = new WebSocket(wsUrl);
    } catch (_err) {
      trackingBackend = "none";
      if (allowBrowserFallback) {
        startBrowserFallback();
        return;
      }
      connectionState = "disconnected";
      notify();
      scheduleReconnect();
      return;
    }

    socket = ws;
    let opened = false;

    if (allowBrowserFallback) {
      connectProbeTimer = window.setTimeout(() => {
        connectProbeTimer = null;
        if (!opened && trackingEnabled && socket === ws) {
          startBrowserFallback();
        }
      }, 750);
    }

    ws.onopen = () => {
      if (socket !== ws || !trackingEnabled) return;
      opened = true;
      clearConnectProbeTimer();
      trackingBackend = "python";
      dataStale = false;
      requireOpenHand = true;
      connectionState = "connected";
      notify();
    };

    ws.onmessage = (event) => {
      if (socket !== ws || !trackingEnabled) return;
      let payload;
      try {
        payload = JSON.parse(event.data);
      } catch (_err) {
        return;
      }
      processFrame(payload);
    };

    ws.onerror = () => {
      // onclose handles status transition and fallback/retry cleanly.
    };

    ws.onclose = () => {
      const wasCurrent = socket === ws;
      if (wasCurrent) {
        socket = null;
      }
      clearConnectProbeTimer();
      clearStaleTimer();
      dataStale = false;

      if (!opened && allowBrowserFallback && trackingEnabled && wasCurrent) {
        startBrowserFallback();
        return;
      }

      trackingBackend = "none";
      handleTrackingInterruption({ clearSelection: true, markStale: false });
      if (trackingEnabled) {
        connectionState = "disconnected";
        notify();
        scheduleReconnect();
      } else {
        connectionState = "off";
        notify();
      }
    };
  }

  function startTracking() {
    if (trackingEnabled) return;
    if (window.Habi && typeof window.Habi.releaseLocalCamera === "function") {
      window.Habi.releaseLocalCamera();
    }
    trackingEnabled = true;
    openSocket({ allowBrowserFallback: !explicitWsUrl });
  }

  function stopTracking() {
    trackingEnabled = false;
    closeSocket();
    stopBrowserTracker();
    trackingBackend = "none";
    dataStale = false;
    handleTrackingInterruption({ clearSelection: true, markStale: false });
    connectionState = "off";
    notify();
  }

  function toggleTracking() {
    if (trackingEnabled) {
      stopTracking();
    } else {
      startTracking();
    }
  }

  function setStaleTimeoutMs(ms) {
    const numeric = Number(ms);
    if (!Number.isFinite(numeric) || numeric < 50) return staleTimeoutMs;
    staleTimeoutMs = numeric;
    return staleTimeoutMs;
  }

  function setUrl(nextUrl) {
    if (typeof nextUrl !== "string" || !/^wss?:\/\//i.test(nextUrl)) return false;
    wsUrl = nextUrl;
    explicitWsUrl = true;
    if (trackingEnabled) {
      openSocket({ allowBrowserFallback: false });
    } else {
      notify();
    }
    return true;
  }

  function onStateChange(listener) {
    stateListeners.add(listener);
    return () => stateListeners.delete(listener);
  }

  function onFrame(listener) {
    frameListeners.add(listener);
    return () => frameListeners.delete(listener);
  }

  window.HabiGesture = {
    DEFAULT_WS_URL,
    DEFAULT_STALE_TIMEOUT_MS,
    LANE_BOUNDARY_MARGIN,
    PINCH_CLOSE_THRESHOLD,
    PINCH_OPEN_THRESHOLD,
    mapXToLane,
    mapWristYToBrightness,
    updatePinchState,
    getState,
    setUrl,
    setStaleTimeoutMs,
    startTracking,
    stopTracking,
    toggleTracking,
    releaseGestureNote,
    processFrame,
    onStateChange,
    onFrame
  };
})();
