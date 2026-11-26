# Habi — Two-Hand Gesture Synthesizer

Habi is a modern weaving-loom synthesizer built with plain HTML, CSS, JavaScript (Web Audio API), and a Python OpenCV + MediaPipe Hand Landmarker backend.

> **How to play:** Move your left hand to choose a note. Pinch your right hand to play.

## Quick Start (Windows PowerShell)

Run all commands from the repository root (`c:\Users\Mark\Desktop\synthgesture`).

### 1. Start the Frontend (Works With or Without the Python Server!)

```powershell
python -m http.server 8000
```

Open **http://localhost:8000** in your browser:
- Click **Enable Sound** and play immediately with your keyboard (`A`, `S`, `D`, `F`, `G`) or by pressing and holding the colored lanes (`C`, `D`, `E`, `G`, `A`).
- Click **Start Tracking** — if the Python tracker isn't running, Habi automatically switches to **in-browser webcam + MediaPipe hand tracking** (`Live (Browser)`), showing your mirrored camera right behind the translucent `C D E G A` lanes with no Python backend needed!
- Click **Guide** to show the floating **LEFT HAND** and **RIGHT HAND** reference cards.

### 2. First-Time Python Tracker Setup

Create the virtual environment, install dependencies, and download the MediaPipe Hand Landmarker model (both `.venv/` and `*.task` stay out of Git):

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe backend\download_model.py
```

Optional webcam check (opens camera, reads one frame, then releases it):

```powershell
.\.venv\Scripts\python.exe backend\camera_check.py
```

### 3. Start the Python Tracker (Webcam Mode)

With a mirrored preview window labeled **Left** and **Right** (press `Q` or `Esc` to quit):

```powershell
.\.venv\Scripts\python.exe backend\server.py --preview
```

Headless (no preview window):

```powershell
.\.venv\Scripts\python.exe backend\server.py
```

Streams hand data over `ws://127.0.0.1:8765`. Click **Start Tracking** in Habi to connect.

### 4. Start Simulated Mode (No Webcam Needed)

Streams a repeating `move -> pinch -> release -> hand_loss` sequence over `ws://127.0.0.1:8765`:

```powershell
.\.venv\Scripts\python.exe backend\server.py --simulate
```

## Play Guide

- **Pentatonic Loom Lanes:** Five vertical lanes mapped to `C4`, `D4`, `E4`, `G4`, `A4` (keyboard keys `A`, `S`, `D`, `F`, `G`).
- **Two-Hand Gestures:**
  - **Left index finger (horizontal):** selects a lane before playing (with edge margin to prevent flicker).
  - **Right thumb + index pinch:** starts and stops the selected note (sliding your left finger while pinched changes notes).
  - **Right wrist height:** raise to brighten the tone, lower to warm it.
  - **Tracking safety:** if either hand disappears, frames stop arriving, or the tracker disconnects, active gesture notes release immediately and wait for an open right hand before accepting a new pinch. Keyboard play always works offline.
- **Sound Controls:** Switch between **Cotton** (soft tone) and **Copper** (bright pluck), adjust **Volume**, or click **Mute**.
- **4-Bar Loop Recorder (90 BPM · 4/4):**
  - Click **Record** — Habi waits for your first note so you can position your hands before the 4-bar timer starts.
  - Notes from keyboard, clicks, or gestures weave onto the 4-bar strip as colored threads.
  - Click **Play** to loop with the Web Audio clock and play live over the loop (including on the same pitch).
  - Click **Stop** to pause or **Clear** to erase the loop.
