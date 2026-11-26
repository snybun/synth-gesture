"""Simple webcam check: open camera, read one frame, then release it cleanly."""

from __future__ import annotations

import argparse
import platform
import sys
from typing import Any

import cv2


def open_camera(camera_index: int = 0) -> cv2.VideoCapture:
    """Open a VideoCapture device, preferring DirectShow on Windows."""
    if platform.system() == "Windows":
        cap = cv2.VideoCapture(camera_index, cv2.CAP_DSHOW)
        if cap.isOpened():
            return cap
        cap.release()
    return cv2.VideoCapture(camera_index)


def check_camera(camera_index: int = 0, capture_factory: Any = None) -> dict[str, Any]:
    """Open the webcam, read a single frame, release it, and return diagnostics."""
    factory = capture_factory or open_camera
    cap = factory(camera_index)
    try:
        if not cap.isOpened():
            return {
                "ok": False,
                "camera_index": camera_index,
                "error": f"Could not open camera at index {camera_index}.",
            }

        ok, frame = cap.read()
        if not ok or frame is None:
            return {
                "ok": False,
                "camera_index": camera_index,
                "error": f"Camera {camera_index} opened, but reading a frame failed.",
            }

        height, width = frame.shape[:2]
        channels = frame.shape[2] if frame.ndim == 3 else 1
        return {
            "ok": True,
            "camera_index": camera_index,
            "width": int(width),
            "height": int(height),
            "channels": int(channels),
        }
    finally:
        cap.release()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Check webcam access by opening the camera, reading one frame, and releasing it."
    )
    parser.add_argument(
        "--camera",
        type=int,
        default=0,
        help="Camera device index to test (default: 0).",
    )
    args = parser.parse_args(argv)

    result = check_camera(camera_index=args.camera)
    if result["ok"]:
        print(
            f"Camera check passed (index {result['camera_index']}): "
            f"read {result['width']}x{result['height']} frame ({result['channels']} channels) "
            "and released the webcam."
        )
        return 0

    print(f"Camera check failed: {result['error']}", file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
