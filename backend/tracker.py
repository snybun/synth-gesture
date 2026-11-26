"""Two-hand MediaPipe Hand Landmarker tracker with role consistency and mirrored preview."""

from __future__ import annotations

import argparse
from dataclasses import dataclass
import math
from pathlib import Path
import sys
import time
from typing import Any, Sequence

import cv2
import mediapipe as mp
from mediapipe.tasks import python as mp_python
from mediapipe.tasks.python import vision as mp_vision

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from backend.camera_check import open_camera
from backend.download_model import DEFAULT_MODEL_PATH, download_model

# MediaPipe 21-point hand landmark indices
WRIST = 0
THUMB_TIP = 4
INDEX_MCP = 5
INDEX_TIP = 8
MIDDLE_MCP = 9
PINKY_MCP = 17

HAND_CONNECTIONS: tuple[tuple[int, int], ...] = (
    (0, 1), (1, 2), (2, 3), (3, 4),
    (0, 5), (5, 6), (6, 7), (7, 8),
    (5, 9), (9, 10), (10, 11), (11, 12),
    (9, 13), (13, 14), (14, 15), (15, 16),
    (13, 17), (17, 18), (18, 19), (19, 20),
    (0, 17),
)


@dataclass
class DetectedHand:
    """Single detected hand from MediaPipe."""

    landmarks: Sequence[Any]
    mp_label: str  # "Left" or "Right"
    mp_score: float


@dataclass
class _RoleMemory:
    x: float
    y: float
    vx: float
    vy: float
    timestamp_s: float


def _dist2d(a: Any, b: Any) -> float:
    return math.hypot(float(a.x) - float(b.x), float(a.y) - float(b.y))


def compute_palm_centroid(landmarks: Sequence[Any]) -> tuple[float, float]:
    """Compute a stable palm center from wrist and MCP joints."""
    anchors = (landmarks[WRIST], landmarks[INDEX_MCP], landmarks[MIDDLE_MCP], landmarks[PINKY_MCP])
    cx = sum(float(p.x) for p in anchors) / len(anchors)
    cy = sum(float(p.y) for p in anchors) / len(anchors)
    return cx, cy


def compute_palm_size(landmarks: Sequence[Any]) -> float:
    """Return scale-invariant palm size blending wrist-to-middle-MCP and palm width."""
    palm_length = _dist2d(landmarks[WRIST], landmarks[MIDDLE_MCP])
    palm_width = _dist2d(landmarks[INDEX_MCP], landmarks[PINKY_MCP])
    return max(0.5 * (palm_length + palm_width), 1e-4)


def compute_normalized_pinch(landmarks: Sequence[Any]) -> tuple[float, float]:
    """Compute thumb-to-index tip distance normalized by palm size."""
    palm_size = compute_palm_size(landmarks)
    raw_pinch = _dist2d(landmarks[THUMB_TIP], landmarks[INDEX_TIP])
    return raw_pinch / palm_size, palm_size


class HandRoleTracker:
    """Keep Left and Right hand roles consistent across crossings and hand loss.

    Combines MediaPipe's anatomical handedness probabilities with short-term
    spatial/velocity continuity so crossing hands or one hand leaving the frame
    never flips the remaining hand's role.
    """

    def __init__(
        self,
        memory_ttl_s: float = 0.9,
        handedness_weight: float = 0.65,
        continuity_weight: float = 2.4,
    ) -> None:
        self.memory_ttl_s = memory_ttl_s
        self.handedness_weight = handedness_weight
        self.continuity_weight = continuity_weight
        self._memory: dict[str, _RoleMemory] = {}

    def reset(self) -> None:
        self._memory.clear()

    @staticmethod
    def _mp_role_prob(hand: DetectedHand, role: str) -> float:
        score = max(0.5, min(0.99, float(hand.mp_score)))
        if hand.mp_label.strip().lower() == role:
            return score
        return 1.0 - score

    def _predicted_position(self, role: str, timestamp_s: float) -> tuple[float, float] | None:
        mem = self._memory.get(role)
        if mem is None:
            return None
        dt = timestamp_s - mem.timestamp_s
        if dt < 0 or dt > self.memory_ttl_s:
            return None
        dt_pred = min(dt, 0.12)
        return mem.x + mem.vx * dt_pred, mem.y + mem.vy * dt_pred

    def _assignment_cost(self, hand: DetectedHand, role: str, timestamp_s: float) -> float:
        prob = self._mp_role_prob(hand, role)
        cost = self.handedness_weight * (1.0 - prob)

        pred = self._predicted_position(role, timestamp_s)
        if pred is not None:
            cx, cy = compute_palm_centroid(hand.landmarks)
            dist = math.hypot(cx - pred[0], cy - pred[1])
            cost += self.continuity_weight * dist
        return cost

    def _update_memory(self, role: str, hand: DetectedHand, timestamp_s: float) -> None:
        cx, cy = compute_palm_centroid(hand.landmarks)
        prev = self._memory.get(role)
        vx, vy = 0.0, 0.0
        if prev is not None:
            dt = timestamp_s - prev.timestamp_s
            if 0.004 <= dt <= self.memory_ttl_s:
                raw_vx = (cx - prev.x) / dt
                raw_vy = (cy - prev.y) / dt
                # Blend velocity smoothly and clamp spikes
                vx = max(-3.0, min(3.0, 0.6 * raw_vx + 0.4 * prev.vx))
                vy = max(-3.0, min(3.0, 0.6 * raw_vy + 0.4 * prev.vy))
        self._memory[role] = _RoleMemory(x=cx, y=cy, vx=vx, vy=vy, timestamp_s=timestamp_s)

    def assign(
        self,
        hands: Sequence[DetectedHand],
        timestamp_s: float | None = None,
    ) -> dict[str, DetectedHand | None]:
        """Assign detected hands to consistent 'left' and 'right' roles."""
        now_s = time.monotonic() if timestamp_s is None else float(timestamp_s)

        # Expire stale role memories
        for role in list(self._memory.keys()):
            if now_s - self._memory[role].timestamp_s > self.memory_ttl_s:
                del self._memory[role]

        if not hands:
            return {"left": None, "right": None}

        if len(hands) == 1:
            hand = hands[0]
            cx, cy = compute_palm_centroid(hand.landmarks)
            left_pred = self._predicted_position("left", now_s)
            right_pred = self._predicted_position("right", now_s)

            # Compare combined handedness + spatial continuity for each role
            left_cost = self._assignment_cost(hand, "left", now_s)
            right_cost = self._assignment_cost(hand, "right", now_s)

            # If only one role has active continuity memory and the hand is far
            # from it while strongly classified as the other hand, don't let
            # missing-memory bias pull the wrong hand in.
            if left_pred is not None and right_pred is None:
                left_dist = math.hypot(cx - left_pred[0], cy - left_pred[1])
                if left_dist < 0.22:
                    left_cost -= 0.35
            elif right_pred is not None and left_pred is None:
                right_dist = math.hypot(cx - right_pred[0], cy - right_pred[1])
                if right_dist < 0.22:
                    right_cost -= 0.35

            chosen = "left" if left_cost <= right_cost else "right"
            self._update_memory(chosen, hand, now_s)
            return {
                "left": hand if chosen == "left" else None,
                "right": hand if chosen == "right" else None,
            }

        # Two (or more) hands: take the two highest-confidence detections and find
        # the globally optimal 1-to-1 Left/Right pairing.
        candidates = sorted(hands, key=lambda h: float(h.mp_score), reverse=True)[:2]
        h0, h1 = candidates[0], candidates[1]

        cost_a = self._assignment_cost(h0, "left", now_s) + self._assignment_cost(h1, "right", now_s)
        cost_b = self._assignment_cost(h1, "left", now_s) + self._assignment_cost(h0, "right", now_s)

        if cost_a <= cost_b:
            left_hand, right_hand = h0, h1
        else:
            left_hand, right_hand = h1, h0

        self._update_memory("left", left_hand, now_s)
        self._update_memory("right", right_hand, now_s)
        return {"left": left_hand, "right": right_hand}


def _round_coord(val: float) -> float:
    return round(max(0.0, min(1.0, float(val))), 4)


def _serialize_landmarks(landmarks: Sequence[Any]) -> list[list[float]]:
    """Serialize 21 normalized hand landmarks as compact [x, y] pairs."""
    return [[round(max(0.0, min(1.0, float(p.x))), 3), round(max(0.0, min(1.0, float(p.y))), 3)] for p in landmarks]


def extract_hand_metrics(
    left_hand: DetectedHand | None,
    right_hand: DetectedHand | None,
    timestamp_ms: int | None = None,
    mode: str = "webcam",
) -> dict[str, Any]:
    """Build the standardized tracking payload for both hands."""
    ts = int(time.time() * 1000) if timestamp_ms is None else int(timestamp_ms)

    left_payload: dict[str, Any] = {
        "visible": False,
        "index_tip": None,
        "landmarks": None,
    }
    if left_hand is not None:
        tip = left_hand.landmarks[INDEX_TIP]
        left_payload = {
            "visible": True,
            "index_tip": {
                "x": _round_coord(tip.x),
                "y": _round_coord(tip.y),
            },
            "landmarks": _serialize_landmarks(left_hand.landmarks),
        }

    right_payload: dict[str, Any] = {
        "visible": False,
        "wrist": None,
        "thumb_tip": None,
        "index_tip": None,
        "pinch_distance": None,
        "palm_size": None,
        "landmarks": None,
    }
    if right_hand is not None:
        wrist = right_hand.landmarks[WRIST]
        thumb_tip = right_hand.landmarks[THUMB_TIP]
        index_tip = right_hand.landmarks[INDEX_TIP]
        norm_pinch, palm_size = compute_normalized_pinch(right_hand.landmarks)
        right_payload = {
            "visible": True,
            "wrist": {
                "x": _round_coord(wrist.x),
                "y": _round_coord(wrist.y),
            },
            "thumb_tip": {
                "x": _round_coord(thumb_tip.x),
                "y": _round_coord(thumb_tip.y),
            },
            "index_tip": {
                "x": _round_coord(index_tip.x),
                "y": _round_coord(index_tip.y),
            },
            "pinch_distance": round(float(norm_pinch), 4),
            "palm_size": round(float(palm_size), 4),
            "landmarks": _serialize_landmarks(right_hand.landmarks),
        }

    return {
        "timestamp": ts,
        "mode": mode,
        "left": left_payload,
        "right": right_payload,
    }


def draw_preview_overlay(
    frame_bgr: Any,
    assigned: dict[str, DetectedHand | None],
    metrics: dict[str, Any],
) -> Any:
    """Draw mirrored preview landmarks, Left/Right labels, and tracked metrics."""
    height, width = frame_bgr.shape[:2]

    role_styles = {
        "left": ("Left", (56, 81, 196)),   # BGR terracotta
        "right": ("Right", (138, 92, 54)),  # BGR indigo
    }

    for role, (label, color) in role_styles.items():
        hand = assigned.get(role)
        if hand is None:
            continue
        lms = hand.landmarks

        # Draw skeleton connections
        for start_idx, end_idx in HAND_CONNECTIONS:
            p1 = (int(lms[start_idx].x * width), int(lms[start_idx].y * height))
            p2 = (int(lms[end_idx].x * width), int(lms[end_idx].y * height))
            cv2.line(frame_bgr, p1, p2, color, 2, cv2.LINE_AA)

        for lm in lms:
            pt = (int(lm.x * width), int(lm.y * height))
            cv2.circle(frame_bgr, pt, 3, (246, 241, 231), -1, cv2.LINE_AA)
            cv2.circle(frame_bgr, pt, 3, color, 1, cv2.LINE_AA)

        # Anchor label near top of hand bounding box
        min_x = int(min(lm.x for lm in lms) * width)
        min_y = int(min(lm.y for lm in lms) * height)
        tag_x = max(8, min(width - 110, min_x))
        tag_y = max(32, min_y - 12)
        cv2.rectangle(frame_bgr, (tag_x - 6, tag_y - 22), (tag_x + 76, tag_y + 6), color, -1)
        cv2.putText(
            frame_bgr,
            label,
            (tag_x, tag_y),
            cv2.FONT_HERSHEY_SIMPLEX,
            0.65,
            (246, 241, 231),
            2,
            cv2.LINE_AA,
        )

        # Highlight role-specific tracked points
        if role == "left":
            tip = lms[INDEX_TIP]
            tip_px = (int(tip.x * width), int(tip.y * height))
            cv2.circle(frame_bgr, tip_px, 10, (56, 81, 196), 2, cv2.LINE_AA)
            cv2.circle(frame_bgr, tip_px, 4, (246, 241, 231), -1, cv2.LINE_AA)
        else:
            wrist = lms[WRIST]
            wrist_px = (int(wrist.x * width), int(wrist.y * height))
            cv2.circle(frame_bgr, wrist_px, 9, (138, 92, 54), 2, cv2.LINE_AA)

            thumb_px = (int(lms[THUMB_TIP].x * width), int(lms[THUMB_TIP].y * height))
            index_px = (int(lms[INDEX_TIP].x * width), int(lms[INDEX_TIP].y * height))
            cv2.line(frame_bgr, thumb_px, index_px, (30, 122, 184), 3, cv2.LINE_AA)
            cv2.circle(frame_bgr, thumb_px, 6, (30, 122, 184), -1, cv2.LINE_AA)
            cv2.circle(frame_bgr, index_px, 6, (30, 122, 184), -1, cv2.LINE_AA)

    # Top status HUD
    cv2.rectangle(frame_bgr, (0, 0), (width, 36), (32, 38, 47), -1)
    left_info = metrics["left"]
    right_info = metrics["right"]
    left_str = (
        f"L idx:({left_info['index_tip']['x']:.2f},{left_info['index_tip']['y']:.2f})"
        if left_info["visible"]
        else "L: --"
    )
    right_str = (
        f"R wrist:({right_info['wrist']['x']:.2f},{right_info['wrist']['y']:.2f}) "
        f"pinch:{right_info['pinch_distance']:.2f}"
        if right_info["visible"]
        else "R: --"
    )
    cv2.putText(
        frame_bgr,
        f"Habi Tracker | {left_str} | {right_str} | Q/Esc quit",
        (10, 24),
        cv2.FONT_HERSHEY_SIMPLEX,
        0.5,
        (231, 241, 246),
        1,
        cv2.LINE_AA,
    )
    return frame_bgr


class HandTracker:
    """MediaPipe Hand Landmarker wrapper producing consistent two-hand metrics."""

    def __init__(
        self,
        model_path: Path = DEFAULT_MODEL_PATH,
        min_detection_confidence: float = 0.5,
        min_presence_confidence: float = 0.5,
        min_tracking_confidence: float = 0.5,
    ) -> None:
        self.model_path = Path(model_path)
        if not self.model_path.exists():
            download_model(self.model_path)

        options = mp_vision.HandLandmarkerOptions(
            base_options=mp_python.BaseOptions(model_asset_path=str(self.model_path)),
            running_mode=mp_vision.RunningMode.VIDEO,
            num_hands=2,
            min_hand_detection_confidence=min_detection_confidence,
            min_hand_presence_confidence=min_presence_confidence,
            min_tracking_confidence=min_tracking_confidence,
        )
        self._landmarker = mp_vision.HandLandmarker.create_from_options(options)
        self._role_tracker = HandRoleTracker()
        self._last_video_ts_ms = -1

    def close(self) -> None:
        self._landmarker.close()

    def __enter__(self) -> "HandTracker":
        return self

    def __exit__(self, *_args: Any) -> None:
        self.close()

    def process_frame(
        self,
        frame_bgr: Any,
        mirror: bool = True,
        timestamp_ms: int | None = None,
    ) -> tuple[dict[str, Any], dict[str, DetectedHand | None], Any]:
        """Process a BGR camera frame and return (metrics, assigned_hands, display_frame)."""
        display_frame = cv2.flip(frame_bgr, 1) if mirror else frame_bgr.copy()
        rgb = cv2.cvtColor(display_frame, cv2.COLOR_BGR2RGB)
        mp_image = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)

        now_ms = int(time.time() * 1000) if timestamp_ms is None else int(timestamp_ms)
        video_ts = max(self._last_video_ts_ms + 1, int(time.monotonic() * 1000))
        self._last_video_ts_ms = video_ts

        result = self._landmarker.detect_for_video(mp_image, video_ts)
        detected: list[DetectedHand] = []
        hand_landmarks_list = result.hand_landmarks or []
        handedness_list = result.handedness or []

        for idx, lms in enumerate(hand_landmarks_list):
            label = "Left"
            score = 0.5
            if idx < len(handedness_list) and handedness_list[idx]:
                cat = handedness_list[idx][0]
                label = cat.category_name or label
                score = float(cat.score)
            detected.append(DetectedHand(landmarks=lms, mp_label=label, mp_score=score))

        assigned = self._role_tracker.assign(detected, timestamp_s=video_ts / 1000.0)
        metrics = extract_hand_metrics(
            left_hand=assigned["left"],
            right_hand=assigned["right"],
            timestamp_ms=now_ms,
            mode="webcam",
        )
        return metrics, assigned, display_frame


def run_webcam_tracker(
    camera_index: int = 0,
    preview: bool = False,
    model_path: Path = DEFAULT_MODEL_PATH,
) -> int:
    """Run local webcam tracking loop with optional mirrored preview."""
    cap = open_camera(camera_index)
    if not cap.isOpened():
        cap.release()
        print(f"Error: could not open camera at index {camera_index}.", file=sys.stderr)
        return 1

    window_name = "Habi Hand Tracker (Mirrored)"
    try:
        with HandTracker(model_path=model_path) as tracker:
            print(
                f"Tracking hands from camera {camera_index}"
                + (" (mirrored preview open; press Q or Esc to quit)" if preview else " (Ctrl+C to stop)")
            )
            while True:
                ok, frame = cap.read()
                if not ok or frame is None:
                    print("Warning: failed to read frame from webcam.", file=sys.stderr)
                    break

                metrics, assigned, display_frame = tracker.process_frame(frame, mirror=True)
                if preview:
                    draw_preview_overlay(display_frame, assigned, metrics)
                    cv2.imshow(window_name, display_frame)
                    key = cv2.waitKey(1) & 0xFF
                    if key in (ord("q"), ord("Q"), 27):
                        break
    except KeyboardInterrupt:
        pass
    finally:
        cap.release()
        if preview:
            cv2.destroyAllWindows()
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Habi two-hand MediaPipe tracker.")
    parser.add_argument("--camera", type=int, default=0, help="Camera index (default: 0).")
    parser.add_argument(
        "--preview",
        action="store_true",
        help="Show a mirrored preview window with Left and Right labels.",
    )
    parser.add_argument(
        "--model",
        type=Path,
        default=DEFAULT_MODEL_PATH,
        help=f"Path to MediaPipe hand_landmarker.task (default: {DEFAULT_MODEL_PATH}).",
    )
    args = parser.parse_args(argv)
    return run_webcam_tracker(
        camera_index=args.camera,
        preview=args.preview,
        model_path=args.model,
    )


if __name__ == "__main__":
    raise SystemExit(main())
