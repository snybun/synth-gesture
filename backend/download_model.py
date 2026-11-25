"""Repeatable downloader for the MediaPipe Hand Landmarker model."""

from __future__ import annotations

import argparse
from pathlib import Path
import sys
import urllib.error
import urllib.request

MODEL_URL = (
    "https://storage.googleapis.com/mediapipe-models/hand_landmarker/"
    "hand_landmarker/float16/latest/hand_landmarker.task"
)
DEFAULT_MODEL_PATH = Path(__file__).resolve().parent / "models" / "hand_landmarker.task"
MIN_EXPECTED_BYTES = 1_000_000  # ~7.8 MB expected for float16 hand_landmarker.task


def download_model(
    destination: Path = DEFAULT_MODEL_PATH,
    url: str = MODEL_URL,
    force: bool = False,
) -> Path:
    """Download the MediaPipe Hand Landmarker task bundle if missing or forced."""
    destination = Path(destination)
    destination.parent.mkdir(parents=True, exist_ok=True)

    if destination.exists() and not force and destination.stat().st_size >= MIN_EXPECTED_BYTES:
        print(f"Model already present: {destination} ({destination.stat().st_size:,} bytes)")
        return destination

    tmp_path = destination.with_suffix(destination.suffix + ".part")
    print(f"Downloading MediaPipe Hand Landmarker model from:\n  {url}")
    try:
        with urllib.request.urlopen(url, timeout=60) as response, tmp_path.open("wb") as out:
            total = int(response.headers.get("Content-Length", "0") or 0)
            downloaded = 0
            while True:
                chunk = response.read(65536)
                if not chunk:
                    break
                out.write(chunk)
                downloaded += len(chunk)
        if downloaded < MIN_EXPECTED_BYTES:
            tmp_path.unlink(missing_ok=True)
            raise RuntimeError(
                f"Downloaded file is unexpectedly small ({downloaded} bytes); aborting."
            )
        tmp_path.replace(destination)
        size_mb = destination.stat().st_size / (1024 * 1024)
        expected_note = f" / {total / (1024 * 1024):.2f} MB" if total else ""
        print(f"Saved model to {destination} ({size_mb:.2f} MB{expected_note})")
        return destination
    except urllib.error.URLError as exc:
        tmp_path.unlink(missing_ok=True)
        raise RuntimeError(f"Failed to download hand model: {exc}") from exc


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Download the MediaPipe Hand Landmarker .task model."
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=DEFAULT_MODEL_PATH,
        help=f"Destination path (default: {DEFAULT_MODEL_PATH})",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="Re-download even if the model file already exists.",
    )
    args = parser.parse_args(argv)
    try:
        download_model(destination=args.output, force=args.force)
        return 0
    except Exception as exc:  # pragma: no cover - CLI error surface
        print(f"Error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
