(function () {
  "use strict";

  const NOTES = [
    { index: 0, note: "C", label: "C4", frequency: 261.63 },
    { index: 1, note: "D", label: "D4", frequency: 293.66 },
    { index: 2, note: "E", label: "E4", frequency: 329.63 },
    { index: 3, note: "G", label: "G4", frequency: 392.0 },
    { index: 4, note: "A", label: "A4", frequency: 440.0 }
  ];

  const PRESETS = {
    cotton: {
      id: "cotton",
      name: "Cotton",
      description: "Soft warm tone",
      mainWave: "triangle",
      harmonicWave: "sine",
      harmonicMultiplier: 2,
      harmonicGain: 0.15,
      filterStart: 1250,
      filterSustain: 1050,
      filterDecay: 0.25,
      filterQ: 0.7,
      attack: 0.055,
      peakGain: 0.28,
      decay: 0.12,
      sustainGain: 0.26,
      release: 0.26
    },
    copper: {
      id: "copper",
      name: "Copper",
      description: "Bright metallic pluck",
      mainWave: "sawtooth",
      harmonicWave: "triangle",
      harmonicMultiplier: 2,
      harmonicGain: 0.3,
      filterStart: 4600,
      filterSustain: 1650,
      filterDecay: 0.18,
      filterQ: 2.4,
      attack: 0.008,
      peakGain: 0.34,
      decay: 0.24,
      sustainGain: 0.14,
      release: 0.18
    }
  };

  let audioCtx = null;
  let masterGain = null;
  let compressor = null;
  let enabled = false;
  let currentPresetId = "cotton";
  let masterVolume = 0.8;
  let muted = false;
  let brightness = 0.5;

  const activeVoices = new Map();
  const loopVoices = new Set();
  const stateListeners = new Set();

  function getBrightnessMultiplier(value) {
    const b = Math.max(0, Math.min(1, Number(value)));
    // 0.0 -> 0.45x (warm), 0.5 -> 1.0x (neutral), 1.0 -> 2.8x (bright)
    if (b <= 0.5) {
      return 0.45 + (b / 0.5) * 0.55;
    }
    return 1.0 + ((b - 0.5) / 0.5) * 1.8;
  }

  function scaleCutoff(baseFreq, brightnessValue) {
    const scaled = baseFreq * getBrightnessMultiplier(brightnessValue);
    return Math.max(180, Math.min(8500, scaled));
  }

  function getAudioContextClass() {
    return window.AudioContext || window.webkitAudioContext || null;
  }

  function getEffectiveMasterGain() {
    return muted ? 0 : masterVolume;
  }

  function applyMasterGain(immediate) {
    if (!audioCtx || !masterGain) return;
    const now = audioCtx.currentTime;
    const target = getEffectiveMasterGain();
    try {
      masterGain.gain.cancelScheduledValues(now);
      if (immediate) {
        masterGain.gain.setValueAtTime(target, now);
      } else {
        masterGain.gain.setTargetAtTime(target, now, 0.015);
      }
    } catch (_err) {
      masterGain.gain.setValueAtTime(target, now);
    }
  }

  function notifyStateChange() {
    const state = {
      enabled,
      contextState: audioCtx ? audioCtx.state : "uninitialized",
      activeCount: activeVoices.size,
      preset: currentPresetId,
      volume: masterVolume,
      muted,
      brightness,
      effectiveGain: getEffectiveMasterGain()
    };
    stateListeners.forEach((fn) => {
      try {
        fn(state);
      } catch (_err) {
        // Ignore listener errors so audio engine stays resilient.
      }
    });
  }

  function ensureContext() {
    if (audioCtx) return audioCtx;
    const AudioCtx = getAudioContextClass();
    if (!AudioCtx) return null;

    audioCtx = new AudioCtx();
    masterGain = audioCtx.createGain();
    masterGain.gain.setValueAtTime(getEffectiveMasterGain(), audioCtx.currentTime);

    compressor = audioCtx.createDynamicsCompressor();
    compressor.threshold.setValueAtTime(-14, audioCtx.currentTime);
    compressor.knee.setValueAtTime(18, audioCtx.currentTime);
    compressor.ratio.setValueAtTime(4, audioCtx.currentTime);
    compressor.attack.setValueAtTime(0.005, audioCtx.currentTime);
    compressor.release.setValueAtTime(0.12, audioCtx.currentTime);

    masterGain.connect(compressor);
    compressor.connect(audioCtx.destination);
    return audioCtx;
  }

  async function enable() {
    const ctx = ensureContext();
    if (!ctx) return false;

    if (ctx.state === "suspended") {
      try {
        await ctx.resume();
      } catch (_err) {
        // Browsers may require a user gesture before resuming.
      }
    }

    enabled = ctx.state === "running" || ctx.state === "suspended";
    applyMasterGain(false);
    notifyStateChange();
    return enabled;
  }

  function isEnabled() {
    return enabled && Boolean(audioCtx);
  }

  function getNoteInfo(laneIndex) {
    return NOTES[laneIndex] || null;
  }

  function getPreset() {
    return currentPresetId;
  }

  function setPreset(presetId) {
    if (!PRESETS[presetId]) return false;
    currentPresetId = presetId;
    const preset = PRESETS[presetId];

    if (audioCtx && (activeVoices.size > 0 || loopVoices.size > 0)) {
      const now = audioCtx.currentTime;
      activeVoices.forEach((voice) => {
        voice.applyPreset(preset, now);
      });
      loopVoices.forEach((voice) => {
        voice.applyPreset(preset, now);
      });
    }

    notifyStateChange();
    return true;
  }

  function getVolume() {
    return masterVolume;
  }

  function setVolume(value) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return masterVolume;
    masterVolume = Math.max(0, Math.min(1, numeric));
    applyMasterGain(false);
    notifyStateChange();
    return masterVolume;
  }

  function isMuted() {
    return muted;
  }

  function setMuted(nextMuted) {
    muted = Boolean(nextMuted);
    applyMasterGain(false);
    notifyStateChange();
    return muted;
  }

  function toggleMute() {
    return setMuted(!muted);
  }

  function getBrightness() {
    return brightness;
  }

  function setBrightness(value) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return brightness;
    brightness = Math.max(0, Math.min(1, numeric));
    if (audioCtx && activeVoices.size > 0) {
      const now = audioCtx.currentTime;
      activeVoices.forEach((voice) => {
        voice.applyBrightness(brightness, now);
      });
    }
    notifyStateChange();
    return brightness;
  }

  function getCurrentFilterCutoff() {
    const preset = PRESETS[currentPresetId] || PRESETS.cotton;
    return scaleCutoff(preset.filterSustain, brightness);
  }

  function createVoice(ctx, frequency, preset) {
    const now = ctx.currentTime;
    const voiceGain = ctx.createGain();
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(scaleCutoff(preset.filterStart, brightness), now);
    filter.frequency.exponentialRampToValueAtTime(
      Math.max(80, scaleCutoff(preset.filterSustain, brightness)),
      now + preset.filterDecay
    );
    filter.Q.setValueAtTime(preset.filterQ, now);

    const oscMain = ctx.createOscillator();
    oscMain.type = preset.mainWave;
    oscMain.frequency.setValueAtTime(frequency, now);

    const oscHarmonic = ctx.createOscillator();
    oscHarmonic.type = preset.harmonicWave;
    oscHarmonic.frequency.setValueAtTime(frequency * preset.harmonicMultiplier, now);

    const harmonicGain = ctx.createGain();
    harmonicGain.gain.setValueAtTime(preset.harmonicGain, now);

    voiceGain.gain.setValueAtTime(0.0001, now);
    voiceGain.gain.linearRampToValueAtTime(preset.peakGain, now + preset.attack);
    voiceGain.gain.exponentialRampToValueAtTime(
      Math.max(0.001, preset.sustainGain),
      now + preset.attack + preset.decay
    );

    oscMain.connect(filter);
    oscHarmonic.connect(harmonicGain);
    harmonicGain.connect(filter);
    filter.connect(voiceGain);
    voiceGain.connect(masterGain);

    oscMain.start(now);
    oscHarmonic.start(now);

    let released = false;
    let voicePreset = preset;

    const cleanupNodes = () => {
      try {
        oscMain.disconnect();
        oscHarmonic.disconnect();
        harmonicGain.disconnect();
        filter.disconnect();
        voiceGain.disconnect();
      } catch (_err) {
        // Nodes may already be disconnected.
      }
    };

    oscMain.onended = cleanupNodes;

    return {
      frequency,
      oscillators: [oscMain, oscHarmonic],
      voiceGain,
      filter,
      getPresetId() {
        return voicePreset.id;
      },
      applyPreset(nextPreset, time) {
        if (released) return;
        voicePreset = nextPreset;
        const t = typeof time === "number" ? time : ctx.currentTime;
        try {
          oscMain.type = nextPreset.mainWave;
          oscHarmonic.type = nextPreset.harmonicWave;
          oscHarmonic.frequency.setTargetAtTime(
            frequency * nextPreset.harmonicMultiplier,
            t,
            0.015
          );
          harmonicGain.gain.setTargetAtTime(nextPreset.harmonicGain, t, 0.02);
          filter.frequency.cancelScheduledValues(t);
          filter.frequency.setTargetAtTime(
            scaleCutoff(nextPreset.filterSustain, brightness),
            t,
            0.03
          );
          filter.Q.setTargetAtTime(nextPreset.filterQ, t, 0.03);
          voiceGain.gain.cancelScheduledValues(t);
          voiceGain.gain.setTargetAtTime(nextPreset.sustainGain, t, 0.03);
        } catch (_err) {
          // Safeguard against browser parameter scheduling edge cases.
        }
      },
      applyBrightness(nextBrightness, time) {
        if (released) return;
        const t = typeof time === "number" ? time : ctx.currentTime;
        try {
          filter.frequency.cancelScheduledValues(t);
          filter.frequency.setTargetAtTime(
            scaleCutoff(voicePreset.filterSustain, nextBrightness),
            t,
            0.04
          );
        } catch (_err) {
          // Safeguard against browser parameter scheduling edge cases.
        }
      },
      release(customRelease) {
        if (released) return;
        released = true;
        const releaseTime =
          typeof customRelease === "number" ? customRelease : voicePreset.release;
        const t = ctx.currentTime;
        const gainParam = voiceGain.gain;

        try {
          if (typeof gainParam.cancelAndHoldAtTime === "function") {
            gainParam.cancelAndHoldAtTime(t);
          } else {
            gainParam.cancelScheduledValues(t);
            gainParam.setValueAtTime(Math.max(gainParam.value, 0.0001), t);
          }
          gainParam.linearRampToValueAtTime(0.0001, t + releaseTime);
        } catch (_err) {
          gainParam.setValueAtTime(0.0001, t);
        }

        const stopAt = t + releaseTime + 0.03;
        try {
          oscMain.stop(stopAt);
          oscHarmonic.stop(stopAt);
        } catch (_err) {
          cleanupNodes();
        }
      }
    };
  }

  function getCurrentTime() {
    const ctx = ensureContext();
    return ctx ? ctx.currentTime : 0;
  }

  function scheduleNote(laneIndex, voiceId, startTime, durationSeconds) {
    const info = getNoteInfo(laneIndex);
    if (!info) return null;

    const ctx = ensureContext();
    if (!ctx) return null;

    if (!enabled) {
      enabled = true;
    }

    if (ctx.state === "suspended") {
      ctx.resume().catch(() => {});
    }

    const preset = PRESETS[currentPresetId] || PRESETS.cotton;
    const now = ctx.currentTime;
    const startAt = Math.max(now, Number(startTime));
    const safeDuration = Math.max(0.05, Number(durationSeconds) || 0.25);
    const releaseAt = startAt + safeDuration;
    const stopAt = releaseAt + preset.release + 0.03;

    const voiceGain = ctx.createGain();
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(preset.filterStart, startAt);
    filter.frequency.exponentialRampToValueAtTime(
      Math.max(80, preset.filterSustain),
      startAt + preset.filterDecay
    );
    filter.Q.setValueAtTime(preset.filterQ, startAt);

    const oscMain = ctx.createOscillator();
    oscMain.type = preset.mainWave;
    oscMain.frequency.setValueAtTime(info.frequency, startAt);

    const oscHarmonic = ctx.createOscillator();
    oscHarmonic.type = preset.harmonicWave;
    oscHarmonic.frequency.setValueAtTime(
      info.frequency * preset.harmonicMultiplier,
      startAt
    );

    const harmonicGain = ctx.createGain();
    harmonicGain.gain.setValueAtTime(preset.harmonicGain, startAt);

    voiceGain.gain.setValueAtTime(0.0001, startAt);
    voiceGain.gain.linearRampToValueAtTime(preset.peakGain, startAt + preset.attack);
    const decayEnd = Math.min(releaseAt, startAt + preset.attack + preset.decay);
    voiceGain.gain.exponentialRampToValueAtTime(
      Math.max(0.001, preset.sustainGain),
      Math.max(startAt + preset.attack + 0.005, decayEnd)
    );
    voiceGain.gain.setValueAtTime(Math.max(0.001, preset.sustainGain), releaseAt);
    voiceGain.gain.linearRampToValueAtTime(0.0001, releaseAt + preset.release);

    oscMain.connect(filter);
    oscHarmonic.connect(harmonicGain);
    harmonicGain.connect(filter);
    filter.connect(voiceGain);
    voiceGain.connect(masterGain);

    oscMain.start(startAt);
    oscHarmonic.start(startAt);
    oscMain.stop(stopAt);
    oscHarmonic.stop(stopAt);

    let stopped = false;
    const handle = {
      laneIndex,
      voiceId: voiceId || `loop:${laneIndex}:${startAt.toFixed(4)}`,
      startAt,
      releaseAt,
      applyPreset(nextPreset, time) {
        if (stopped) return;
        const t = typeof time === "number" ? time : ctx.currentTime;
        try {
          oscMain.type = nextPreset.mainWave;
          oscHarmonic.type = nextPreset.harmonicWave;
          harmonicGain.gain.setTargetAtTime(nextPreset.harmonicGain, t, 0.02);
          filter.frequency.setTargetAtTime(nextPreset.filterSustain, t, 0.03);
          filter.Q.setTargetAtTime(nextPreset.filterQ, t, 0.03);
        } catch (_err) {
          // Ignore parameter scheduling edge cases on finished nodes.
        }
      },
      cancel() {
        if (stopped) return;
        stopped = true;
        loopVoices.delete(handle);
        const t = ctx.currentTime;
        try {
          voiceGain.gain.cancelScheduledValues(t);
          voiceGain.gain.setValueAtTime(Math.max(voiceGain.gain.value, 0.0001), t);
          voiceGain.gain.linearRampToValueAtTime(0.0001, t + 0.025);
          oscMain.stop(t + 0.035);
          oscHarmonic.stop(t + 0.035);
        } catch (_err) {
          try {
            oscMain.disconnect();
            oscHarmonic.disconnect();
            harmonicGain.disconnect();
            filter.disconnect();
            voiceGain.disconnect();
          } catch (_e2) {
            // Already disconnected.
          }
        }
      }
    };

    oscMain.onended = () => {
      stopped = true;
      loopVoices.delete(handle);
      try {
        oscMain.disconnect();
        oscHarmonic.disconnect();
        harmonicGain.disconnect();
        filter.disconnect();
        voiceGain.disconnect();
      } catch (_err) {
        // Nodes already disconnected.
      }
    };

    loopVoices.add(handle);
    return handle;
  }

  function stopLoopVoices() {
    if (loopVoices.size === 0) return;
    const handles = Array.from(loopVoices);
    loopVoices.clear();
    handles.forEach((h) => h.cancel());
  }

  function getLoopVoiceCount() {
    return loopVoices.size;
  }

  function startNote(laneIndex, voiceId) {
    const info = getNoteInfo(laneIndex);
    if (!info) return false;

    const ctx = ensureContext();
    if (!ctx) return false;

    if (!enabled) {
      enabled = true;
    }

    if (ctx.state === "suspended") {
      ctx.resume().catch(() => {});
    }

    const key = voiceId || `lane:${laneIndex}`;
    if (activeVoices.has(key)) {
      stopNote(key, 0.04);
    }

    const preset = PRESETS[currentPresetId] || PRESETS.cotton;
    const voice = createVoice(ctx, info.frequency, preset);
    voice.laneIndex = laneIndex;
    voice.voiceId = key;
    activeVoices.set(key, voice);
    notifyStateChange();
    return true;
  }

  function stopNote(voiceId, customRelease) {
    const voice = activeVoices.get(voiceId);
    if (!voice) return false;
    activeVoices.delete(voiceId);
    voice.release(customRelease);
    notifyStateChange();
    return true;
  }

  function stopAll(customRelease) {
    if (activeVoices.size === 0) return;
    const entries = Array.from(activeVoices.entries());
    activeVoices.clear();
    entries.forEach(([, voice]) => {
      voice.release(customRelease);
    });
    notifyStateChange();
  }

  function getActiveVoiceIds() {
    return Array.from(activeVoices.keys());
  }

  function getActiveVoiceCount() {
    return activeVoices.size;
  }

  function getActiveVoicePresets() {
    return Array.from(activeVoices.values()).map((v) => v.getPresetId());
  }

  function onStateChange(listener) {
    stateListeners.add(listener);
    return () => stateListeners.delete(listener);
  }

  window.HabiAudio = {
    NOTES,
    PRESETS,
    enable,
    isEnabled,
    getCurrentTime,
    getPreset,
    setPreset,
    getVolume,
    setVolume,
    isMuted,
    setMuted,
    toggleMute,
    getBrightness,
    setBrightness,
    getCurrentFilterCutoff,
    getEffectiveMasterGain,
    startNote,
    stopNote,
    stopAll,
    scheduleNote,
    stopLoopVoices,
    getLoopVoiceCount,
    getActiveVoiceIds,
    getActiveVoiceCount,
    getActiveVoicePresets,
    onStateChange
  };
})();
