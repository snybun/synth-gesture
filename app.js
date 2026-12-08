(function () {
  "use strict";

  const HAND_CONNECTIONS = [
    [0, 1], [1, 2], [2, 3], [3, 4],
    [0, 5], [5, 6], [6, 7], [7, 8],
    [5, 9], [9, 10], [10, 11], [11, 12],
    [9, 13], [13, 14], [14, 15], [15, 16],
    [13, 17], [17, 18], [18, 19], [19, 20],
    [0, 17]
  ];

  let guideOpen = true;
  let trackerHasVideo = false;
  let meterRafId = null;
  let smoothedLevel = 0;

  function updateGuideHighlights(state) {
    if (!state) return;

    document.querySelectorAll("#left-guide-rows [data-degree]").forEach((row) => {
      const deg = Number(row.dataset.degree);
      const active = state.degree === deg;
      row.classList.toggle("is-active", active);
      row.setAttribute("aria-pressed", active ? "true" : "false");
    });

    const minorBtn = document.getElementById("quality-minor");
    const majorBtn = document.getElementById("quality-major");
    if (minorBtn && majorBtn) {
      minorBtn.classList.toggle("is-active", state.quality === "minor");
      minorBtn.setAttribute("aria-pressed", state.quality === "minor" ? "true" : "false");
      majorBtn.classList.toggle("is-active", state.quality === "major");
      majorBtn.setAttribute("aria-pressed", state.quality === "major" ? "true" : "false");
    }

    document.querySelectorAll("#right-guide-rows [data-voicing]").forEach((pad) => {
      const active = pad.dataset.voicing === state.voicing;
      pad.classList.toggle("is-active", active);
      pad.setAttribute("aria-pressed", active ? "true" : "false");
    });

    const lowBtn = document.getElementById("octave-low");
    const highBtn = document.getElementById("octave-high");
    if (lowBtn && highBtn) {
      lowBtn.classList.toggle("is-active", state.octave === "low");
      lowBtn.setAttribute("aria-pressed", state.octave === "low" ? "true" : "false");
      highBtn.classList.toggle("is-active", state.octave === "high");
      highBtn.setAttribute("aria-pressed", state.octave === "high" ? "true" : "false");
    }

    const readout = document.getElementById("chord-readout");
    if (readout) {
      readout.textContent = state.chordLabel || "--";
      readout.classList.toggle("is-playing", state.degree !== null);
    }
  }

  function updateMuteMeterUI() {
    const waveMeter = document.getElementById("wave-meter");
    const waveLabel = document.getElementById("wave-label");
    const drawerMute = document.getElementById("drawer-mute");
    if (!window.HabiAudio) return;
    const muted = window.HabiAudio.isMuted();
    if (waveMeter) {
      waveMeter.classList.toggle("is-muted", muted);
      waveMeter.setAttribute("aria-pressed", muted ? "true" : "false");
    }
    if (waveLabel && muted) {
      waveLabel.textContent = "MUTED";
    }
    if (drawerMute) {
      drawerMute.classList.toggle("is-active", muted);
      drawerMute.setAttribute("aria-pressed", muted ? "true" : "false");
      drawerMute.textContent = muted ? "Unmute Audio" : "Mute Audio";
    }
  }

  function startWaveMeterLoop() {
    if (meterRafId !== null) return;
    const canvas = document.getElementById("wave-canvas");
    const waveMeter = document.getElementById("wave-meter");
    const waveLabel = document.getElementById("wave-label");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let phase = 0;

    const tick = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const cssW = canvas.clientWidth || 128;
      const cssH = canvas.clientHeight || 34;
      const targetW = Math.max(1, Math.round(cssW * dpr));
      const targetH = Math.max(1, Math.round(cssH * dpr));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cssW, cssH);

      const muted = Boolean(window.HabiAudio && window.HabiAudio.isMuted());
      const activeVoices = window.HabiAudio ? window.HabiAudio.getActiveVoiceCount() : 0;
      const rawLevel = window.HabiAudio ? window.HabiAudio.getAudioLevel() : 0;
      const targetLevel = muted ? 0 : Math.max(rawLevel, activeVoices > 0 ? 0.35 : 0);
      smoothedLevel = targetLevel > smoothedLevel
        ? smoothedLevel * 0.4 + targetLevel * 0.6
        : smoothedLevel * 0.86 + targetLevel * 0.14;

      if (waveMeter) {
        waveMeter.classList.toggle("is-active", !muted && smoothedLevel > 0.08);
      }
      if (waveLabel) {
        if (muted) {
          waveLabel.textContent = "MUTED";
        } else if (smoothedLevel > 0.06) {
          waveLabel.textContent = `${Math.min(100, Math.round(smoothedLevel * 100))}%`;
        } else {
          waveLabel.textContent = "WAVE";
        }
      }

      const midY = cssH / 2;
      const grad = ctx.createLinearGradient(0, 0, cssW, 0);
      grad.addColorStop(0, "#5d6778");
      grad.addColorStop(0.5, "#1e232b");
      grad.addColorStop(1, "#6c7688");

      if (muted) {
        ctx.strokeStyle = "rgba(124, 133, 148, 0.7)";
        ctx.lineWidth = 1.6;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(6, midY);
        ctx.lineTo(cssW - 6, midY);
        ctx.stroke();
        ctx.restore();
        meterRafId = window.requestAnimationFrame(tick);
        return;
      }

      phase += 0.08 + smoothedLevel * 0.14;
      const samples = window.HabiAudio && typeof window.HabiAudio.getWaveformData === "function"
        ? window.HabiAudio.getWaveformData()
        : null;

      // Soft sculpted neumorphic underlay wave
      ctx.beginPath();
      const points = 48;
      for (let i = 0; i <= points; i += 1) {
        const u = i / points;
        const x = 6 + u * (cssW - 12);
        const envelope = Math.sin(u * Math.PI);
        const sampleVal = samples
          ? samples[Math.min(samples.length - 1, Math.floor(u * samples.length))]
          : 0;
        const synthWave = Math.sin(u * Math.PI * 3.5 + phase) * (0.12 + smoothedLevel * 0.65);
        const yOffset = (sampleVal * 1.6 + synthWave) * (cssH * 0.36) * envelope;
        const y = midY + yOffset;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = "rgba(148, 158, 174, 0.42)";
      ctx.lineWidth = 4.5;
      ctx.lineCap = "round";
      ctx.stroke();

      // Crisp monochrome graphite foreground wave
      ctx.beginPath();
      for (let i = 0; i <= points; i += 1) {
        const u = i / points;
        const x = 6 + u * (cssW - 12);
        const envelope = Math.sin(u * Math.PI);
        const sampleVal = samples
          ? samples[Math.min(samples.length - 1, Math.floor(u * samples.length))]
          : 0;
        const synthWave =
          Math.sin(u * Math.PI * 4 - phase * 1.15) * (0.09 + smoothedLevel * 0.55) +
          Math.sin(u * Math.PI * 8 + phase * 0.7) * (smoothedLevel * 0.22);
        const yOffset = (sampleVal * 1.85 + synthWave) * (cssH * 0.38) * envelope;
        const y = midY + yOffset;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = grad;
      ctx.lineWidth = 2.1;
      ctx.lineCap = "round";
      ctx.stroke();

      ctx.restore();
      meterRafId = window.requestAnimationFrame(tick);
    };

    meterRafId = window.requestAnimationFrame(tick);
  }

  function syncCanvasSize(canvas) {
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(rect.width * dpr));
    const h = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    return { width: rect.width, height: rect.height, dpr };
  }

  function drawHandOverlay(frame) {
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

    const drawHand = (hand, lineColor, dotColor) => {
      if (!hand || !hand.visible || !Array.isArray(hand.landmarks) || hand.landmarks.length < 21) {
        return;
      }
      const lms = hand.landmarks;
      ctx.lineWidth = 2.2;
      ctx.strokeStyle = lineColor;
      ctx.beginPath();
      HAND_CONNECTIONS.forEach(([a, b]) => {
        const p1 = lms[a];
        const p2 = lms[b];
        if (!p1 || !p2) return;
        ctx.moveTo(p1[0] * width, p1[1] * height);
        ctx.lineTo(p2[0] * width, p2[1] * height);
      });
      ctx.stroke();

      lms.forEach((p, idx) => {
        const isTip = idx === 4 || idx === 8 || idx === 12 || idx === 16 || idx === 20;
        ctx.beginPath();
        ctx.arc(p[0] * width, p[1] * height, isTip ? 5 : 3, 0, Math.PI * 2);
        ctx.fillStyle = isTip ? dotColor : "rgba(255, 255, 255, 0.85)";
        ctx.fill();
      });
    };

    drawHand(frame.left, "rgba(255, 255, 255, 0.9)", "#1e232b");
    drawHand(frame.right, "rgba(218, 224, 234, 0.9)", "#4e5664");
    ctx.restore();
  }

  function refreshCameraUI() {
    const stage = document.getElementById("stage");
    const videoEl = document.getElementById("camera-video");
    const imgEl = document.getElementById("tracker-camera-feed");
    const fallbackTitle = document.getElementById("fallback-title");
    const fallbackHint = document.getElementById("fallback-hint");
    const retryBtn = document.getElementById("fallback-retry");
    const badge = document.getElementById("tracker-badge");

    const browserLive = Boolean(
      window.HabiBrowserTracker &&
      window.HabiBrowserTracker.isRunning() &&
      videoEl &&
      !videoEl.hidden
    );
    const pythonLive = Boolean(trackerHasVideo && imgEl && !imgEl.hidden);
    const hasCamera = browserLive || pythonLive;

    if (stage) {
      stage.classList.toggle("has-camera", hasCamera);
    }

    const gState = window.HabiGesture ? window.HabiGesture.getState() : null;
    if (gState && !hasCamera && fallbackTitle && fallbackHint && retryBtn) {
      if (gState.connectionState === "error") {
        fallbackTitle.textContent = "Camera ready when you are";
        fallbackHint.textContent = gState.lastError || "Allow camera access or use keys 1–7 to play chords.";
        retryBtn.hidden = false;
      } else {
        fallbackTitle.textContent = "Starting camera & hand tracking…";
        fallbackHint.textContent = "Allow camera access to play chords with your hands, or use keys 1–7.";
        retryBtn.hidden = true;
      }
    }

    if (badge && gState) {
      if (gState.trackingBackend === "python" && gState.connectionState === "connected") {
        badge.textContent = "habi · python tracker";
      } else if (gState.trackingBackend === "browser" && gState.connectionState === "connected") {
        badge.textContent = "habi · live camera";
      } else {
        badge.textContent = "habi · chord synth";
      }
    }
  }

  function updateScaleLabels(keyName) {
    if (!window.HabiAudio) return;
    const notes = window.HabiAudio.getScaleNotes(keyName);
    notes.forEach((noteName, degree) => {
      const el = document.querySelector(`[data-degree-label="${degree}"]`);
      if (el) {
        el.textContent = noteName;
      }
    });
  }

  function updateGuideVisibility() {
    const leftSidebar = document.getElementById("left-sidebar");
    const rightSidebar = document.getElementById("right-sidebar");
    const toggleBtn = document.getElementById("guide-toggle");
    if (leftSidebar) leftSidebar.hidden = !guideOpen;
    if (rightSidebar) rightSidebar.hidden = !guideOpen;
    if (toggleBtn) {
      toggleBtn.textContent = guideOpen ? "Close Guide" : "Open Guide";
      toggleBtn.setAttribute("aria-expanded", guideOpen ? "true" : "false");
    }
  }

  function updateSoundButton() {
    const btn = document.getElementById("drawer-sound");
    if (!btn || !window.HabiAudio) return;
    const on = window.HabiAudio.isEnabled();
    btn.classList.toggle("is-active", on);
    btn.setAttribute("aria-pressed", on ? "true" : "false");
    btn.textContent = on ? "Sound On" : "Enable Sound";
  }

  function initControls() {
    const soundBtn = document.getElementById("drawer-sound");
    const keySelect = document.getElementById("key-select");
    const synthSelect = document.getElementById("synth-select");
    const guideToggle = document.getElementById("guide-toggle");
    const retryBtn = document.getElementById("fallback-retry");

    const unlockAudio = async () => {
      if (window.HabiAudio) {
        await window.HabiAudio.enable();
        updateSoundButton();
      }
    };

    if (soundBtn) {
      soundBtn.addEventListener("click", async () => {
        await unlockAudio();
        if (window.HabiGesture && window.HabiGesture.getState().connectionState !== "connected") {
          window.HabiGesture.startTracking();
        }
      });
    }

    if (retryBtn) {
      retryBtn.addEventListener("click", async () => {
        await unlockAudio();
        if (window.HabiGesture) {
          window.HabiGesture.startTracking();
        }
      });
    }

    if (keySelect) {
      keySelect.addEventListener("change", () => {
        const nextKey = keySelect.value;
        updateScaleLabels(nextKey);
        if (window.HabiGesture) {
          window.HabiGesture.setKey(nextKey);
        }
      });
      updateScaleLabels(keySelect.value);
    }

    if (synthSelect) {
      synthSelect.addEventListener("change", () => {
        if (window.HabiAudio) {
          window.HabiAudio.setPreset(synthSelect.value);
        }
        if (window.HabiGesture) {
          const st = window.HabiGesture.getState();
          if (st.degree !== null) {
            window.HabiGesture.setKey(st.key);
          }
        }
      });
    }

    if (guideToggle) {
      guideToggle.addEventListener("click", () => {
        guideOpen = !guideOpen;
        updateGuideVisibility();
      });
    }

    const waveMeter = document.getElementById("wave-meter");
    if (waveMeter) {
      waveMeter.addEventListener("click", () => {
        if (window.HabiAudio) {
          window.HabiAudio.toggleMute();
          updateMuteMeterUI();
        }
      });
    }

    if (window.HabiAudio) {
      window.HabiAudio.onStateChange(() => {
        updateSoundButton();
        updateMuteMeterUI();
      });
    }

    // Unlock Web Audio cleanly on first pointer/keyboard interaction
    const autoUnlock = () => {
      unlockAudio();
      window.removeEventListener("pointerdown", autoUnlock);
      window.removeEventListener("keydown", autoUnlock);
    };
    window.addEventListener("pointerdown", autoUnlock, { passive: true });
    window.addEventListener("keydown", autoUnlock, { passive: true });

    updateGuideVisibility();
    updateSoundButton();
  }

  function initTrackerBridge() {
    if (!window.HabiGesture) return;

    window.HabiGesture.onFrame((frame) => {
      const imgEl = document.getElementById("tracker-camera-feed");
      if (frame && typeof frame.frame === "string" && frame.frame.length > 0) {
        trackerHasVideo = true;
        if (imgEl) {
          imgEl.src = `data:image/jpeg;base64,${frame.frame}`;
          imgEl.hidden = false;
        }
      } else if (!frame) {
        trackerHasVideo = false;
        if (imgEl) {
          imgEl.hidden = true;
          imgEl.removeAttribute("src");
        }
      }
      drawHandOverlay(frame);
      refreshCameraUI();
    });

    window.HabiGesture.onStateChange((state) => {
      updateGuideHighlights(state);
      refreshCameraUI();
    });

    updateGuideHighlights(window.HabiGesture.getState());
    window.HabiGesture.startTracking();
  }

  function initSidebarInteractions() {
    if (!window.HabiGesture) return;

    document.querySelectorAll("#left-guide-rows [data-degree]").forEach((row) => {
      const deg = Number(row.dataset.degree);
      const release = () => {
        if (window.HabiGesture.getState().manualOverrideActive) {
          window.HabiGesture.setManualDegree(null);
        }
      };

      row.addEventListener("pointerdown", (event) => {
        event.preventDefault();
        if (window.HabiAudio) window.HabiAudio.enable();
        try {
          row.setPointerCapture(event.pointerId);
        } catch (_err) {
          // Synthetic pointer events may not have active capture.
        }
        window.HabiGesture.setManualDegree(deg);
      });

      row.addEventListener("pointerup", release);
      row.addEventListener("pointercancel", release);
      row.addEventListener("lostpointercapture", release);
    });

    const minorBtn = document.getElementById("quality-minor");
    const majorBtn = document.getElementById("quality-major");
    if (minorBtn) minorBtn.addEventListener("click", () => window.HabiGesture.setQuality("minor"));
    if (majorBtn) majorBtn.addEventListener("click", () => window.HabiGesture.setQuality("major"));

    document.querySelectorAll("#right-guide-rows [data-voicing]").forEach((pad) => {
      pad.addEventListener("click", () => {
        if (pad.dataset.voicing) {
          window.HabiGesture.setVoicing(pad.dataset.voicing);
        }
      });
    });

    const lowBtn = document.getElementById("octave-low");
    const highBtn = document.getElementById("octave-high");
    if (lowBtn) lowBtn.addEventListener("click", () => window.HabiGesture.setOctave("low"));
    if (highBtn) highBtn.addEventListener("click", () => window.HabiGesture.setOctave("high"));
  }

  function initHelpPopover() {
    const toggle = document.getElementById("help-toggle");
    const popover = document.getElementById("help-popover");
    const closeBtn = document.getElementById("help-close");
    if (!toggle || !popover) return;

    const setOpen = (open, restoreFocus) => {
      popover.hidden = !open;
      toggle.setAttribute("aria-expanded", open ? "true" : "false");
      if (!open && restoreFocus) {
        toggle.focus();
      }
    };

    toggle.addEventListener("click", () => {
      setOpen(popover.hidden, false);
    });

    if (closeBtn) {
      closeBtn.addEventListener("click", () => {
        setOpen(false, true);
      });
    }

    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !popover.hidden) {
        event.preventDefault();
        setOpen(false, true);
      }
    });
  }

  function initKeyboardControls() {
    const heldDegrees = new Set();

    const syncKeyboardDegree = () => {
      if (!window.HabiGesture) return;
      if (heldDegrees.size === 0) {
        window.HabiGesture.setManualDegree(null);
      } else {
        const latest = Array.from(heldDegrees)[heldDegrees.size - 1];
        window.HabiGesture.setManualDegree(latest);
      }
    };

    window.addEventListener("keydown", (event) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target;
      if (target instanceof Element && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT")) {
        return;
      }

      const key = event.key.toLowerCase();
      if (key >= "1" && key <= "7") {
        if (event.repeat) return;
        const deg = Number(key) - 1;
        heldDegrees.add(deg);
        syncKeyboardDegree();
        return;
      }

      if (!window.HabiGesture) return;
      if (key === "z") window.HabiGesture.setQuality("minor");
      else if (key === "x") window.HabiGesture.setQuality("major");
      else if (key === "q") window.HabiGesture.setVoicing("root");
      else if (key === "w") window.HabiGesture.setVoicing("first");
      else if (key === "e") window.HabiGesture.setVoicing("maj7");
      else if (key === "r") window.HabiGesture.setVoicing("dom7");
      else if (key === "o") {
        const cur = window.HabiGesture.getState().octave;
        window.HabiGesture.setOctave(cur === "low" ? "high" : "low");
      } else if (key === "g") {
        guideOpen = !guideOpen;
        updateGuideVisibility();
      } else if (key === "m" && window.HabiAudio) {
        window.HabiAudio.toggleMute();
        updateMuteMeterUI();
      }
    });

    window.addEventListener("keyup", (event) => {
      const key = event.key;
      if (key >= "1" && key <= "7") {
        const deg = Number(key) - 1;
        if (heldDegrees.delete(deg)) {
          syncKeyboardDegree();
        }
      }
    });

    window.addEventListener("blur", () => {
      heldDegrees.clear();
      if (window.HabiGesture) {
        window.HabiGesture.setManualDegree(null);
      }
      if (window.HabiAudio) {
        window.HabiAudio.stopChord(0.08);
      }
    });
  }

  function initMenuDrawer() {
    const toggle = document.getElementById("menu-toggle");
    const drawer = document.getElementById("control-drawer");
    const closeBtn = document.getElementById("drawer-close");
    const backdrop = document.getElementById("drawer-backdrop");
    const drawerMute = document.getElementById("drawer-mute");
    if (!toggle || !drawer) return;

    const setOpen = (open, restoreFocus) => {
      drawer.hidden = !open;
      if (backdrop) backdrop.hidden = !open;
      toggle.setAttribute("aria-expanded", open ? "true" : "false");
      toggle.setAttribute("aria-label", open ? "Close menu sidebar" : "Open menu sidebar");
      if (!open && restoreFocus) {
        toggle.focus();
      }
    };

    toggle.addEventListener("click", () => {
      setOpen(drawer.hidden, false);
    });

    if (closeBtn) {
      closeBtn.addEventListener("click", () => {
        setOpen(false, true);
      });
    }

    if (backdrop) {
      backdrop.addEventListener("click", () => {
        setOpen(false, false);
      });
    }

    if (drawerMute) {
      drawerMute.addEventListener("click", () => {
        if (window.HabiAudio) {
          window.HabiAudio.toggleMute();
          updateMuteMeterUI();
        }
      });
    }

    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !drawer.hidden) {
        event.preventDefault();
        setOpen(false, true);
      }
    });
  }

  function init() {
    initControls();
    initMenuDrawer();
    initSidebarInteractions();
    initHelpPopover();
    initKeyboardControls();
    initTrackerBridge();
    startWaveMeterLoop();
    updateMuteMeterUI();
    refreshCameraUI();
  }

  window.Habi = {
    refreshCameraUI,
    updateScaleLabels,
    toggleGuide() {
      guideOpen = !guideOpen;
      updateGuideVisibility();
    }
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
