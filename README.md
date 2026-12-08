# Habi — Fullscreen Two-Hand Gesture Chord Synth

Habi is a fullscreen camera-first gesture chord synthesizer built with HTML, CSS, JavaScript (Web Audio API + MediaPipe Hand Landmarker), with optional Python OpenCV + MediaPipe WebSocket support.

## Quick Start (Windows PowerShell — No Backend Required)

Run from the repository root (`c:\Users\Mark\Desktop\synthgesture`):

```powershell
python -m http.server 8000
```

Open **http://localhost:8000** in Chrome or Edge:
1. Allow webcam access when prompted — the entire screen becomes your mirrored live camera with floating **LEFT HAND** and **RIGHT HAND** guides on the sides.
2. Click anywhere (or press **✨ enable sound ✨**) to unlock Web Audio.
3. Raise fingers on your **Left Hand** to play chords and use your **Right Hand** to change voicing and octave!

### Optional: Use the Python Tracker Backend

If you prefer running hand tracking in Python instead of the browser:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt
.\.venv\Scripts\python.exe backend\download_model.py
.\.venv\Scripts\python.exe backend\server.py
```

Then open **http://localhost:8000/?ws=ws://127.0.0.1:8765**.

## Gesture Guide

### Left Hand (Root Note & Quality)
In default key **`A`** (all 12 keys selectable in the top-left dropdown):
- **1 finger (`☝️`):** `A` (degree 1)
- **2 fingers (`✌️`):** `B` (degree 2)
- **3 fingers:** `C#` (degree 3)
- **4 fingers:** `D` (degree 4)
- **5 fingers (`🖐️`):** `E` (degree 5)
- **Rock-on (`🤘`, index + pinky):** `F#` (degree 6)
- **ILY (`🤟`, thumb + index + pinky):** `G#` (degree 7)
- **Tilt Left (`↖`):** `Minor` | **Tilt Right (`↗`):** `Major`

### Right Hand (Chord Voicing & Octave)
- **1 finger (`☝️`):** `Root`
- **2 fingers (`✌️`):** `1st` inversion
- **3 fingers:** `Maj 7`
- **4 fingers:** `Dom 7`
- **Thumb Extended:** `Low` octave | **Thumb Tucked:** `High` octave

## Controls & Keyboard Fallback

- **Top-Left (`☰` Hamburger Menu):** Opens the white-grey neumorphic sidebar drawer with **Key** selector (`A`–`G#`), **Synth Tone** (`Warm Synth`, `Cotton Pad`, `Copper Pluck`, `Electric Keys`), **Enable Sound**, **Close/Open Guide**, and **Mute Audio**.
- **Original Habi Guides:** Tactile white-grey neumorphic **MELODY · LEFT** degree chips (`I–VII` with hand emojis `☝️ ✌️ 🖐️ 🤘 🤟`, 5-dot finger indicators, and Minor/Major tilt pill) and **VOICING · RIGHT** 2×2 voicing pads (`Root`, `1st Inv`, `Maj 7`, `Dom 7`) with hand emojis and Thumb `Low/High` octave switch.
- **Bottom-Left Wave Volume Meter:** Real-time monochrome audio waveform visualizer (click or press `M` to mute/unmute) alongside the `?` controls button.
- **Keyboard:** `1`–`7` play scale chords · `Z`/`X` Minor/Major · `Q`/`W`/`E`/`R` Root/1st/Maj 7/Dom 7 · `O` octave · `G` toggle guide · `M` mute.
