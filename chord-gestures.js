(function () {
  "use strict";

  const WRIST = 0;
  const THUMB_MCP = 2;
  const THUMB_IP = 3;
  const THUMB_TIP = 4;
  const INDEX_MCP = 5;
  const INDEX_PIP = 6;
  const INDEX_TIP = 8;
  const MIDDLE_MCP = 9;
  const MIDDLE_PIP = 10;
  const MIDDLE_TIP = 12;
  const RING_MCP = 13;
  const RING_PIP = 14;
  const RING_TIP = 16;
  const PINKY_MCP = 17;
  const PINKY_PIP = 18;
  const PINKY_TIP = 20;

  function toPt(p) {
    if (Array.isArray(p)) {
      return { x: Number(p[0]), y: Number(p[1]) };
    }
    return { x: Number(p.x), y: Number(p.y) };
  }

  function dist(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  function isFingerUp(pts, mcpIdx, pipIdx, tipIdx) {
    const wrist = pts[WRIST];
    const mcp = pts[mcpIdx];
    const pip = pts[pipIdx];
    const tip = pts[tipIdx];
    return dist(wrist, tip) > dist(wrist, pip) * 1.12 && dist(mcp, tip) > dist(mcp, pip) * 1.16;
  }

  function isThumbOut(pts) {
    const palmSize = Math.max(
      0.5 * (dist(pts[WRIST], pts[MIDDLE_MCP]) + dist(pts[INDEX_MCP], pts[PINKY_MCP])),
      1e-4
    );
    const tipToPinky = dist(pts[THUMB_TIP], pts[PINKY_MCP]);
    const ipToPinky = dist(pts[THUMB_IP], pts[PINKY_MCP]);
    const tipToIndexMcp = dist(pts[THUMB_TIP], pts[INDEX_MCP]);
    const tipToThumbMcp = dist(pts[THUMB_TIP], pts[THUMB_MCP]);
    return (
      tipToPinky > ipToPinky * 1.1 &&
      tipToIndexMcp > palmSize * 0.52 &&
      tipToThumbMcp > palmSize * 0.42
    );
  }

  function detectFingerStates(rawLandmarks) {
    if (!Array.isArray(rawLandmarks) || rawLandmarks.length < 21) {
      return null;
    }
    const pts = rawLandmarks.map(toPt);
    return {
      thumb: isThumbOut(pts),
      index: isFingerUp(pts, INDEX_MCP, INDEX_PIP, INDEX_TIP),
      middle: isFingerUp(pts, MIDDLE_MCP, MIDDLE_PIP, MIDDLE_TIP),
      ring: isFingerUp(pts, RING_MCP, RING_PIP, RING_TIP),
      pinky: isFingerUp(pts, PINKY_MCP, PINKY_PIP, PINKY_TIP),
      pts
    };
  }

  function computeTiltDegrees(pts) {
    const dx = pts[MIDDLE_MCP].x - pts[WRIST].x;
    const dy = pts[WRIST].y - pts[MIDDLE_MCP].y;
    return Math.atan2(dx, Math.max(0.02, dy)) * (180 / Math.PI);
  }

  /**
   * Classify Left Hand gesture into scale degree [0..6] and quality ('minor'|'major').
   * 0: 1 finger (A)
   * 1: 2 fingers (B)
   * 2: 3 fingers (C#)
   * 3: 4 fingers (D)
   * 4: 5 fingers (E)
   * 5: rock-on (index + pinky, F#)
   * 6: ILY (thumb + index + pinky, G#)
   */
  function classifyLeftHand(rawLandmarks, previousQuality) {
    const f = detectFingerStates(rawLandmarks);
    if (!f) return null;

    let degree = null;
    if (f.index && !f.middle && !f.ring && f.pinky) {
      degree = f.thumb ? 6 : 5;
    } else if (f.index && f.middle && f.ring && f.pinky) {
      degree = f.thumb ? 4 : 3;
    } else if (f.index && f.middle && f.ring && !f.pinky) {
      degree = 2;
    } else if (f.index && f.middle && !f.ring && !f.pinky) {
      degree = 1;
    } else if (f.index && !f.middle && !f.ring && !f.pinky) {
      degree = 0;
    }

    const tiltDeg = computeTiltDegrees(f.pts);
    let quality = previousQuality === "minor" ? "minor" : "major";
    if (tiltDeg <= -12) {
      quality = "minor";
    } else if (tiltDeg >= 8) {
      quality = "major";
    }

    return {
      degree,
      quality,
      tiltDeg: Math.round(tiltDeg * 10) / 10,
      fingers: {
        thumb: f.thumb,
        index: f.index,
        middle: f.middle,
        ring: f.ring,
        pinky: f.pinky
      }
    };
  }

  /**
   * Classify Right Hand gesture into chord voicing ('root'|'first'|'maj7'|'dom7')
   * and octave ('low' when thumb is extended out, 'high' when thumb is tucked).
   */
  function classifyRightHand(rawLandmarks) {
    const f = detectFingerStates(rawLandmarks);
    if (!f) return null;

    const count =
      (f.index ? 1 : 0) +
      (f.middle ? 1 : 0) +
      (f.ring ? 1 : 0) +
      (f.pinky ? 1 : 0);

    let voicing = null;
    if (count === 1 && f.index) {
      voicing = "root";
    } else if (count === 2 && f.index && f.middle) {
      voicing = "first";
    } else if (count === 3 && f.index && f.middle && f.ring) {
      voicing = "maj7";
    } else if (count === 4) {
      voicing = "dom7";
    }

    const octave = f.thumb ? "low" : "high";

    return {
      voicing,
      octave,
      fingerCount: count,
      fingers: {
        thumb: f.thumb,
        index: f.index,
        middle: f.middle,
        ring: f.ring,
        pinky: f.pinky
      }
    };
  }

  function createSmoother(requiredFrames) {
    const threshold = Math.max(1, Number(requiredFrames) || 2);
    let committed = null;
    let candidate = null;
    let count = 0;

    return {
      update(value) {
        if (value === committed) {
          candidate = value;
          count = threshold;
          return committed;
        }
        if (value === candidate) {
          count += 1;
        } else {
          candidate = value;
          count = 1;
        }
        if (count >= threshold) {
          committed = candidate;
        }
        return committed;
      },
      reset(initial) {
        committed = initial === undefined ? null : initial;
        candidate = committed;
        count = 0;
      },
      get() {
        return committed;
      }
    };
  }

  window.HabiChordGestures = {
    detectFingerStates,
    classifyLeftHand,
    classifyRightHand,
    createSmoother
  };
})();
