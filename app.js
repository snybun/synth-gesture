(function () {
  "use strict";

  const LANES = [
    { index: 0, note: "C", key: "A", className: "lane--c" },
    { index: 1, note: "D", key: "S", className: "lane--d" },
    { index: 2, note: "E", key: "D", className: "lane--e" },
    { index: 3, note: "G", key: "F", className: "lane--g" },
    { index: 4, note: "A", key: "G", className: "lane--a" }
  ];

  function getLaneElements() {
    return Array.from(document.querySelectorAll("#loom-lanes .lane"));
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
  }

  window.Habi = {
    LANES,
    getLaneElements,
    setActiveLane,
    clearActiveLane,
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
