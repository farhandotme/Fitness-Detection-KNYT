# Hand control ("hand mouse")

Works on every page (home, exercise picker, session). MediaPipe `GestureRecognizer`
runs in the browser on its own small camera stream; no backend change.

| Gesture | Action |
|---|---|
| ☝ Point (index out, other fingers curled) | A dot follows your fingertip, like a mouse |
| ☝ Hold the dot still over a button/link | **Click** (ring fills, ~1.1 s). End session / Exit take 2 s |
| ✊ Fist, move up/down | **Scroll** (drag the page like on a phone) |
| ✋ Palm up, held still 1.5 s | Session only: **Pause / Resume** |

- Any button or link is clickable: Exit, End session, Pause, a different exercise card, back, close.
- Moving hands (jumping jacks, arm circles) never trigger the palm gesture; arms-out poses don't either.
- Bottom-left pill toggles hand control on/off (saved in localStorage).
- Mirror kiosk: set `VITE_MIRROR_MODE=1` so it starts ON (camera permission is still asked once by the browser).
- Needs HTTPS or localhost for camera access.

## Files
- `src/lib/handGestures.ts` - pointing / upright-palm detection, HoldTracker, cursor mapping + smoothing
- `src/lib/handControl.ts` - on/off preference + optional palm handler
- `src/hooks/useHandCamera.ts` - dedicated 640x480 camera for hand tracking
- `src/hooks/useHandGestures.ts` - model loading + detection loop (dot, dwell click, scroll, palm)
- `src/components/GestureLayer.tsx` - dot, hold ring, on/off pill (mounted once in `App.tsx`)
- `src/pages/SessionPage.tsx` - registers the palm pause/resume handler; big Resume/End buttons in the pause overlay

## Offline / mirror kiosk (self-host the model)
By default the WASM loads from jsDelivr and the model from Google storage:

```bash
cd frontend
mkdir -p public/mediapipe
cp -r node_modules/@mediapipe/tasks-vision/wasm public/mediapipe/wasm
curl -L -o public/mediapipe/gesture_recognizer.task \
  https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task
```
`.env`:
```
VITE_MIRROR_MODE=1
VITE_GESTURE_WASM_BASE=/mediapipe/wasm
VITE_GESTURE_MODEL_URL=/mediapipe/gesture_recognizer.task
```

## Tuning (top of `useHandGestures.ts`)
`DEFAULT_DWELL_MS` (1100), `PALM_HOLD_MS` (1500), `PALM_MAX_DRIFT` (0.07),
`ACTIVE_INTERVAL_MS` (33). Per-button dwell: `data-gesture-dwell="2000"`.
Cursor reach/mapping: `mapToViewport` in `lib/handGestures.ts`.
