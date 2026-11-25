(function () {
  "use strict";

  const LANES = [
    { index: 0, note: "C", label: "C4", frequency: 261.63, key: "A", className: "lane--c" },
    { index: 1, note: "D", label: "D4", frequency: 293.66, key: "S", className: "lane--d" },
    { index: 2, note: "E", label: "E4", frequency: 329.63, key: "D", className: "lane--e" },
    { index: 3, note: "G", label: "G4", frequency: 392.0, key: "F", className: "lane--g" },
    { index: 4, note: "A", label: "A4", frequency: 440.0, key: "G", className: "lane--a" }
  ];

  const laneHoldSources = LANES.map(() => new Set());
  const activePointers = new Map();

  function getLaneElements() {
    return Array.from(document.querySelectorAll("#loom-lanes .lane"));
  }

  function updateLaneVisual(index) {
    const laneEl = getLaneElements()[index];
    if (!laneEl) return;
    const isPlaying = laneHoldSources[index].size > 0;
    laneEl.classList.toggle("is-active", isPlaying);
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
    return true;
  }

  function stopAllNotes() {
    activePointers.clear();
    laneHoldSources.forEach((sources, idx) => {
      sources.clear();
      updateLaneVisual(idx);
    });
    if (window.HabiAudio) {
      window.HabiAudio.stopAll();
    }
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

  function init() {
    initLoom();
    initGuide();
    initSoundButton();
    initLanePointerControls();
  }

  window.Habi = {
    LANES,
    getLaneElements,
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
