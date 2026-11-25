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

  function resolveInitialUrl() {
    try {
      const params = new URLSearchParams(window.location.search);
      const override = params.get("ws");
      if (override && /^wss?:\/\//i.test(override)) {
        return override;
      }
    } catch (_err) {
      // Ignore URL parsing issues.
    }
    return DEFAULT_WS_URL;
  }

  let wsUrl = resolveInitialUrl();
  let socket = null;
  let trackingEnabled = false;
  let connectionState = "off"; // "off" | "connecting" | "connected" | "disconnected"
  let selectedLane = null;
  let pinchActive = false;
  let playingLane = null;
  let brightness = NEUTRAL_BRIGHTNESS;
  let reconnectTimer = null;

  const stateListeners = new Set();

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
      connectionState,
      selectedLane,
      pinchActive,
      playingLane,
      brightness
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

  function processFrame(frame) {
    if (!frame || typeof frame !== "object") return;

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

    if (rightVisible) {
      if (right.wrist && typeof right.wrist.y === "number") {
        applyBrightness(mapWristYToBrightness(right.wrist.y));
      }
      pinchActive = updatePinchState(right.pinch_distance, pinchActive);
    } else {
      pinchActive = false;
      applyBrightness(NEUTRAL_BRIGHTNESS);
    }

    syncGestureNote();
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

  function closeSocket() {
    clearReconnectTimer();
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

  function openSocket() {
    closeSocket();
    connectionState = "connecting";
    notify();

    let ws;
    try {
      ws = new WebSocket(wsUrl);
    } catch (_err) {
      connectionState = "disconnected";
      notify();
      scheduleReconnect();
      return;
    }

    socket = ws;

    ws.onopen = () => {
      if (socket !== ws || !trackingEnabled) return;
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
      // onclose handles status transition and retry cleanly.
    };

    ws.onclose = () => {
      if (socket === ws) {
        socket = null;
      }
      pinchActive = false;
      releaseGestureNote();
      applyBrightness(NEUTRAL_BRIGHTNESS);
      setSelectedLane(null);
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
    trackingEnabled = true;
    openSocket();
  }

  function stopTracking() {
    trackingEnabled = false;
    closeSocket();
    pinchActive = false;
    releaseGestureNote();
    applyBrightness(NEUTRAL_BRIGHTNESS);
    setSelectedLane(null);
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

  function setUrl(nextUrl) {
    if (typeof nextUrl !== "string" || !/^wss?:\/\//i.test(nextUrl)) return false;
    wsUrl = nextUrl;
    if (trackingEnabled) {
      openSocket();
    } else {
      notify();
    }
    return true;
  }

  function onStateChange(listener) {
    stateListeners.add(listener);
    return () => stateListeners.delete(listener);
  }

  window.HabiGesture = {
    DEFAULT_WS_URL,
    LANE_BOUNDARY_MARGIN,
    PINCH_CLOSE_THRESHOLD,
    PINCH_OPEN_THRESHOLD,
    mapXToLane,
    mapWristYToBrightness,
    updatePinchState,
    getState,
    setUrl,
    startTracking,
    stopTracking,
    toggleTracking,
    releaseGestureNote,
    processFrame,
    onStateChange
  };
})();
