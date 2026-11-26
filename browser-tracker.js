(function () {
  "use strict";

  const TASKS_VISION_CDN = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14";
  const WASM_ROOT = `${TASKS_VISION_CDN}/wasm`;
  const LOCAL_MODEL_URL = "./backend/models/hand_landmarker.task";
  const CDN_MODEL_URL =
    "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/latest/hand_landmarker.task";

  const WRIST = 0;
  const THUMB_TIP = 4;
  const INDEX_MCP = 5;
  const INDEX_TIP = 8;
  const MIDDLE_MCP = 9;
  const PINKY_MCP = 17;

  let landmarker = null;
  let landmarkerPromise = null;
  let running = false;
  let rafId = null;
  let mediaStream = null;
  let mirrorCanvas = null;
  let mirrorCtx = null;
  let lastVideoTime = -1;
  let lastTimestampMs = 0;

  // Short-term role continuity matching backend/tracker.py HandRoleTracker
  const roleMemory = { left: null, right: null };
  const MEMORY_TTL_S = 0.9;
  const HANDEDNESS_WEIGHT = 0.65;
  const CONTINUITY_WEIGHT = 2.4;

  function dist2d(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  function clamp01(v) {
    return Math.max(0, Math.min(1, Number(v)));
  }

  function round3(v) {
    return Math.round(clamp01(v) * 1000) / 1000;
  }

  function round4(v) {
    return Math.round(Number(v) * 10000) / 10000;
  }

  function computePalmCentroid(lms) {
    const anchors = [lms[WRIST], lms[INDEX_MCP], lms[MIDDLE_MCP], lms[PINKY_MCP]];
    const cx = anchors.reduce((s, p) => s + p.x, 0) / anchors.length;
    const cy = anchors.reduce((s, p) => s + p.y, 0) / anchors.length;
    return { x: cx, y: cy };
  }

  function computePalmSize(lms) {
    const palmLength = dist2d(lms[WRIST], lms[MIDDLE_MCP]);
    const palmWidth = dist2d(lms[INDEX_MCP], lms[PINKY_MCP]);
    return Math.max(0.5 * (palmLength + palmWidth), 1e-4);
  }

  function mpRoleProb(hand, role) {
    const score = Math.max(0.5, Math.min(0.99, hand.mpScore));
    return hand.mpLabel.toLowerCase() === role ? score : 1 - score;
  }

  function predictedPos(role, nowS) {
    const mem = roleMemory[role];
    if (!mem) return null;
    const dt = nowS - mem.ts;
    if (dt < 0 || dt > MEMORY_TTL_S) return null;
    const dtPred = Math.min(dt, 0.12);
    return { x: mem.x + mem.vx * dtPred, y: mem.y + mem.vy * dtPred };
  }

  function assignmentCost(hand, role, nowS) {
    let cost = HANDEDNESS_WEIGHT * (1 - mpRoleProb(hand, role));
    const pred = predictedPos(role, nowS);
    if (pred) {
      const c = computePalmCentroid(hand.landmarks);
      cost += CONTINUITY_WEIGHT * Math.hypot(c.x - pred.x, c.y - pred.y);
    }
    return cost;
  }

  function updateRoleMemory(role, hand, nowS) {
    const c = computePalmCentroid(hand.landmarks);
    const prev = roleMemory[role];
    let vx = 0;
    let vy = 0;
    if (prev) {
      const dt = nowS - prev.ts;
      if (dt >= 0.004 && dt <= MEMORY_TTL_S) {
        vx = Math.max(-3, Math.min(3, 0.6 * ((c.x - prev.x) / dt) + 0.4 * prev.vx));
        vy = Math.max(-3, Math.min(3, 0.6 * ((c.y - prev.y) / dt) + 0.4 * prev.vy));
      }
    }
    roleMemory[role] = { x: c.x, y: c.y, vx, vy, ts: nowS };
  }

  function assignRoles(hands, nowS) {
    ["left", "right"].forEach((role) => {
      if (roleMemory[role] && nowS - roleMemory[role].ts > MEMORY_TTL_S) {
        roleMemory[role] = null;
      }
    });

    if (!hands.length) return { left: null, right: null };

    if (hands.length === 1) {
      const hand = hands[0];
      const c = computePalmCentroid(hand.landmarks);
      const leftPred = predictedPos("left", nowS);
      const rightPred = predictedPos("right", nowS);
      let leftCost = assignmentCost(hand, "left", nowS);
      let rightCost = assignmentCost(hand, "right", nowS);

      if (leftPred && !rightPred && Math.hypot(c.x - leftPred.x, c.y - leftPred.y) < 0.22) {
        leftCost -= 0.35;
      } else if (rightPred && !leftPred && Math.hypot(c.x - rightPred.x, c.y - rightPred.y) < 0.22) {
        rightCost -= 0.35;
      }

      const chosen = leftCost <= rightCost ? "left" : "right";
      updateRoleMemory(chosen, hand, nowS);
      return {
        left: chosen === "left" ? hand : null,
        right: chosen === "right" ? hand : null
      };
    }

    const sorted = hands.slice().sort((a, b) => b.mpScore - a.mpScore).slice(0, 2);
    const [h0, h1] = sorted;
    const costA = assignmentCost(h0, "left", nowS) + assignmentCost(h1, "right", nowS);
    const costB = assignmentCost(h1, "left", nowS) + assignmentCost(h0, "right", nowS);
    const leftHand = costA <= costB ? h0 : h1;
    const rightHand = costA <= costB ? h1 : h0;
    updateRoleMemory("left", leftHand, nowS);
    updateRoleMemory("right", rightHand, nowS);
    return { left: leftHand, right: rightHand };
  }

  function buildFramePayload(assigned) {
    const leftPayload = { visible: false, index_tip: null, landmarks: null };
    if (assigned.left) {
      const lms = assigned.left.landmarks;
      leftPayload.visible = true;
      leftPayload.index_tip = { x: round4(clamp01(lms[INDEX_TIP].x)), y: round4(clamp01(lms[INDEX_TIP].y)) };
      leftPayload.landmarks = lms.map((p) => [round3(p.x), round3(p.y)]);
    }

    const rightPayload = {
      visible: false,
      wrist: null,
      thumb_tip: null,
      index_tip: null,
      pinch_distance: null,
      palm_size: null,
      landmarks: null
    };
    if (assigned.right) {
      const lms = assigned.right.landmarks;
      const palmSize = computePalmSize(lms);
      const rawPinch = dist2d(lms[THUMB_TIP], lms[INDEX_TIP]);
      rightPayload.visible = true;
      rightPayload.wrist = { x: round4(clamp01(lms[WRIST].x)), y: round4(clamp01(lms[WRIST].y)) };
      rightPayload.thumb_tip = { x: round4(clamp01(lms[THUMB_TIP].x)), y: round4(clamp01(lms[THUMB_TIP].y)) };
      rightPayload.index_tip = { x: round4(clamp01(lms[INDEX_TIP].x)), y: round4(clamp01(lms[INDEX_TIP].y)) };
      rightPayload.pinch_distance = round4(rawPinch / palmSize);
      rightPayload.palm_size = round4(palmSize);
      rightPayload.landmarks = lms.map((p) => [round3(p.x), round3(p.y)]);
    }

    return {
      timestamp: Date.now(),
      mode: "browser",
      left: leftPayload,
      right: rightPayload
    };
  }

  async function resolveModelUrl() {
    if (window.location.protocol === "http:" || window.location.protocol === "https:") {
      try {
        const res = await fetch(LOCAL_MODEL_URL, { method: "HEAD" });
        if (res.ok) return LOCAL_MODEL_URL;
      } catch (_err) {
        // Fall back to Google's official MediaPipe model CDN.
      }
    }
    return CDN_MODEL_URL;
  }

  async function ensureLandmarker() {
    if (landmarker) return landmarker;
    if (landmarkerPromise) return landmarkerPromise;

    landmarkerPromise = (async () => {
      const visionModule = await import(TASKS_VISION_CDN);
      const filesetResolver = await visionModule.FilesetResolver.forVisionTasks(WASM_ROOT);
      const modelUrl = await resolveModelUrl();
      const instance = await visionModule.HandLandmarker.createFromOptions(filesetResolver, {
        baseOptions: {
          modelAssetPath: modelUrl,
          delegate: "GPU"
        },
        runningMode: "VIDEO",
        numHands: 2,
        minHandDetectionConfidence: 0.5,
        minHandPresenceConfidence: 0.5,
        minTrackingConfidence: 0.5
      });
      landmarker = instance;
      return instance;
    })().catch(async (gpuErr) => {
      // Retry on CPU delegate if WebGL/GPU delegate is unavailable.
      try {
        const visionModule = await import(TASKS_VISION_CDN);
        const filesetResolver = await visionModule.FilesetResolver.forVisionTasks(WASM_ROOT);
        const modelUrl = await resolveModelUrl();
        const instance = await visionModule.HandLandmarker.createFromOptions(filesetResolver, {
          baseOptions: { modelAssetPath: modelUrl },
          runningMode: "VIDEO",
          numHands: 2,
          minHandDetectionConfidence: 0.5,
          minHandPresenceConfidence: 0.5,
          minTrackingConfidence: 0.5
        });
        landmarker = instance;
        return instance;
      } catch (_cpuErr) {
        landmarkerPromise = null;
        throw gpuErr;
      }
    });

    return landmarkerPromise;
  }

  function isSupported() {
    return Boolean(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  }

  async function start(options) {
    if (running) return true;
    if (!isSupported()) {
      throw new Error("Browser webcam API is unavailable on this page.");
    }

    const onFrame = options && typeof options.onFrame === "function" ? options.onFrame : null;
    const videoEl =
      document.getElementById("camera-video") ||
      document.getElementById("local-camera-video");
    if (!videoEl) {
      throw new Error("Camera video element not found.");
    }

    running = true;
    roleMemory.left = null;
    roleMemory.right = null;
    lastVideoTime = -1;

    try {
      const [stream, detector] = await Promise.all([
        navigator.mediaDevices.getUserMedia({
          video: { facingMode: "user", width: { ideal: 960 }, height: { ideal: 540 } },
          audio: false
        }),
        ensureLandmarker()
      ]);

      if (!running) {
        stream.getTracks().forEach((t) => t.stop());
        return false;
      }

      mediaStream = stream;
      videoEl.srcObject = stream;
      videoEl.hidden = false;
      await videoEl.play().catch(() => {});

      if (window.Habi && typeof window.Habi.refreshCameraUI === "function") {
        window.Habi.refreshCameraUI();
      }

      if (!mirrorCanvas) {
        mirrorCanvas = document.createElement("canvas");
        mirrorCtx = mirrorCanvas.getContext("2d", { willReadFrequently: false });
      }

      const loop = () => {
        if (!running) return;
        if (videoEl.readyState >= 2 && videoEl.videoWidth > 0 && videoEl.currentTime !== lastVideoTime) {
          lastVideoTime = videoEl.currentTime;
          const targetW = Math.min(640, videoEl.videoWidth);
          const targetH = Math.max(1, Math.round((videoEl.videoHeight / videoEl.videoWidth) * targetW));
          if (mirrorCanvas.width !== targetW || mirrorCanvas.height !== targetH) {
            mirrorCanvas.width = targetW;
            mirrorCanvas.height = targetH;
          }

          // Mirror horizontally before MediaPipe so coordinates and Left/Right labels match the mirrored display.
          mirrorCtx.save();
          mirrorCtx.scale(-1, 1);
          mirrorCtx.drawImage(videoEl, -targetW, 0, targetW, targetH);
          mirrorCtx.restore();

          const nowMs = Math.max(lastTimestampMs + 1, Math.round(performance.now()));
          lastTimestampMs = nowMs;

          const result = detector.detectForVideo(mirrorCanvas, nowMs);
          const detected = [];
          const allLms = result.landmarks || [];
          const allHandedness = result.handednesses || result.handedness || [];
          for (let i = 0; i < allLms.length; i += 1) {
            const cat = allHandedness[i] && allHandedness[i][0];
            detected.push({
              landmarks: allLms[i],
              mpLabel: cat ? cat.categoryName || "Left" : "Left",
              mpScore: cat ? Number(cat.score || 0.5) : 0.5
            });
          }

          const assigned = assignRoles(detected, nowMs / 1000);
          const payload = buildFramePayload(assigned);
          if (onFrame) {
            onFrame(payload);
          }
        }
        rafId = window.requestAnimationFrame(loop);
      };

      rafId = window.requestAnimationFrame(loop);
      return true;
    } catch (err) {
      stop();
      throw err;
    }
  }

  function stop() {
    running = false;
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (mediaStream) {
      mediaStream.getTracks().forEach((t) => t.stop());
      mediaStream = null;
    }
    const videoEl =
      document.getElementById("camera-video") ||
      document.getElementById("local-camera-video");
    if (videoEl) {
      videoEl.srcObject = null;
      videoEl.hidden = true;
    }
    roleMemory.left = null;
    roleMemory.right = null;
    if (window.Habi && typeof window.Habi.refreshCameraUI === "function") {
      window.Habi.refreshCameraUI();
    }
  }

  function isRunning() {
    return running;
  }

  window.HabiBrowserTracker = {
    isSupported,
    isRunning,
    start,
    stop
  };
})();
