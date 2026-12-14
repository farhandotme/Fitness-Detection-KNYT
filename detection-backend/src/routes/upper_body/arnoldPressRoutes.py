import base64
import time

import cv2
import numpy as np
from anyio import CancelScope
from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from starlette.concurrency import run_in_threadpool

from src.detectors.upper_body.arnold_press import ArnoldPressSession

router = APIRouter()


def decode_frame(raw: str):
    if not raw or len(raw) > 4_000_000:
        return None
    try:
        payload = raw.split(",", 1)[-1]
        data = np.frombuffer(base64.b64decode(payload, validate=True), dtype=np.uint8)
        return cv2.imdecode(data, cv2.IMREAD_COLOR) if data.size else None
    except (ValueError, cv2.error):
        return None


def _process_frame(counter, raw, timestamp_ms):
    return counter.detect(decode_frame(raw), timestamp_ms)


def _query_int(websocket: WebSocket, name: str, default: int, lo: int, hi: int) -> int:
    """Same convention as the other routes — the coach-assigned plan
    reaches the backend via query params, and only `ArnoldPressSession`
    decides whether it's been met."""
    raw = websocket.query_params.get(name)
    if raw is None:
        return default
    try:
        value = int(raw)
    except (TypeError, ValueError):
        return default
    return max(lo, min(hi, value))


def _log_rep_progress(label: str, result: dict, exercise_already_logged: bool) -> bool:
    """Print exactly one line per completed rep, and one line when the
    exercise finishes — never per-frame. Same convention as the other
    routes."""
    if result.get("rep_completed"):
        rep_count = result.get("rep_count")
        target_reps = result.get("target_reps")
        set_number = result.get("set_number")
        target_sets = result.get("target_sets")
        quality = result.get("rep_form_quality") or "n/a"
        tempo = result.get("rep_classification") or "n/a"
        print(
            f"[{label}] Rep {rep_count}/{target_reps} "
            f"(set {set_number}/{target_sets}) — quality={quality} tempo={tempo}"
        )

    if result.get("exercise_complete") and not exercise_already_logged:
        print(
            f"[{label}] EXERCISE COMPLETE — "
            f"{result.get('target_sets')} sets x {result.get('target_reps')} reps done."
        )
        return True

    return exercise_already_logged


@router.websocket("/arnold_press")
async def arnold_press(websocket: WebSocket):
    await websocket.accept()

    print("Client connected: Arnold Press")

    target_reps = _query_int(websocket, "target_reps", default=10, lo=1, hi=100)
    target_sets = _query_int(websocket, "target_sets", default=1, lo=1, hi=20)
    set_number = _query_int(websocket, "set_number", default=1, lo=1, hi=target_sets)

    counter = await run_in_threadpool(
        ArnoldPressSession,
        target_reps=target_reps,
        target_sets=target_sets,
        set_number=set_number,
    )

    try:
        exercise_logged = False
        while True:
            message = await websocket.receive()
            if message["type"] == "websocket.disconnect":
                break
            timestamp = time.monotonic_ns() // 1_000_000
            result = await run_in_threadpool(_process_frame, counter, message.get("text"), timestamp)
            exercise_logged = _log_rep_progress("ArnoldPress", result, exercise_logged)
            await websocket.send_json(result)
    except WebSocketDisconnect:
        pass
    finally:
        with CancelScope(shield=True):
            await run_in_threadpool(counter.close)
