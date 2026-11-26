(function () {
  "use strict";

  const BPM = 90;
  const BEATS_PER_BAR = 4;
  const BAR_COUNT = 4;
  const TOTAL_BEATS = BEATS_PER_BAR * BAR_COUNT;
  const BEAT_DURATION = 60 / BPM;
  const LOOP_DURATION = TOTAL_BEATS * BEAT_DURATION; // 10.6667 seconds
  const MIN_NOTE_DURATION = 0.05;
  const LOOKAHEAD_SECONDS = 0.16;
  const SCHEDULER_INTERVAL_MS = 25;

  const LANE_META = [
    { index: 0, note: "C", className: "lane--c", row: 4 },
    { index: 1, note: "D", className: "lane--d", row: 3 },
    { index: 2, note: "E", className: "lane--e", row: 2 },
    { index: 3, note: "G", className: "lane--g", row: 1 },
    { index: 4, note: "A", className: "lane--a", row: 0 }
  ];

  let mode = "idle"; // "idle" | "armed" | "recording" | "playing"
  let recordedNotes = [];
  let nextNoteId = 1;
  let openNotes = new Map(); // `${sourceId}:${laneIndex}` -> note object
  let recordStartAudioTime = 0;

  let playOriginAudioTime = 0;
  let scheduledThroughAudioTime = 0;
  let schedulerTimer = null;
  let uiRafId = null;

  const stateListeners = new Set();

  function getAudioTime() {
    if (window.HabiAudio && typeof window.HabiAudio.getCurrentTime === "function") {
      return window.HabiAudio.getCurrentTime();
    }
    return performance.now() / 1000;
  }

  function getCurrentPositionSeconds() {
    const now = getAudioTime();
    if (mode === "recording") {
      return Math.max(0, Math.min(LOOP_DURATION, now - recordStartAudioTime));
    }
    if (mode === "playing") {
      const elapsed = Math.max(0, now - playOriginAudioTime);
      return elapsed % LOOP_DURATION;
    }
    return 0;
  }

  function getCurrentBar() {
    const pos = getCurrentPositionSeconds();
    return Math.min(BAR_COUNT, Math.floor(pos / (BEAT_DURATION * BEATS_PER_BAR)) + 1);
  }

  function getState() {
    return {
      mode,
      bpm: BPM,
      bars: BAR_COUNT,
      beatsPerBar: BEATS_PER_BAR,
      loopDuration: LOOP_DURATION,
      noteCount: recordedNotes.length,
      positionSeconds: getCurrentPositionSeconds(),
      bar: getCurrentBar()
    };
  }

  function notify() {
    const snapshot = getState();
    stateListeners.forEach((fn) => {
      try {
        fn(snapshot);
      } catch (_err) {
        // Ignore listener errors.
      }
    });
  }

  function stopScheduler() {
    if (schedulerTimer !== null) {
      window.clearInterval(schedulerTimer);
      schedulerTimer = null;
    }
  }

  function stopUiLoop() {
    if (uiRafId !== null) {
      window.cancelAnimationFrame(uiRafId);
      uiRafId = null;
    }
  }

  function renderStripThreads() {
    const container = document.getElementById("loop-threads");
    if (!container) return;

    const nowPos = mode === "recording" ? getCurrentPositionSeconds() : LOOP_DURATION;
    container.innerHTML = "";

    recordedNotes.forEach((note) => {
      const meta = LANE_META[note.laneIndex];
      if (!meta) return;
      const endPos = note.end === null ? Math.max(note.start + MIN_NOTE_DURATION, nowPos) : note.end;
      const clampedStart = Math.max(0, Math.min(LOOP_DURATION, note.start));
      const clampedEnd = Math.max(clampedStart + 0.03, Math.min(LOOP_DURATION, endPos));

      const leftPct = (clampedStart / LOOP_DURATION) * 100;
      const widthPct = Math.max(0.8, ((clampedEnd - clampedStart) / LOOP_DURATION) * 100);

      const el = document.createElement("div");
      el.className = `loop-thread ${meta.className}`;
      el.dataset.noteId = String(note.id);
      el.dataset.laneIndex = String(note.laneIndex);
      el.style.left = `${leftPct.toFixed(3)}%`;
      el.style.width = `${widthPct.toFixed(3)}%`;
      el.style.setProperty("--thread-row", String(meta.row));
      if (note.end === null) {
        el.classList.add("is-live");
      }
      container.appendChild(el);
    });
  }

  function updateLoopLaneIndicators(positionSeconds) {
    if (!window.Habi || typeof window.Habi.getLaneElements !== "function") return;
    const laneElements = window.Habi.getLaneElements();
    const activeByLoop = new Set();

    if (mode === "playing") {
      recordedNotes.forEach((note) => {
        const end = note.end === null ? LOOP_DURATION : note.end;
        if (positionSeconds >= note.start && positionSeconds < end) {
          activeByLoop.add(note.laneIndex);
        }
      });
    }

    laneElements.forEach((el, idx) => {
      el.classList.toggle("is-loop-playing", activeByLoop.has(idx));
    });
  }

  function updatePlayheadAndStatusUI() {
    const playhead = document.getElementById("loop-playhead");
    const statusEl = document.getElementById("loop-status");
    const recordBtn = document.getElementById("loop-record");
    const stopBtn = document.getElementById("loop-stop");
    const playBtn = document.getElementById("loop-play");
    const clearBtn = document.getElementById("loop-clear");

    const pos = getCurrentPositionSeconds();
    const pct = (pos / LOOP_DURATION) * 100;

    if (playhead) {
      const visible = mode === "recording" || mode === "playing";
      playhead.style.left = `${pct.toFixed(3)}%`;
      playhead.classList.toggle("is-visible", visible);
    }

    if (statusEl) {
      const bar = getCurrentBar();
      const labels = {
        idle: recordedNotes.length > 0 ? `Ready · ${recordedNotes.length} ${recordedNotes.length === 1 ? "note" : "notes"}` : "Ready",
        armed: "Waiting for first note...",
        recording: `Recording · Bar ${bar}/${BAR_COUNT}`,
        playing: `Playing · Bar ${bar}/${BAR_COUNT}`
      };
      statusEl.textContent = labels[mode] || "Ready";
      statusEl.dataset.mode = mode;
    }

    if (recordBtn) {
      recordBtn.classList.toggle("is-armed", mode === "armed");
      recordBtn.classList.toggle("is-recording", mode === "recording");
      recordBtn.setAttribute("aria-pressed", mode === "armed" || mode === "recording" ? "true" : "false");
    }

    if (playBtn) {
      playBtn.classList.toggle("is-playing", mode === "playing");
      playBtn.setAttribute("aria-pressed", mode === "playing" ? "true" : "false");
      playBtn.disabled = recordedNotes.length === 0 || mode === "armed" || mode === "recording";
    }

    if (stopBtn) {
      stopBtn.disabled = mode === "idle";
    }

    if (clearBtn) {
      clearBtn.disabled = recordedNotes.length === 0 && mode === "idle";
    }

    updateLoopLaneIndicators(pos);
  }

  function closeOpenRecordingNotes(endPosSeconds) {
    const endPos = Math.max(0, Math.min(LOOP_DURATION, endPosSeconds));
    openNotes.forEach((note) => {
      note.end = Math.max(note.start + MIN_NOTE_DURATION, endPos);
      note.end = Math.min(LOOP_DURATION, note.end);
    });
    openNotes.clear();
  }

  function scheduleLoopWindow() {
    if (mode !== "playing" || !window.HabiAudio || recordedNotes.length === 0) return;

    const now = getAudioTime();
    const windowEnd = now + LOOKAHEAD_SECONDS;
    if (scheduledThroughAudioTime < now) {
      scheduledThroughAudioTime = now;
    }

    const fromCycle = Math.max(
      0,
      Math.floor((scheduledThroughAudioTime - playOriginAudioTime) / LOOP_DURATION)
    );
    const toCycle = Math.max(
      fromCycle,
      Math.floor((windowEnd - playOriginAudioTime) / LOOP_DURATION)
    );

    for (let cycle = fromCycle; cycle <= toCycle; cycle += 1) {
      const cycleStart = playOriginAudioTime + cycle * LOOP_DURATION;
      recordedNotes.forEach((note) => {
        const absStart = cycleStart + note.start;
        if (absStart >= scheduledThroughAudioTime - 0.0001 && absStart < windowEnd) {
          const end = note.end === null ? LOOP_DURATION : note.end;
          const duration = Math.max(MIN_NOTE_DURATION, end - note.start);
          const voiceId = `loop:c${cycle}:n${note.id}:lane:${note.laneIndex}`;
          window.HabiAudio.scheduleNote(note.laneIndex, voiceId, absStart, duration);
        }
      });
    }

    scheduledThroughAudioTime = windowEnd;
  }

  function tickUi() {
    if (mode === "recording") {
      const elapsed = getAudioTime() - recordStartAudioTime;
      if (elapsed >= LOOP_DURATION) {
        finishRecording({ autoPlay: true });
        return;
      }
      renderStripThreads();
      updatePlayheadAndStatusUI();
      uiRafId = window.requestAnimationFrame(tickUi);
      return;
    }

    if (mode === "playing") {
      updatePlayheadAndStatusUI();
      uiRafId = window.requestAnimationFrame(tickUi);
      return;
    }

    uiRafId = null;
  }

  function startUiLoop() {
    stopUiLoop();
    uiRafId = window.requestAnimationFrame(tickUi);
  }

  function finishRecording(options) {
    const autoPlay = Boolean(options && options.autoPlay);
    const elapsed = Math.min(LOOP_DURATION, Math.max(0, getAudioTime() - recordStartAudioTime));
    closeOpenRecordingNotes(elapsed);
    stopUiLoop();
    renderStripThreads();

    if (autoPlay && recordedNotes.length > 0) {
      startPlayback();
    } else {
      mode = "idle";
      updatePlayheadAndStatusUI();
      notify();
    }
  }

  async function armRecord() {
    stopScheduler();
    stopUiLoop();
    if (window.HabiAudio && typeof window.HabiAudio.stopLoopVoices === "function") {
      window.HabiAudio.stopLoopVoices();
    }
    openNotes.clear();

    mode = "armed";
    updatePlayheadAndStatusUI();
    notify();

    if (window.HabiAudio && typeof window.HabiAudio.enable === "function") {
      await window.HabiAudio.enable();
    }
  }

  async function startPlayback() {
    if (recordedNotes.length === 0) return false;

    stopScheduler();
    stopUiLoop();
    if (window.HabiAudio && typeof window.HabiAudio.stopLoopVoices === "function") {
      window.HabiAudio.stopLoopVoices();
    }

    if (window.HabiAudio && typeof window.HabiAudio.enable === "function") {
      await window.HabiAudio.enable();
    }

    mode = "playing";
    playOriginAudioTime = getAudioTime() + 0.02;
    scheduledThroughAudioTime = playOriginAudioTime;

    scheduleLoopWindow();
    schedulerTimer = window.setInterval(scheduleLoopWindow, SCHEDULER_INTERVAL_MS);
    updatePlayheadAndStatusUI();
    startUiLoop();
    notify();
    return true;
  }

  function stop() {
    if (mode === "recording") {
      finishRecording({ autoPlay: false });
      return;
    }

    stopScheduler();
    stopUiLoop();
    openNotes.clear();
    if (window.HabiAudio && typeof window.HabiAudio.stopLoopVoices === "function") {
      window.HabiAudio.stopLoopVoices();
    }
    mode = "idle";
    renderStripThreads();
    updatePlayheadAndStatusUI();
    notify();
  }

  function clear() {
    stopScheduler();
    stopUiLoop();
    openNotes.clear();
    if (window.HabiAudio && typeof window.HabiAudio.stopLoopVoices === "function") {
      window.HabiAudio.stopLoopVoices();
    }
    recordedNotes = [];
    mode = "idle";
    renderStripThreads();
    updatePlayheadAndStatusUI();
    notify();
  }

  function onNoteStart(laneIndex, sourceId) {
    if (typeof sourceId === "string" && sourceId.startsWith("loop:")) return;
    if (mode !== "armed" && mode !== "recording") return;

    const now = getAudioTime();
    if (mode === "armed") {
      recordedNotes = [];
      openNotes.clear();
      recordStartAudioTime = now;
      mode = "recording";
      startUiLoop();
    }

    const startOffset = Math.max(0, Math.min(LOOP_DURATION - MIN_NOTE_DURATION, now - recordStartAudioTime));
    const key = `${sourceId}:${laneIndex}`;
    if (openNotes.has(key)) {
      const prev = openNotes.get(key);
      prev.end = Math.max(prev.start + MIN_NOTE_DURATION, startOffset);
      openNotes.delete(key);
    }

    const note = {
      id: nextNoteId,
      laneIndex,
      sourceId: String(sourceId || "live"),
      start: startOffset,
      end: null
    };
    nextNoteId += 1;
    recordedNotes.push(note);
    openNotes.set(key, note);

    renderStripThreads();
    updatePlayheadAndStatusUI();
    notify();
  }

  function onNoteStop(laneIndex, sourceId) {
    if (typeof sourceId === "string" && sourceId.startsWith("loop:")) return;
    if (mode !== "recording") return;

    const key = `${sourceId}:${laneIndex}`;
    const note = openNotes.get(key);
    if (!note) return;

    const elapsed = Math.max(0, Math.min(LOOP_DURATION, getAudioTime() - recordStartAudioTime));
    note.end = Math.min(LOOP_DURATION, Math.max(note.start + MIN_NOTE_DURATION, elapsed));
    openNotes.delete(key);

    renderStripThreads();
    updatePlayheadAndStatusUI();
    notify();
  }

  function closeAllOpenNotes() {
    if (mode !== "recording" || openNotes.size === 0) return;
    const elapsed = Math.max(0, Math.min(LOOP_DURATION, getAudioTime() - recordStartAudioTime));
    closeOpenRecordingNotes(elapsed);
    renderStripThreads();
    updatePlayheadAndStatusUI();
    notify();
  }

  function getRecordedNotes() {
    return recordedNotes.map((n) => ({ ...n }));
  }

  function onStateChange(listener) {
    stateListeners.add(listener);
    return () => stateListeners.delete(listener);
  }

  function initControls() {
    const recordBtn = document.getElementById("loop-record");
    const stopBtn = document.getElementById("loop-stop");
    const playBtn = document.getElementById("loop-play");
    const clearBtn = document.getElementById("loop-clear");

    if (recordBtn) {
      recordBtn.addEventListener("click", () => {
        if (mode === "armed" || mode === "recording") {
          stop();
        } else {
          armRecord();
        }
      });
    }

    if (stopBtn) {
      stopBtn.addEventListener("click", () => {
        stop();
      });
    }

    if (playBtn) {
      playBtn.addEventListener("click", () => {
        if (mode === "playing") {
          stop();
        } else {
          startPlayback();
        }
      });
    }

    if (clearBtn) {
      clearBtn.addEventListener("click", () => {
        clear();
      });
    }

    renderStripThreads();
    updatePlayheadAndStatusUI();
  }

  window.HabiLooper = {
    BPM,
    BAR_COUNT,
    BEATS_PER_BAR,
    LOOP_DURATION,
    armRecord,
    startPlayback,
    stop,
    clear,
    onNoteStart,
    onNoteStop,
    closeAllOpenNotes,
    getState,
    getRecordedNotes,
    onStateChange,
    initControls
  };
})();
