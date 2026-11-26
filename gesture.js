(function () {
  "use strict";

  const DEFAULT_WS_URL = "ws://127.0.0.1:8765";
  const DEFAULT_STALE_TIMEOUT_MS = 650;

  function resolveUrlConfig() {
    try {
      const params = new URLSearchParams(window.location.search);
      const override = params.get("ws");
      if (override && /^wss?:\/\//i.test(override)) {
        return { url: override, explicit: true };
      }
    } catch (_err) {
      // Ignore query parsing errors.
    }
    return { url: DEFAULT_WS_URL, explicit: false };
  }

  const initialUrlConfig = resolveUrlConfig();
  let wsUrl = initialUrlConfig.url;
  let explicitWsUrl = initialUrlConfig.explicit;

  let socket = null;
  let trackingEnabled = false;
  let trackingBackend = "none"; // "none" | "browser" | "python"
  let connectionState = "off"; // "off" | "connecting" | "connected" | "error"
  let lastError = null;
  let staleTimer = null;
  let connectProbeTimer = null;

  let musicalKey = "A";
  let activeDegree = null;
  let activeQuality = "major";
  let activeVoicing = "root";
  let activeOctave = "high";
  let activeChordLabel = "--";
  let manualOverrideActive = false;

  let degreeSmoother = null;
  let qualitySmoother = null;
  let voicingSmoother = null;
  let octaveSmoother = null;

  const stateListeners = new Set();
  const frameListeners = new Set();

  function ensureSmoothers() {
    if (degreeSmoother || !window.HabiChordGestures) return;
    degreeSmoother = window.HabiChordGestures.createSmoother(2);
    qualitySmoother = window.HabiChordGestures.createSmoother(3);
    voicingSmoother = window.HabiChordGestures.createSmoother(2);
    octaveSmoother = window.HabiChordGestures.createSmoother(3);
    qualitySmoother.reset("major");
    voicingSmoother.reset("root");
    octaveSmoother.reset("high");
  }

  function getState() {
    return {
      url: wsUrl,
      trackingEnabled,
      trackingBackend,
      connectionState,
      lastError,
      key: musicalKey,
      degree: activeDegree,
      quality: activeQuality,
      voicing: activeVoicing,
      octave: activeOctave,
      chordLabel: activeChordLabel,
      manualOverrideActive
    };
  }

  function notifyState() {
    const snap = getState();
    stateListeners.forEach((fn) => {
      try {
        fn(snap);
      } catch (_err) {
        // Ignore listener errors.
      }
    });
  }

  function notifyFrame(frame) {
    const snap = getState();
    frameListeners.forEach((fn) => {
      try {
        fn(frame, snap);
      } catch (_err) {
        // Ignore listener errors.
      }
    });
  }

  function syncAudioFromState() {
    if (!window.HabiAudio) return;
    if (activeDegree === null) {
      activeChordLabel = "--";
      window.HabiAudio.stopChord();
      return;
    }

    const spec = window.HabiAudio.buildChordSpec({
      key: musicalKey,
      degree: activeDegree,
      quality: activeQuality,
      voicing: activeVoicing,
      octave: activeOctave
    });
    activeChordLabel = spec.label;
    window.HabiAudio.playChord(spec);
  }

  function clearTimers() {
    if (staleTimer !== null) {
      window.clearTimeout(staleTimer);
      staleTimer = null;
    }
    if (connectProbeTimer !== null) {
      window.clearTimeout(connectProbeTimer);
      connectProbeTimer = null;
    }
  }

  function armStaleTimer() {
    if (staleTimer !== null) {
      window.clearTimeout(staleTimer);
    }
    if (!trackingEnabled) return;
    staleTimer = window.setTimeout(() => {
      staleTimer = null;
      if (!manualOverrideActive) {
        activeDegree = null;
        if (degreeSmoother) degreeSmoother.reset(null);
        syncAudioFromState();
      }
      notifyFrame(null);
      notifyState();
    }, DEFAULT_STALE_TIMEOUT_MS);
  }

  function processFrame(frame) {
    if (!frame || typeof frame !== "object") return;
    ensureSmoothers();
    armStaleTimer();

    const left = frame.left;
    const right = frame.right;
    const leftVisible = Boolean(left && left.visible && Array.isArray(left.landmarks));
    const rightVisible = Boolean(right && right.visible && Array.isArray(right.landmarks));

    if (rightVisible && window.HabiChordGestures) {
      const rClass = window.HabiChordGestures.classifyRightHand(right.landmarks);
      if (rClass) {
        if (rClass.voicing) {
          activeVoicing = voicingSmoother.update(rClass.voicing) || activeVoicing;
        }
        if (rClass.octave) {
          activeOctave = octaveSmoother.update(rClass.octave) || activeOctave;
        }
      }
    }

    if (!manualOverrideActive) {
      if (leftVisible && window.HabiChordGestures) {
        const lClass = window.HabiChordGestures.classifyLeftHand(left.landmarks, activeQuality);
        if (lClass) {
          activeDegree = degreeSmoother.update(lClass.degree);
          activeQuality = qualitySmoother.update(lClass.quality) || activeQuality;
        }
      } else {
        activeDegree = degreeSmoother ? degreeSmoother.update(null) : null;
      }
      syncAudioFromState();
    }

    notifyFrame(frame);
    notifyState();
  }

  function closeSocket() {
    clearTimers();
    if (!socket) return;
    const old = socket;
    socket = null;
    old.onopen = null;
    old.onmessage = null;
    old.onerror = null;
    old.onclose = null;
    try {
      old.close();
    } catch (_err) {
      // Ignore close errors.
    }
  }

  function stopBrowserTracker() {
    if (window.HabiBrowserTracker && window.HabiBrowserTracker.isRunning()) {
      window.HabiBrowserTracker.stop();
    }
  }

  async function startBrowserTracking() {
    if (!trackingEnabled) return false;
    closeSocket();
    trackingBackend = "browser";
    connectionState = "connecting";
    lastError = null;
    notifyState();

    if (!window.HabiBrowserTracker || !window.HabiBrowserTracker.isSupported()) {
      trackingBackend = "none";
      connectionState = "error";
      lastError = "Camera API unavailable on this URL. Open over http://localhost:8000.";
      notifyState();
      return false;
    }

    try {
      const ok = await window.HabiBrowserTracker.start({
        onFrame: (frame) => {
          if (!trackingEnabled || trackingBackend !== "browser") return;
          if (connectionState !== "connected") {
            connectionState = "connected";
          }
          processFrame(frame);
        }
      });
      if (ok && trackingEnabled && trackingBackend === "browser") {
        connectionState = "connected";
        lastError = null;
        notifyState();
        return true;
      }
      return false;
    } catch (err) {
      trackingBackend = "none";
      connectionState = "error";
      lastError = err && err.message ? err.message : "Could not access webcam.";
      notifyState();
      return false;
    }
  }

  function openPythonSocket(allowBrowserFallback) {
    closeSocket();
    stopBrowserTracker();
    trackingBackend = "python";
    connectionState = "connecting";
    lastError = null;
    notifyState();

    let ws;
    try {
      ws = new WebSocket(wsUrl);
    } catch (_err) {
      if (allowBrowserFallback) {
        startBrowserTracking();
      } else {
        trackingBackend = "none";
        connectionState = "error";
        lastError = "Could not connect to Python tracker.";
        notifyState();
      }
      return;
    }

    socket = ws;
    let opened = false;

    if (allowBrowserFallback) {
      connectProbeTimer = window.setTimeout(() => {
        connectProbeTimer = null;
        if (!opened && trackingEnabled && socket === ws) {
          startBrowserTracking();
        }
      }, 650);
    }

    ws.onopen = () => {
      if (socket !== ws || !trackingEnabled) return;
      opened = true;
      if (connectProbeTimer !== null) {
        window.clearTimeout(connectProbeTimer);
        connectProbeTimer = null;
      }
      trackingBackend = "python";
      connectionState = "connected";
      lastError = null;
      notifyState();
    };

    ws.onmessage = (event) => {
      if (socket !== ws || !trackingEnabled) return;
      try {
        processFrame(JSON.parse(event.data));
      } catch (_err) {
        // Ignore malformed JSON frames.
      }
    };

    ws.onerror = () => {
      // Handled in onclose.
    };

    ws.onclose = () => {
      const wasCurrent = socket === ws;
      if (wasCurrent) {
        socket = null;
      }
      clearTimers();

      if (!opened && allowBrowserFallback && trackingEnabled && wasCurrent) {
        startBrowserTracking();
        return;
      }

      if (!manualOverrideActive) {
        activeDegree = null;
        syncAudioFromState();
      }
      trackingBackend = "none";
      connectionState = trackingEnabled ? "error" : "off";
      notifyFrame(null);
      notifyState();
    };
  }

  function startTracking() {
    if (trackingEnabled && connectionState === "connected") return;
    trackingEnabled = true;
    ensureSmoothers();
    if (explicitWsUrl) {
      openPythonSocket(false);
    } else {
      // Start browser camera + MediaPipe directly for instant fullscreen experience;
      // pass ?ws=ws://127.0.0.1:8765 to connect to the Python WebSocket backend instead.
      startBrowserTracking();
    }
  }

  function stopTracking() {
    trackingEnabled = false;
    closeSocket();
    stopBrowserTracker();
    trackingBackend = "none";
    connectionState = "off";
    if (!manualOverrideActive) {
      activeDegree = null;
      syncAudioFromState();
    }
    notifyFrame(null);
    notifyState();
  }

  function setKey(nextKey) {
    musicalKey = nextKey || "A";
    syncAudioFromState();
    notifyState();
  }

  function setQuality(nextQuality) {
    activeQuality = nextQuality === "minor" ? "minor" : "major";
    if (qualitySmoother) qualitySmoother.reset(activeQuality);
    syncAudioFromState();
    notifyState();
  }

  function setVoicing(nextVoicing) {
    if (!["root", "first", "maj7", "dom7"].includes(nextVoicing)) return;
    activeVoicing = nextVoicing;
    if (voicingSmoother) voicingSmoother.reset(activeVoicing);
    syncAudioFromState();
    notifyState();
  }

  function setOctave(nextOctave) {
    activeOctave = nextOctave === "low" ? "low" : "high";
    if (octaveSmoother) octaveSmoother.reset(activeOctave);
    syncAudioFromState();
    notifyState();
  }

  function setManualDegree(degree) {
    if (degree === null || degree === undefined) {
      manualOverrideActive = false;
      activeDegree = null;
    } else {
      manualOverrideActive = true;
      activeDegree = Math.max(0, Math.min(6, Number(degree)));
    }
    syncAudioFromState();
    notifyState();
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
    getState,
    startTracking,
    stopTracking,
    processFrame,
    setKey,
    setQuality,
    setVoicing,
    setOctave,
    setManualDegree,
    onStateChange,
    onFrame
  };
})();
