(function () {
  "use strict";

  const NOTES = [
    { index: 0, note: "C", label: "C4", frequency: 261.63 },
    { index: 1, note: "D", label: "D4", frequency: 293.66 },
    { index: 2, note: "E", label: "E4", frequency: 329.63 },
    { index: 3, note: "G", label: "G4", frequency: 392.0 },
    { index: 4, note: "A", label: "A4", frequency: 440.0 }
  ];

  const DEFAULT_ENVELOPE = {
    attack: 0.045,
    sustainGain: 0.28,
    release: 0.22
  };

  let audioCtx = null;
  let masterGain = null;
  let compressor = null;
  let enabled = false;
  const activeVoices = new Map();
  const stateListeners = new Set();

  function getAudioContextClass() {
    return window.AudioContext || window.webkitAudioContext || null;
  }

  function notifyStateChange() {
    const state = {
      enabled,
      contextState: audioCtx ? audioCtx.state : "uninitialized",
      activeCount: activeVoices.size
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
    masterGain.gain.setValueAtTime(0.8, audioCtx.currentTime);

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
    notifyStateChange();
    return enabled;
  }

  function isEnabled() {
    return enabled && Boolean(audioCtx);
  }

  function getNoteInfo(laneIndex) {
    return NOTES[laneIndex] || null;
  }

  function createVoice(ctx, frequency) {
    const now = ctx.currentTime;
    const voiceGain = ctx.createGain();
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(1400, now);
    filter.Q.setValueAtTime(0.7, now);

    const oscMain = ctx.createOscillator();
    oscMain.type = "triangle";
    oscMain.frequency.setValueAtTime(frequency, now);

    const oscSub = ctx.createOscillator();
    oscSub.type = "sine";
    oscSub.frequency.setValueAtTime(frequency * 2, now);

    const subGain = ctx.createGain();
    subGain.gain.setValueAtTime(0.16, now);

    voiceGain.gain.setValueAtTime(0.0001, now);
    voiceGain.gain.linearRampToValueAtTime(
      DEFAULT_ENVELOPE.sustainGain,
      now + DEFAULT_ENVELOPE.attack
    );

    oscMain.connect(filter);
    oscSub.connect(subGain);
    subGain.connect(filter);
    filter.connect(voiceGain);
    voiceGain.connect(masterGain);

    oscMain.start(now);
    oscSub.start(now);

    let released = false;
    const cleanupNodes = () => {
      try {
        oscMain.disconnect();
        oscSub.disconnect();
        subGain.disconnect();
        filter.disconnect();
        voiceGain.disconnect();
      } catch (_err) {
        // Nodes may already be disconnected.
      }
    };

    oscMain.onended = cleanupNodes;

    return {
      frequency,
      oscillators: [oscMain, oscSub],
      voiceGain,
      filter,
      release(customRelease) {
        if (released) return;
        released = true;
        const releaseTime =
          typeof customRelease === "number"
            ? customRelease
            : DEFAULT_ENVELOPE.release;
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
          oscSub.stop(stopAt);
        } catch (_err) {
          cleanupNodes();
        }
      }
    };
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

    const voice = createVoice(ctx, info.frequency);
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

  function onStateChange(listener) {
    stateListeners.add(listener);
    return () => stateListeners.delete(listener);
  }

  window.HabiAudio = {
    NOTES,
    enable,
    isEnabled,
    startNote,
    stopNote,
    stopAll,
    getActiveVoiceIds,
    getActiveVoiceCount,
    onStateChange
  };
})();
