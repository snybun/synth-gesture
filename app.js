(function () {
  "use strict";

  const LANES = [
    { index: 0, note: "C", label: "C4", frequency: 261.63, key: "A", className: "lane--c" },
    { index: 1, note: "D", label: "D4", frequency: 293.66, key: "S", className: "lane--d" },
    { index: 2, note: "E", label: "E4", frequency: 329.63, key: "D", className: "lane--e" },
    { index: 3, note: "G", label: "G4", frequency: 392.0, key: "F", className: "lane--g" },
    { index: 4, note: "A", label: "A4", frequency: 440.0, key: "G", className: "lane--a" }
  ];

  const KEY_TO_LANE = {
    KeyA: 0,
    KeyS: 1,
    KeyD: 2,
    KeyF: 3,
    KeyG: 4,
    A: 0,
    S: 1,
    D: 2,
    F: 3,
    G: 4
  };

  const laneHoldSources = LANES.map(() => new Set());
  const activePointers = new Map();
  const activeKeys = new Set();

  const threadProgress = LANES.map(() => 0);
  const THREAD_GROW_SECONDS = 1.25;
  const THREAD_RETRACT_SECONDS = 0.24;
  let threadAnimationId = null;
  let lastThreadFrameTime = 0;

  function getLaneElements() {
    return Array.from(document.querySelectorAll("#loom-lanes .lane"));
  }

  function applyThreadVisual(laneEl, progress) {
    if (!laneEl) return;
    const clamped = Math.max(0, Math.min(1, progress));
    laneEl.style.setProperty("--thread-progress", clamped.toFixed(4));
    laneEl.style.setProperty("--thread-opacity", clamped > 0.005 ? "1" : "0");
    laneEl.dataset.threadProgress = clamped.toFixed(3);
  }

  function stepThreadAnimation(timestamp) {
    if (!lastThreadFrameTime) {
      lastThreadFrameTime = timestamp;
    }
    const dt = Math.min(0.1, Math.max(0.001, (timestamp - lastThreadFrameTime) / 1000));
    lastThreadFrameTime = timestamp;

    const laneElements = getLaneElements();
    let keepAnimating = false;

    for (let i = 0; i < LANES.length; i += 1) {
      const isPlaying = laneHoldSources[i].size > 0;
      if (isPlaying) {
        const next = Math.min(1, threadProgress[i] + dt / THREAD_GROW_SECONDS);
        threadProgress[i] = Math.max(next, 0.08);
        if (threadProgress[i] < 1) {
          keepAnimating = true;
        }
      } else if (threadProgress[i] > 0) {
        threadProgress[i] = Math.max(0, threadProgress[i] - dt / THREAD_RETRACT_SECONDS);
        if (threadProgress[i] > 0) {
          keepAnimating = true;
        }
      }
      applyThreadVisual(laneElements[i], threadProgress[i]);
    }

    if (keepAnimating) {
      threadAnimationId = window.requestAnimationFrame(stepThreadAnimation);
    } else {
      threadAnimationId = null;
      lastThreadFrameTime = 0;
    }
  }

  function ensureThreadAnimation() {
    if (threadAnimationId !== null) return;
    lastThreadFrameTime = 0;
    threadAnimationId = window.requestAnimationFrame(stepThreadAnimation);
  }

  function updateLaneVisual(index) {
    const laneEl = getLaneElements()[index];
    if (!laneEl) return;
    const isPlaying = laneHoldSources[index].size > 0;
    laneEl.classList.toggle("is-active", isPlaying);
    if (isPlaying && threadProgress[index] < 0.08) {
      threadProgress[index] = 0.08;
      applyThreadVisual(laneEl, threadProgress[index]);
    }
    ensureThreadAnimation();
  }

  let selectedLaneIndex = null;

  function setSelectedLane(index) {
    const normalized =
      typeof index === "number" && index >= 0 && index < LANES.length ? index : null;
    selectedLaneIndex = normalized;
    const laneElements = getLaneElements();
    laneElements.forEach((el, idx) => {
      const isSelected = normalized === idx;
      el.classList.toggle("is-selected", isSelected);
      el.dataset.selected = isSelected ? "true" : "false";
    });
  }

  function getSelectedLane() {
    return selectedLaneIndex;
  }

  function setActiveLane(index) {
    const laneElements = getLaneElements();
    laneElements.forEach((el, idx) => {
      el.classList.toggle("is-active", idx === index);
    });
  }

  function clearActiveLane() {
    getLaneElements().forEach((el) => {
      el.classList.remove("is-active");
    });
  }

  function startLaneNote(laneIndex, sourceId) {
    if (laneIndex < 0 || laneIndex >= LANES.length) return false;
    const voiceId = `${sourceId}:lane:${laneIndex}`;
    const sources = laneHoldSources[laneIndex];
    if (sources.has(voiceId)) return false;

    sources.add(voiceId);
    updateLaneVisual(laneIndex);

    if (window.HabiAudio) {
      window.HabiAudio.startNote(laneIndex, voiceId);
    }
    if (window.HabiLooper && typeof window.HabiLooper.onNoteStart === "function") {
      window.HabiLooper.onNoteStart(laneIndex, sourceId);
    }
    return true;
  }

  function stopLaneNote(laneIndex, sourceId) {
    if (laneIndex < 0 || laneIndex >= LANES.length) return false;
    const voiceId = `${sourceId}:lane:${laneIndex}`;
    const sources = laneHoldSources[laneIndex];
    if (!sources.has(voiceId)) return false;

    sources.delete(voiceId);
    updateLaneVisual(laneIndex);

    if (window.HabiAudio) {
      window.HabiAudio.stopNote(voiceId);
    }
    if (window.HabiLooper && typeof window.HabiLooper.onNoteStop === "function") {
      window.HabiLooper.onNoteStop(laneIndex, sourceId);
    }
    return true;
  }

  function stopAllNotes() {
    activePointers.clear();
    activeKeys.clear();
    if (window.HabiGesture && typeof window.HabiGesture.releaseGestureNote === "function") {
      window.HabiGesture.releaseGestureNote();
    }
    laneHoldSources.forEach((sources, idx) => {
      sources.clear();
      updateLaneVisual(idx);
    });
    if (window.HabiLooper && typeof window.HabiLooper.closeAllOpenNotes === "function") {
      window.HabiLooper.closeAllOpenNotes();
    }
    if (window.HabiAudio) {
      window.HabiAudio.stopAll();
    }
  }

  function isEditableTarget(target) {
    if (!target || !(target instanceof Element)) return false;
    const tag = target.tagName;
    if (tag === "INPUT") {
      const nonTextTypes = ["range", "button", "checkbox", "radio", "submit", "reset"];
      return !nonTextTypes.includes((target.getAttribute("type") || "").toLowerCase());
    }
    return tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
  }

  function resolveLaneFromKeyEvent(event) {
    if (event.code && KEY_TO_LANE[event.code] !== undefined) {
      return KEY_TO_LANE[event.code];
    }
    if (event.key) {
      const upper = event.key.toUpperCase();
      if (KEY_TO_LANE[upper] !== undefined) {
        return KEY_TO_LANE[upper];
      }
    }
    return -1;
  }

  function initKeyboardControls() {
    window.addEventListener("keydown", (event) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableTarget(event.target)) return;

      const laneIndex = resolveLaneFromKeyEvent(event);
      if (laneIndex === -1) return;

      if (event.repeat || activeKeys.has(laneIndex)) {
        return;
      }

      activeKeys.add(laneIndex);
      startLaneNote(laneIndex, "key");
    });

    window.addEventListener("keyup", (event) => {
      const laneIndex = resolveLaneFromKeyEvent(event);
      if (laneIndex === -1) return;
      if (!activeKeys.has(laneIndex)) return;

      activeKeys.delete(laneIndex);
      stopLaneNote(laneIndex, "key");
    });

    window.addEventListener("blur", () => {
      stopAllNotes();
    });

    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        stopAllNotes();
      }
    });
  }

  function updateSoundButtonUI() {
    const button = document.getElementById("sound-toggle");
    if (!button || !window.HabiAudio) return;
    const enabled = window.HabiAudio.isEnabled();
    button.classList.toggle("is-enabled", enabled);
    button.setAttribute("aria-pressed", enabled ? "true" : "false");
    const label = button.querySelector(".sound-label");
    if (label) {
      label.textContent = enabled ? "Sound On" : "Enable Sound";
    }
  }

  function initSoundButton() {
    const button = document.getElementById("sound-toggle");
    if (!button || !window.HabiAudio) return;

    button.addEventListener("click", async () => {
      await window.HabiAudio.enable();
      updateSoundButtonUI();
    });

    window.HabiAudio.onStateChange(() => {
      updateSoundButtonUI();
    });
    updateSoundButtonUI();
  }

  function initLanePointerControls() {
    const laneElements = getLaneElements();

    function releasePointer(pointerId) {
      const laneIndex = activePointers.get(pointerId);
      if (laneIndex === undefined) return;
      activePointers.delete(pointerId);
      stopLaneNote(laneIndex, `pointer:${pointerId}`);
    }

    laneElements.forEach((laneEl, laneIndex) => {
      laneEl.addEventListener("pointerdown", (event) => {
        if (event.button !== undefined && event.button !== 0 && event.pointerType === "mouse") {
          return;
        }
        event.preventDefault();
        if (activePointers.has(event.pointerId)) {
          releasePointer(event.pointerId);
        }
        activePointers.set(event.pointerId, laneIndex);
        try {
          laneEl.setPointerCapture(event.pointerId);
        } catch (_err) {
          // Synthetic events may not have an active pointer to capture.
        }
        startLaneNote(laneIndex, `pointer:${event.pointerId}`);
      });

      laneEl.addEventListener("pointerup", (event) => {
        releasePointer(event.pointerId);
      });

      laneEl.addEventListener("pointercancel", (event) => {
        releasePointer(event.pointerId);
      });

      laneEl.addEventListener("lostpointercapture", (event) => {
        releasePointer(event.pointerId);
      });
    });

    window.addEventListener("pointerup", (event) => {
      releasePointer(event.pointerId);
    });

    window.addEventListener("pointercancel", (event) => {
      releasePointer(event.pointerId);
    });
  }

  function initLoom() {
    const container = document.getElementById("loom-lanes");
    if (!container) return;

    const existingLanes = getLaneElements();
    if (existingLanes.length === LANES.length) {
      existingLanes.forEach((el, idx) => {
        const lane = LANES[idx];
        el.dataset.laneIndex = String(lane.index);
        el.dataset.note = lane.note;
        el.dataset.key = lane.key;
      });
    }
  }

  function getGuideElements() {
    return {
      toggle: document.getElementById("guide-toggle"),
      panel: document.getElementById("guide-panel"),
      close: document.getElementById("guide-close"),
      handGuides: document.getElementById("hand-guides")
    };
  }

  function isGuideOpen() {
    const { panel } = getGuideElements();
    return Boolean(panel && !panel.hidden);
  }

  function openGuide() {
    const { toggle, panel, handGuides } = getGuideElements();
    if (!toggle || !panel) return;
    panel.hidden = false;
    if (handGuides) {
      handGuides.hidden = false;
    }
    toggle.setAttribute("aria-expanded", "true");
  }

  function closeGuide(options) {
    const { toggle, panel, handGuides } = getGuideElements();
    if (!toggle || !panel) return;
    const shouldRestoreFocus = Boolean(options && options.restoreFocus);
    panel.hidden = true;
    if (handGuides) {
      handGuides.hidden = true;
    }
    toggle.setAttribute("aria-expanded", "false");
    if (shouldRestoreFocus) {
      toggle.focus();
    }
  }

  function toggleGuide() {
    if (isGuideOpen()) {
      closeGuide();
    } else {
      openGuide();
    }
  }

  function initGuide() {
    const { toggle, panel, close } = getGuideElements();
    if (!toggle || !panel) return;

    toggle.addEventListener("click", () => {
      toggleGuide();
    });

    if (close) {
      close.addEventListener("click", () => {
        closeGuide({ restoreFocus: true });
      });
    }

    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && isGuideOpen()) {
        event.preventDefault();
        closeGuide({ restoreFocus: true });
      }
    });
  }

  function updateSoundControlsUI() {
    if (!window.HabiAudio) return;

    const currentPreset = window.HabiAudio.getPreset();
    document.querySelectorAll(".preset-button").forEach((btn) => {
      const selected = btn.dataset.preset === currentPreset;
      btn.classList.toggle("is-selected", selected);
      btn.setAttribute("aria-pressed", selected ? "true" : "false");
    });

    const muteBtn = document.getElementById("mute-toggle");
    const slider = document.getElementById("volume-slider");
    const valueEl = document.getElementById("volume-value");
    const muted = window.HabiAudio.isMuted();
    const volumePct = Math.round(window.HabiAudio.getVolume() * 100);

    if (muteBtn) {
      muteBtn.classList.toggle("is-muted", muted);
      muteBtn.setAttribute("aria-pressed", muted ? "true" : "false");
      muteBtn.textContent = muted ? "Muted" : "Mute";
    }

    if (slider) {
      if (Number(slider.value) !== volumePct) {
        slider.value = String(volumePct);
      }
      slider.classList.toggle("is-muted", muted);
    }

    if (valueEl) {
      valueEl.textContent = muted ? "0%" : `${volumePct}%`;
    }
  }

  function initSoundControls() {
    if (!window.HabiAudio) return;

    document.querySelectorAll(".preset-button").forEach((btn) => {
      btn.addEventListener("click", () => {
        const presetId = btn.dataset.preset;
        if (presetId) {
          window.HabiAudio.setPreset(presetId);
          updateSoundControlsUI();
        }
      });
    });

    const muteBtn = document.getElementById("mute-toggle");
    if (muteBtn) {
      muteBtn.addEventListener("click", () => {
        window.HabiAudio.toggleMute();
        updateSoundControlsUI();
      });
    }

    const slider = document.getElementById("volume-slider");
    if (slider) {
      slider.addEventListener("input", () => {
        const vol = Number(slider.value) / 100;
        window.HabiAudio.setVolume(vol);
        updateSoundControlsUI();
      });
    }

    window.HabiAudio.onStateChange(() => {
      updateSoundControlsUI();
    });

    updateSoundControlsUI();
  }

  function updateTrackingUI(state) {
    const toggleBtn = document.getElementById("tracking-toggle");
    const statusEl = document.getElementById("tracking-status");
    const statusText = statusEl ? statusEl.querySelector(".tracking-status-text") : null;
    if (!state) return;

    if (toggleBtn) {
      toggleBtn.classList.toggle("is-active", state.trackingEnabled);
      toggleBtn.setAttribute("aria-pressed", state.trackingEnabled ? "true" : "false");
      toggleBtn.textContent = state.trackingEnabled ? "Stop Tracking" : "Start Tracking";
    }

    if (statusEl) {
      statusEl.classList.remove(
        "is-off",
        "is-connecting",
        "is-connected",
        "is-stale",
        "is-disconnected"
      );
      statusEl.classList.add(`is-${state.connectionState}`);
      statusEl.dataset.state = state.connectionState;
    }

    if (statusText) {
      const connectedLabel =
        state.trackingBackend === "browser" ? "Live (Browser)" : "Connected";
      const labels = {
        off: "Off",
        connecting: "Connecting...",
        connected: connectedLabel,
        stale: "No Signal",
        disconnected: "Disconnected"
      };
      statusText.textContent = labels[state.connectionState] || state.connectionState;
    }
  }

  const HAND_CONNECTIONS = [
    [0, 1], [1, 2], [2, 3], [3, 4],
    [0, 5], [5, 6], [6, 7], [7, 8],
    [5, 9], [9, 10], [10, 11], [11, 12],
    [9, 13], [13, 14], [14, 15], [15, 16],
    [13, 17], [17, 18], [18, 19], [19, 20],
    [0, 17]
  ];

  let localCameraStream = null;
  let cameraPreferred = true;
  let trackerHasVideo = false;

  function updateCameraStageVisibility() {
    const bed = document.getElementById("loom-bed");
    const trackerImg = document.getElementById("tracker-camera-feed");
    const localVideo = document.getElementById("local-camera-video");
    const camBtn = document.getElementById("camera-toggle");

    const browserTrackerActive = Boolean(
      window.HabiBrowserTracker && window.HabiBrowserTracker.isRunning()
    );
    const showingTracker = Boolean(cameraPreferred && trackerHasVideo && trackerImg && !trackerImg.hidden);
    const showingLocal = Boolean(
      cameraPreferred &&
      (localCameraStream || browserTrackerActive) &&
      localVideo &&
      !localVideo.hidden
    );
    const active = showingTracker || showingLocal;

    if (bed) {
      bed.classList.toggle("has-camera", active);
    }
    if (camBtn) {
      camBtn.classList.toggle("is-active", active);
      camBtn.setAttribute("aria-pressed", active ? "true" : "false");
      camBtn.textContent = active ? "Camera On" : "Camera";
    }
  }

  function releaseLocalCamera() {
    const localVideo = document.getElementById("local-camera-video");
    if (localCameraStream) {
      localCameraStream.getTracks().forEach((track) => track.stop());
      localCameraStream = null;
    }
    if (localVideo) {
      localVideo.srcObject = null;
      localVideo.hidden = true;
    }
    updateCameraStageVisibility();
  }

  async function startLocalCamera() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return false;
    }
    const localVideo = document.getElementById("local-camera-video");
    if (!localVideo) return false;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: { ideal: 960 }, height: { ideal: 540 } },
        audio: false
      });
      localCameraStream = stream;
      localVideo.srcObject = stream;
      localVideo.hidden = false;
      updateCameraStageVisibility();
      return true;
    } catch (_err) {
      releaseLocalCamera();
      return false;
    }
  }

  function clearHandOverlay() {
    const canvas = document.getElementById("hand-overlay");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }

  function syncCanvasSize(canvas) {
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.max(1, Math.round(rect.width * dpr));
    const targetH = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    return { width: rect.width, height: rect.height, dpr };
  }

  function drawHandOverlay(frame, gestureState) {
    const canvas = document.getElementById("hand-overlay");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const { width, height, dpr } = syncCanvasSize(canvas);
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    if (!frame) {
      ctx.restore();
      return;
    }

    const drawSkeleton = (landmarks, strokeColor) => {
      if (!Array.isArray(landmarks) || landmarks.length < 21) return;
      ctx.lineWidth = 2.2;
      ctx.strokeStyle = strokeColor;
      ctx.beginPath();
      HAND_CONNECTIONS.forEach(([a, b]) => {
        const p1 = landmarks[a];
        const p2 = landmarks[b];
        if (!p1 || !p2) return;
        ctx.moveTo(p1[0] * width, p1[1] * height);
        ctx.lineTo(p2[0] * width, p2[1] * height);
      });
      ctx.stroke();

      ctx.fillStyle = "#f6f1e7";
      landmarks.forEach((p) => {
        ctx.beginPath();
        ctx.arc(p[0] * width, p[1] * height, 3, 0, Math.PI * 2);
        ctx.fill();
      });
    };

    const left = frame.left;
    if (left && left.visible) {
      drawSkeleton(left.landmarks, "rgba(196, 81, 56, 0.9)");
      if (left.index_tip) {
        const lx = left.index_tip.x * width;
        const ly = left.index_tip.y * height;
        ctx.beginPath();
        ctx.arc(lx, ly, 12, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(196, 81, 56, 0.28)";
        ctx.fill();
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = "#f6f1e7";
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(lx, ly, 5, 0, Math.PI * 2);
        ctx.fillStyle = "#c45138";
        ctx.fill();
      }
    }

    const right = frame.right;
    if (right && right.visible) {
      const isPinched = Boolean(gestureState && gestureState.pinchActive);
      const pinchColor = isPinched ? "#e6b865" : "rgba(54, 92, 138, 0.92)";
      drawSkeleton(right.landmarks, pinchColor);

      if (right.thumb_tip && right.index_tip) {
        const tx = right.thumb_tip.x * width;
        const ty = right.thumb_tip.y * height;
        const ix = right.index_tip.x * width;
        const iy = right.index_tip.y * height;

        ctx.lineWidth = isPinched ? 4 : 2.5;
        ctx.strokeStyle = isPinched ? "#f4c552" : "#f6f1e7";
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(ix, iy);
        ctx.stroke();

        [
          [tx, ty],
          [ix, iy]
        ].forEach(([px, py]) => {
          ctx.beginPath();
          ctx.arc(px, py, isPinched ? 7 : 5, 0, Math.PI * 2);
          ctx.fillStyle = isPinched ? "#f4c552" : "#365c8a";
          ctx.fill();
          ctx.lineWidth = 2;
          ctx.strokeStyle = "#f6f1e7";
          ctx.stroke();
        });
      }

      if (right.wrist) {
        const wx = right.wrist.x * width;
        const wy = right.wrist.y * height;
        ctx.beginPath();
        ctx.arc(wx, wy, 7, 0, Math.PI * 2);
        ctx.strokeStyle = "#f6f1e7";
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    }

    ctx.restore();
  }

  function updateHandGuideHighlights(state) {
    const guides = document.getElementById("hand-guides");
    if (!guides) return;
    guides.querySelectorAll("[data-guide-lane]").forEach((item) => {
      const lane = Number(item.dataset.guideLane);
      item.classList.toggle("is-highlighted", state && state.selectedLane === lane);
    });
    const pinchItem = guides.querySelector('[data-guide-action="pinch"]');
    const openItem = guides.querySelector('[data-guide-action="open"]');
    if (pinchItem && openItem && state) {
      const hasConnection = state.connectionState === "connected";
      pinchItem.classList.toggle("is-highlighted", hasConnection && state.pinchActive);
      openItem.classList.toggle("is-highlighted", hasConnection && !state.pinchActive && !state.requireOpenHand);
    }
  }

  function handleTrackerFrame(frame, state) {
    const trackerImg = document.getElementById("tracker-camera-feed");
    if (frame && typeof frame.frame === "string" && frame.frame.length > 0) {
      trackerHasVideo = true;
      if (trackerImg) {
        trackerImg.src = `data:image/jpeg;base64,${frame.frame}`;
        trackerImg.hidden = !cameraPreferred;
      }
      updateCameraStageVisibility();
    } else if (!frame) {
      trackerHasVideo = false;
      if (trackerImg) {
        trackerImg.hidden = true;
        trackerImg.removeAttribute("src");
      }
      updateCameraStageVisibility();
    }

    drawHandOverlay(frame, state);
    updateHandGuideHighlights(state);
  }

  function initCameraControls() {
    const camBtn = document.getElementById("camera-toggle");
    const trackerImg = document.getElementById("tracker-camera-feed");
    if (!camBtn) return;

    camBtn.addEventListener("click", async () => {
      const trackingState = window.HabiGesture ? window.HabiGesture.getState() : null;
      const trackingOn = Boolean(trackingState && trackingState.trackingEnabled);
      const localVideo = document.getElementById("local-camera-video");

      if (trackingOn && trackerHasVideo) {
        cameraPreferred = !cameraPreferred;
        if (trackerImg) {
          trackerImg.hidden = !cameraPreferred;
        }
        updateCameraStageVisibility();
        return;
      }

      if (trackingOn && trackingState.trackingBackend === "browser") {
        cameraPreferred = !cameraPreferred;
        if (localVideo) {
          localVideo.hidden = !cameraPreferred;
        }
        updateCameraStageVisibility();
        return;
      }

      if (localCameraStream) {
        releaseLocalCamera();
      } else {
        cameraPreferred = true;
        await startLocalCamera();
      }
    });

    updateCameraStageVisibility();
  }

  function initTrackingControls() {
    if (!window.HabiGesture) return;
    const toggleBtn = document.getElementById("tracking-toggle");
    if (toggleBtn) {
      toggleBtn.addEventListener("click", () => {
        window.HabiGesture.toggleTracking();
      });
    }

    window.HabiGesture.onStateChange((state) => {
      updateTrackingUI(state);
      updateHandGuideHighlights(state);
      if (!state.trackingEnabled || state.connectionState === "disconnected") {
        handleTrackerFrame(null, state);
      }
    });

    if (typeof window.HabiGesture.onFrame === "function") {
      window.HabiGesture.onFrame((frame, state) => {
        handleTrackerFrame(frame, state);
      });
    }

    updateTrackingUI(window.HabiGesture.getState());
  }

  function init() {
    initLoom();
    initGuide();
    initSoundButton();
    initSoundControls();
    initCameraControls();
    initTrackingControls();
    initLanePointerControls();
    initKeyboardControls();
    if (window.HabiLooper && typeof window.HabiLooper.initControls === "function") {
      window.HabiLooper.initControls();
    }
  }

  window.Habi = {
    LANES,
    getLaneElements,
    setSelectedLane,
    getSelectedLane,
    setActiveLane,
    clearActiveLane,
    startLaneNote,
    stopLaneNote,
    stopAllNotes,
    startLocalCamera,
    releaseLocalCamera,
    refreshCameraUI: updateCameraStageVisibility,
    openGuide,
    closeGuide,
    toggleGuide,
    isGuideOpen
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
