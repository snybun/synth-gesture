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

  window.Habi = {
    LANES,
    getLaneElements,
    setActiveLane,
    clearActiveLane
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initLoom);
  } else {
    initLoom();
  }
})();
