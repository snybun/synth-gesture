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
      close: document.getElementById("guide-close")
    };
  }

  function isGuideOpen() {
    const { panel } = getGuideElements();
    return Boolean(panel && !panel.hidden);
  }

  function openGuide() {
    const { toggle, panel } = getGuideElements();
    if (!toggle || !panel) return;
    panel.hidden = false;
    toggle.setAttribute("aria-expanded", "true");
  }

  function closeGuide(options) {
    const { toggle, panel } = getGuideElements();
    if (!toggle || !panel) return;
    const shouldRestoreFocus = Boolean(options && options.restoreFocus);
    panel.hidden = true;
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
      const labels = {
        off: "Off",
        connecting: "Connecting...",
        connected: "Connected",
        stale: "No Signal",
        disconnected: "Disconnected"
      };
      statusText.textContent = labels[state.connectionState] || state.connectionState;
    }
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
    });
    updateTrackingUI(window.HabiGesture.getState());
  }

  function init() {
    initLoom();
    initGuide();
    initSoundButton();
    initSoundControls();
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
