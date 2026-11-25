"""Localhost WebSocket server streaming Habi hand-tracking data (webcam or simulated)."""

from __future__ import annotations

import argparse
import asyncio
import base64
import json
from pathlib import Path
import sys
import threading
import time
from typing import Any

import cv2
import websockets

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from backend.camera_check import open_camera
from backend.download_model import DEFAULT_MODEL_PATH
from backend.tracker import HandTracker, draw_preview_overlay


def encode_camera_frame(frame_bgr: Any, max_width: int = 640, quality: int = 65) -> str | None:
    """Resize and JPEG-encode a mirrored BGR frame to base64 for browser display."""
    if frame_bgr is None:
        return None
    h, w = frame_bgr.shape[:2]
    if w > max_width:
        scale = max_width / float(w)
        frame_bgr = cv2.resize(frame_bgr, (max_width, max(1, int(round(h * scale)))), interpolation=cv2.INTER_AREA)
    ok, buf = cv2.imencode(".jpg", frame_bgr, [int(cv2.IMWRITE_JPEG_QUALITY), int(quality)])
    if not ok:
        return None
    return base64.b64encode(buf.tobytes()).decode("ascii")


def _lerp(a: float, b: float, t: float) -> float:
    clamped = max(0.0, min(1.0, t))
    return a + (b - a) * clamped


def build_simulated_sequence(fps: int = 30) -> list[dict[str, Any]]:
    """Build one deterministic move -> pinch -> release -> hand_loss cycle."""
    fps = max(5, int(fps))
    frames: list[dict[str, Any]] = []

    move_frames = max(6, int(round(fps * 1.2)))
    pinch_frames = max(6, int(round(fps * 1.0)))
    release_frames = max(6, int(round(fps * 0.8)))
    loss_half = max(4, int(round(fps * 0.5)))

    # Phase 1: move — left index fingertip sweeps across lanes while right hand is open
    for i in range(move_frames):
        t = i / max(1, move_frames - 1)
        left_x = round(_lerp(0.12, 0.52, t), 4)
        left_y = round(0.48 - 0.04 * (t * (1.0 - t) * 4.0), 4)
        pinch_val = round(_lerp(0.86, 0.78, t), 4)
        spread = pinch_val * 0.09
        frames.append(
            {
                "mode": "simulated",
                "phase": "move",
                "left": {
                    "visible": True,
                    "index_tip": {"x": left_x, "y": left_y},
                    "landmarks": None,
                },
                "right": {
                    "visible": True,
                    "wrist": {"x": 0.74, "y": 0.62},
                    "thumb_tip": {"x": round(0.74 - spread, 4), "y": 0.45},
                    "index_tip": {"x": round(0.74 + spread, 4), "y": 0.42},
                    "pinch_distance": pinch_val,
                    "palm_size": 0.18,
                    "landmarks": None,
                },
            }
        )

    # Phase 2: pinch — right thumb and index pinch smoothly and hold
    for i in range(pinch_frames):
        t = i / max(1, pinch_frames - 1)
        pinch_val = round(_lerp(0.76, 0.18, min(1.0, t * 2.5)), 4)
        spread = pinch_val * 0.09
        frames.append(
            {
                "mode": "simulated",
                "phase": "pinch",
                "left": {
                    "visible": True,
                    "index_tip": {"x": round(_lerp(0.52, 0.32, t), 4), "y": 0.47},
                    "landmarks": None,
                },
                "right": {
                    "visible": True,
                    "wrist": {"x": 0.74, "y": 0.61},
                    "thumb_tip": {"x": round(0.74 - spread, 4), "y": 0.44},
                    "index_tip": {"x": round(0.74 + spread, 4), "y": 0.43},
                    "pinch_distance": pinch_val,
                    "palm_size": 0.18,
                    "landmarks": None,
                },
            }
        )

    # Phase 3: release — right thumb and index open back up
    for i in range(release_frames):
        t = i / max(1, release_frames - 1)
        pinch_val = round(_lerp(0.18, 0.86, t), 4)
        spread = pinch_val * 0.09
        frames.append(
            {
                "mode": "simulated",
                "phase": "release",
                "left": {
                    "visible": True,
                    "index_tip": {"x": 0.32, "y": 0.47},
                    "landmarks": None,
                },
                "right": {
                    "visible": True,
                    "wrist": {"x": 0.74, "y": 0.62},
                    "thumb_tip": {"x": round(0.74 - spread, 4), "y": 0.45},
                    "index_tip": {"x": round(0.74 + spread, 4), "y": 0.42},
                    "pinch_distance": pinch_val,
                    "palm_size": 0.18,
                    "landmarks": None,
                },
            }
        )

    # Phase 4a: hand_loss — right hand leaves frame while left hand stays visible
    for _ in range(loss_half):
        frames.append(
            {
                "mode": "simulated",
                "phase": "hand_loss",
                "left": {
                    "visible": True,
                    "index_tip": {"x": 0.32, "y": 0.48},
                },
                "right": {
                    "visible": False,
                    "wrist": None,
                    "pinch_distance": None,
                    "palm_size": None,
                },
            }
        )

    # Phase 4b: hand_loss — both hands leave frame
    for _ in range(loss_half):
        frames.append(
            {
                "mode": "simulated",
                "phase": "hand_loss",
                "left": {
                    "visible": False,
                    "index_tip": None,
                },
                "right": {
                    "visible": False,
                    "wrist": None,
                    "pinch_distance": None,
                    "palm_size": None,
                },
            }
        )

    return frames


async def run_simulated_server(
    host: str = "127.0.0.1",
    port: int = 8765,
    fps: int = 30,
    once: bool = False,
) -> None:
    """Serve simulated move -> pinch -> release -> hand_loss sequence over WebSocket."""
    sequence = build_simulated_sequence(fps=fps)
    interval = 1.0 / max(5, int(fps))

    async def handle_client(websocket: Any) -> None:
        try:
            while True:
                for template in sequence:
                    payload = {
                        "timestamp": int(time.time() * 1000),
                        **template,
                    }
                    await websocket.send(json.dumps(payload))
                    await asyncio.sleep(interval)
                if once:
                    break
        except websockets.ConnectionClosed:
            pass

    async with websockets.serve(handle_client, host, port):
        print(
            f"Habi hand server running in SIMULATED mode at ws://{host}:{port} "
            f"({fps} fps, Ctrl+C to stop)"
        )
        await asyncio.Future()


class _Broadcaster:
    """Thread-safe broadcaster from the OpenCV loop to connected WebSocket clients."""

    def __init__(self, loop: asyncio.AbstractEventLoop) -> None:
        self.loop = loop
        self.clients: set[Any] = set()
        self.latest_json: str | None = None

    async def register(self, websocket: Any) -> None:
        self.clients.add(websocket)
        try:
            if self.latest_json is not None:
                await websocket.send(self.latest_json)
            await websocket.wait_closed()
        except websockets.ConnectionClosed:
            pass
        finally:
            self.clients.discard(websocket)

    async def _send_all(self, message: str) -> None:
        self.latest_json = message
        if not self.clients:
            return
        stale: list[Any] = []
        for ws in list(self.clients):
            try:
                await ws.send(message)
            except websockets.ConnectionClosed:
                stale.append(ws)
        for ws in stale:
            self.clients.discard(ws)

    def publish_threadsafe(self, payload: dict[str, Any]) -> None:
        message = json.dumps(payload)
        if not self.loop.is_closed():
            asyncio.run_coroutine_threadsafe(self._send_all(message), self.loop)


def run_webcam_server(
    host: str = "127.0.0.1",
    port: int = 8765,
    camera_index: int = 0,
    preview: bool = False,
    stream_video: bool = True,
    model_path: Path = DEFAULT_MODEL_PATH,
) -> int:
    """Run live webcam MediaPipe tracking and stream metrics (+ live camera video) over WebSocket."""
    cap = open_camera(camera_index)
    if not cap.isOpened():
        cap.release()
        print(f"Error: could not open camera at index {camera_index}.", file=sys.stderr)
        return 1

    loop = asyncio.new_event_loop()
    broadcaster = _Broadcaster(loop)
    server_ready = threading.Event()
    server_error: list[BaseException] = []
    stop_future: asyncio.Future[None] | None = None

    def _ws_thread() -> None:
        nonlocal stop_future
        asyncio.set_event_loop(loop)

        async def _serve() -> None:
            nonlocal stop_future
            stop_future = loop.create_future()
            try:
                async with websockets.serve(broadcaster.register, host, port):
                    server_ready.set()
                    await stop_future
            except BaseException as exc:
                server_error.append(exc)
                server_ready.set()

        loop.run_until_complete(_serve())
        loop.close()

    ws_thread = threading.Thread(target=_ws_thread, daemon=True)
    ws_thread.start()
    server_ready.wait(timeout=10.0)
    if server_error:
        cap.release()
        print(f"Error starting WebSocket server: {server_error[0]}", file=sys.stderr)
        return 1

    window_name = "Habi Hand Tracker (Mirrored)"
    try:
        with HandTracker(model_path=model_path) as tracker:
            preview_note = " with mirrored preview (press Q or Esc to quit)" if preview else " (Ctrl+C to stop)"
            print(
                f"Habi hand server running in WEBCAM mode (camera {camera_index}) "
                f"at ws://{host}:{port}{preview_note}"
            )
            while True:
                ok, frame = cap.read()
                if not ok or frame is None:
                    print("Warning: failed to read frame from webcam.", file=sys.stderr)
                    break

                metrics, assigned, display_frame = tracker.process_frame(frame, mirror=True)
                if stream_video and broadcaster.clients:
                    encoded = encode_camera_frame(display_frame)
                    if encoded is not None:
                        metrics["frame"] = encoded
                broadcaster.publish_threadsafe(metrics)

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
        if stop_future is not None and not loop.is_closed():
            loop.call_soon_threadsafe(lambda: not stop_future.done() and stop_future.set_result(None))
        ws_thread.join(timeout=3.0)
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Stream Habi two-hand tracking values over a localhost WebSocket."
    )
    parser.add_argument("--host", default="127.0.0.1", help="WebSocket host (default: 127.0.0.1).")
    parser.add_argument("--port", type=int, default=8765, help="WebSocket port (default: 8765).")
    parser.add_argument("--camera", type=int, default=0, help="Camera index for webcam mode (default: 0).")
    parser.add_argument(
        "--preview",
        action="store_true",
        help="Also show a local OpenCV mirrored preview window with Left and Right labels.",
    )
    parser.add_argument(
        "--no-video",
        action="store_true",
        help="Disable streaming live webcam frames to the browser UI.",
    )
    parser.add_argument(
        "--simulate",
        action="store_true",
        help="Stream a simulated move -> pinch -> release -> hand_loss sequence without a webcam.",
    )
    parser.add_argument(
        "--fps",
        type=int,
        default=30,
        help="Frame rate in simulated mode (default: 30).",
    )
    parser.add_argument(
        "--once",
        action="store_true",
        help="In simulated mode, send one full sequence per client and close.",
    )
    parser.add_argument(
        "--model",
        type=Path,
        default=DEFAULT_MODEL_PATH,
        help=f"Path to MediaPipe hand_landmarker.task (default: {DEFAULT_MODEL_PATH}).",
    )
    args = parser.parse_args(argv)

    if args.simulate:
        try:
            asyncio.run(
                run_simulated_server(
                    host=args.host,
                    port=args.port,
                    fps=args.fps,
                    once=args.once,
                )
            )
        except KeyboardInterrupt:
            pass
        return 0

    return run_webcam_server(
        host=args.host,
        port=args.port,
        camera_index=args.camera,
        preview=args.preview,
        stream_video=not args.no_video,
        model_path=args.model,
    )


if __name__ == "__main__":
    raise SystemExit(main())
