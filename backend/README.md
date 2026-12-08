# Habi Hand-Tracking Backend

Python backend using **OpenCV** and **MediaPipe Hand Landmarker** to track both hands for Habi.

## Windows Setup (PowerShell)

Run these commands from the repository root (`synthgesture`):

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
pip install -r backend\requirements.txt
python backend\download_model.py
```

> Both `.venv/` and the downloaded model (`backend/models/hand_landmarker.task`) are listed in `.gitignore` and stay out of Git.

## Camera Check

Verify that OpenCV can open your webcam, read a frame, and release it:

```powershell
.\.venv\Scripts\python.exe backend\camera_check.py
```

To test a secondary camera index (for example, `1`):

```powershell
.\.venv\Scripts\python.exe backend\camera_check.py --camera 1
```

## Streaming Hand Data over WebSocket

Default endpoint: `ws://127.0.0.1:8765`

### Webcam Mode (with mirrored Left/Right preview)

```powershell
.\.venv\Scripts\python.exe backend\server.py --preview
```

Without preview window:

```powershell
.\.venv\Scripts\python.exe backend\server.py
```

### Simulated Mode (no webcam required)

Streams a repeating `move -> pinch -> release -> hand_loss` sequence:

```powershell
.\.venv\Scripts\python.exe backend\server.py --simulate
```

