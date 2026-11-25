(function () {
  "use strict";

  const DEFAULT_WS_URL = "ws://127.0.0.1:8765";
  const LANE_COUNT = 5;
  const LANE_WIDTH = 1 / LANE_COUNT;
  const LANE_BOUNDARY_MARGIN = 0.03;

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
  let reconnectTimer = null;

  const stateListeners = new Set();

  function clamp01(value) {
    return Math.max(0, Math.min(1, Number(value)));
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
      selectedLane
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

  function clearReconnectTimer() {
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function processFrame(frame) {
    if (!frame || typeof frame !== "object") return;

    const left = frame.left;
    if (
      left &&
      left.visible &&
      left.index_tip &&
      typeof left.index_tip.x === "number"
    ) {
      const nextLane = mapXToLane(left.index_tip.x, selectedLane);
      setSelectedLane(nextLane);
    } else {
      setSelectedLane(null);
    }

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
    mapXToLane,
    getState,
    setUrl,
    startTracking,
    stopTracking,
    toggleTracking,
    processFrame,
    onStateChange
  };
})();
