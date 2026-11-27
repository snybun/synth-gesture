(function () {
  "use strict";

  const CHROMATIC_NOTES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  const MAJOR_SCALE_STEPS = [0, 2, 4, 5, 7, 9, 11];

  const PRESETS = {
    "warm-synth": {
      id: "warm-synth",
      name: "Warm Synth",
      mainWave: "sawtooth",
      subWave: "triangle",
      detuneCents: 6,
      subGain: 0.55,
      filterStart: 2200,
      filterSustain: 1250,
      filterDecay: 0.35,
      filterQ: 1.1,
      attack: 0.045,
      peakGain: 0.16,
      decay: 0.18,
      sustainGain: 0.13,
      release: 0.32
    },
    "cotton-pad": {
      id: "cotton-pad",
      name: "Cotton Pad",
      mainWave: "triangle",
      subWave: "sine",
      detuneCents: 4,
      subGain: 0.65,
      filterStart: 1350,
      filterSustain: 950,
      filterDecay: 0.5,
      filterQ: 0.6,
      attack: 0.14,
      peakGain: 0.16,
      decay: 0.25,
      sustainGain: 0.14,
      release: 0.55
    },
    "copper-pluck": {
      id: "copper-pluck",
      name: "Copper Pluck",
      mainWave: "sawtooth",
      subWave: "triangle",
      detuneCents: 3,
      subGain: 0.35,
      filterStart: 4800,
      filterSustain: 1400,
      filterDecay: 0.22,
      filterQ: 2.3,
      attack: 0.008,
      peakGain: 0.21,
      decay: 0.26,
      sustainGain: 0.07,
      release: 0.22
    },
    "electric-keys": {
      id: "electric-keys",
      name: "Electric Keys",
      mainWave: "sine",
      subWave: "triangle",
      detuneCents: 2,
      subGain: 0.28,
      subOctaveShift: 12,
      filterStart: 3200,
      filterSustain: 1500,
      filterDecay: 0.3,
      filterQ: 0.9,
      attack: 0.012,
      peakGain: 0.19,
      decay: 0.32,
      sustainGain: 0.1,
      release: 0.34
    }
  };

  let audioCtx = null;
  let masterGain = null;
  let compressor = null;
  let analyser = null;
  let analyserBuffer = null;
  let waveformBuffer = null;

  let enabled = false;
  let muted = false;
  let masterVolume = 0.85;
  let currentPresetId = "warm-synth";
  let currentChordSignature = null;
  let liveChordVoices = [];
  const stateListeners = new Set();

  function getAudioContextClass() {
    return window.AudioContext || window.webkitAudioContext || null;
  }

  function midiToFreq(midi) {
    return 440 * Math.pow(2, (midi - 69) / 12);
  }

  function getScaleNotes(keyName) {
    const rootIndex = CHROMATIC_NOTES.indexOf(keyName);
    const safeRoot = rootIndex >= 0 ? rootIndex : CHROMATIC_NOTES.indexOf("A");
    return MAJOR_SCALE_STEPS.map((step) => CHROMATIC_NOTES[(safeRoot + step) % 12]);
  }

  function buildChordSpec(options) {
    const key = options.key || "A";
    const degree = Math.max(0, Math.min(6, Number(options.degree) || 0));
    const quality = options.quality === "minor" ? "minor" : "major";
    const voicing = options.voicing || "root";
    const octave = options.octave === "low" ? "low" : "high";

    const keyIdx = CHROMATIC_NOTES.indexOf(key);
    const safeKeyIdx = keyIdx >= 0 ? keyIdx : 9; // A
    const rootPitchClass = (safeKeyIdx + MAJOR_SCALE_STEPS[degree]) % 12;
    const rootNote = CHROMATIC_NOTES[rootPitchClass];

    // Base MIDI octave: Low -> C3..B3 (48..59), High -> C4..B4 (60..71)
    const baseOctaveMidi = octave === "low" ? 48 : 60;
    const rootMidi = baseOctaveMidi + rootPitchClass;

    const third = quality === "minor" ? 3 : 4;
    const fifth = 7;
    let intervals;
    let suffix;

    if (voicing === "first") {
      intervals = [third, fifth, 12];
      suffix = quality === "minor" ? "Min (1st)" : "Maj (1st)";
    } else if (voicing === "maj7") {
      intervals = [0, third, fifth, 11];
      suffix = quality === "minor" ? "Min Maj7" : "Maj 7";
    } else if (voicing === "dom7") {
      intervals = [0, third, fifth, 10];
      suffix = quality === "minor" ? "Min 7" : "Dom 7";
    } else {
      intervals = [0, third, fifth];
      suffix = quality === "minor" ? "Min" : "Maj";
    }

    const midiNotes = intervals.map((step) => rootMidi + step);
    const frequencies = midiNotes.map(midiToFreq);
    const label = `${rootNote} ${suffix}`;
    const signature = `${rootNote}:${quality}:${voicing}:${octave}:${currentPresetId}`;

    return {
      key,
      degree,
      rootNote,
      quality,
      voicing,
      octave,
      label,
      midiNotes,
      frequencies,
      signature
    };
  }

  function notify() {
    const snapshot = {
      enabled,
      muted,
      volume: masterVolume,
      preset: currentPresetId,
      activeChord: currentChordSignature,
      activeVoiceCount: liveChordVoices.length
    };
    stateListeners.forEach((fn) => {
      try {
        fn(snapshot);
      } catch (_err) {
        // Ignore listener errors.
      }
    });
  }

  function applyMasterGain() {
    if (!audioCtx || !masterGain) return;
    const now = audioCtx.currentTime;
    const target = muted ? 0 : masterVolume;
    try {
      masterGain.gain.cancelScheduledValues(now);
      masterGain.gain.setTargetAtTime(target, now, 0.015);
    } catch (_err) {
      masterGain.gain.setValueAtTime(target, now);
    }
  }

  function ensureContext() {
    if (audioCtx) return audioCtx;
    const AudioCtx = getAudioContextClass();
    if (!AudioCtx) return null;

    audioCtx = new AudioCtx();
    masterGain = audioCtx.createGain();
    masterGain.gain.setValueAtTime(muted ? 0 : masterVolume, audioCtx.currentTime);

    compressor = audioCtx.createDynamicsCompressor();
    compressor.threshold.setValueAtTime(-16, audioCtx.currentTime);
    compressor.knee.setValueAtTime(20, audioCtx.currentTime);
    compressor.ratio.setValueAtTime(4, audioCtx.currentTime);
    compressor.attack.setValueAtTime(0.005, audioCtx.currentTime);
    compressor.release.setValueAtTime(0.14, audioCtx.currentTime);

    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.72;
    analyserBuffer = new Uint8Array(analyser.frequencyBinCount);
    waveformBuffer = new Float32Array(analyser.fftSize);

    masterGain.connect(compressor);
    compressor.connect(analyser);
    analyser.connect(audioCtx.destination);
    return audioCtx;
  }

  async function enable() {
    const ctx = ensureContext();
    if (!ctx) return false;
    if (ctx.state === "suspended") {
      try {
        await ctx.resume();
      } catch (_err) {
        // Requires user gesture on some browsers.
      }
    }
    enabled = true;
    applyMasterGain();
    notify();
    return ctx.state === "running";
  }

  function createChordVoice(ctx, frequency, preset) {
    const now = ctx.currentTime;
    const voiceGain = ctx.createGain();
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(preset.filterStart, now);
    filter.frequency.exponentialRampToValueAtTime(
      Math.max(120, preset.filterSustain),
      now + preset.filterDecay
    );
    filter.Q.setValueAtTime(preset.filterQ, now);

    const oscMain = ctx.createOscillator();
    oscMain.type = preset.mainWave;
    oscMain.frequency.setValueAtTime(frequency, now);
    oscMain.detune.setValueAtTime(-preset.detuneCents, now);

    const oscSub = ctx.createOscillator();
    oscSub.type = preset.subWave;
    const subRatio = preset.subOctaveShift ? Math.pow(2, preset.subOctaveShift / 12) : 1;
    oscSub.frequency.setValueAtTime(frequency * subRatio, now);
    oscSub.detune.setValueAtTime(preset.detuneCents, now);

    const subGain = ctx.createGain();
    subGain.gain.setValueAtTime(preset.subGain, now);

    voiceGain.gain.setValueAtTime(0.0001, now);
    voiceGain.gain.linearRampToValueAtTime(preset.peakGain, now + preset.attack);
    voiceGain.gain.exponentialRampToValueAtTime(
      Math.max(0.001, preset.sustainGain),
      now + preset.attack + preset.decay
    );

    oscMain.connect(filter);
    oscSub.connect(subGain);
    subGain.connect(filter);
    filter.connect(voiceGain);
    voiceGain.connect(masterGain);

    oscMain.start(now);
    oscSub.start(now);

    let released = false;
    const cleanup = () => {
      try {
        oscMain.disconnect();
        oscSub.disconnect();
        subGain.disconnect();
        filter.disconnect();
        voiceGain.disconnect();
      } catch (_err) {
        // Already disconnected.
      }
    };
    oscMain.onended = cleanup;

    return {
      release(customRelease) {
        if (released) return;
        released = true;
        const releaseTime = typeof customRelease === "number" ? customRelease : preset.release;
        const t = ctx.currentTime;
        const g = voiceGain.gain;
        try {
          if (typeof g.cancelAndHoldAtTime === "function") {
            g.cancelAndHoldAtTime(t);
          } else {
            g.cancelScheduledValues(t);
            g.setValueAtTime(Math.max(g.value, 0.0001), t);
          }
          g.linearRampToValueAtTime(0.0001, t + releaseTime);
        } catch (_err) {
          g.setValueAtTime(0.0001, t);
        }

        const stopAt = t + releaseTime + 0.03;
        try {
          oscMain.stop(stopAt);
          oscSub.stop(stopAt);
        } catch (_err) {
          cleanup();
        }
      }
    };
  }

  function releaseLiveVoices(customRelease) {
    if (liveChordVoices.length === 0) return;
    const old = liveChordVoices;
    liveChordVoices = [];
    old.forEach((v) => v.release(customRelease));
  }

  function playChord(spec) {
    if (!spec || !Array.isArray(spec.frequencies) || spec.frequencies.length === 0) {
      stopChord();
      return false;
    }

    if (currentChordSignature === spec.signature && liveChordVoices.length > 0) {
      return true;
    }

    const ctx = ensureContext();
    if (!ctx) return false;
    enabled = true;
    if (ctx.state === "suspended") {
      ctx.resume().catch(() => {});
    }

    releaseLiveVoices(0.14);

    const preset = PRESETS[currentPresetId] || PRESETS["warm-synth"];
    liveChordVoices = spec.frequencies.map((freq) => createChordVoice(ctx, freq, preset));
    currentChordSignature = spec.signature;
    notify();
    return true;
  }

  function stopChord(customRelease) {
    if (liveChordVoices.length === 0 && currentChordSignature === null) return;
    releaseLiveVoices(customRelease);
    currentChordSignature = null;
    notify();
  }

  function setPreset(presetId) {
    if (!PRESETS[presetId]) return false;
    currentPresetId = presetId;
    notify();
    return true;
  }

  function getPreset() {
    return currentPresetId;
  }

  function setMuted(nextMuted) {
    muted = Boolean(nextMuted);
    applyMasterGain();
    notify();
    return muted;
  }

  function toggleMute() {
    return setMuted(!muted);
  }

  function isMuted() {
    return muted;
  }

  function isEnabled() {
    return enabled && Boolean(audioCtx);
  }

  function getActiveVoiceCount() {
    return liveChordVoices.length;
  }

  function getAudioLevel() {
    if (!analyser || !analyserBuffer || muted || !audioCtx || audioCtx.state !== "running") {
      return 0;
    }
    analyser.getByteTimeDomainData(analyserBuffer);
    let sumSq = 0;
    for (let i = 0; i < analyserBuffer.length; i += 1) {
      const normalized = (analyserBuffer[i] - 128) / 128;
      sumSq += normalized * normalized;
    }
    const rms = Math.sqrt(sumSq / analyserBuffer.length);
    return Math.min(1, rms * 3.4);
  }

  function getWaveformData() {
    if (!analyser || !waveformBuffer || muted || !audioCtx || audioCtx.state !== "running") {
      return null;
    }
    if (typeof analyser.getFloatTimeDomainData === "function") {
      analyser.getFloatTimeDomainData(waveformBuffer);
      return waveformBuffer;
    }
    analyser.getByteTimeDomainData(analyserBuffer);
    const len = Math.min(analyserBuffer.length, waveformBuffer.length);
    for (let i = 0; i < len; i += 1) {
      waveformBuffer[i] = (analyserBuffer[i] - 128) / 128;
    }
    return waveformBuffer;
  }

  function onStateChange(listener) {
    stateListeners.add(listener);
    return () => stateListeners.delete(listener);
  }

  window.HabiAudio = {
    CHROMATIC_NOTES,
    MAJOR_SCALE_STEPS,
    PRESETS,
    getScaleNotes,
    buildChordSpec,
    enable,
    isEnabled,
    playChord,
    stopChord,
    setPreset,
    getPreset,
    setMuted,
    toggleMute,
    isMuted,
    getActiveVoiceCount,
    getAudioLevel,
    getWaveformData,
    onStateChange
  };
})();
