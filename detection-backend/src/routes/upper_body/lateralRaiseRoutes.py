from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from starlette.concurrency import run_in_threadpool

import asyncio
import base64
import logging
import time

import cv2
import numpy as np

from src.detectors.upper_body.lateral_raise import LateralRaiseSession

router = APIRouter()
logger = logging.getLogger(__name__)


def decode_frame(raw: str):
    if "," in raw:
        raw = raw.split(",", 1)[1]

    image_bytes = base64.b64decode(raw, validate=True)
    np_array = np.frombuffer(image_bytes, dtype=np.uint8)

    return cv2.imdecode(np_array, cv2.IMREAD_COLOR)


def _process_frame(counter: LateralRaiseSession, image: str, timestamp: int) -> dict:
    try:
        frame = decode_frame(image)
    except (ValueError, cv2.error):
        frame = None

    try:
        result = counter.detect(frame, timestamp)
    except (RuntimeError, ValueError, cv2.error):
        logger.exception("Lateral raise pose inference failed")
        frame = None
        result = counter.detect(None, timestamp)

    # Every incoming frame gets a reply so the camera can release its slot.
    if frame is None and not result["session_complete"]:
        result["feedback"] = "Camera frame unavailable. Lower both arms to restart."
        result["tracking_issue"] = "frame_unavailable"
    return result


def _query_int(websocket: WebSocket, name: str, default: int, lo: int, hi: int) -> int:
    """Read an integer query param off the websocket URL, clamped to [lo, hi].

    This is how the coach-assigned plan (reps per set / number of sets /
    which set this connection is for) reaches the backend. The frontend
    sends these when it opens the socket; it does NOT get to decide on its
    own whether that plan has been completed — LateralRaiseSession is the
    only thing that sets `session_complete` / `exercise_complete` in the
    response.
    """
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
    exercise finishes — never per-frame. `rep_completed` coming out of
    LateralRaiseAnalyzer is already an edge-triggered flag (True only on
    the one frame a rep lands), so we don't need to track our own counter
    for reps.

    Returns the (possibly updated) `exercise_already_logged` flag — pass it
    back in on the next call so the "exercise complete" line only prints
    once even though `exercise_complete` stays True on subsequent frames
    until the socket closes.
    """
    if result.get("rep_completed"):
        rep_count = result.get("rep_count")
        target_reps = result.get("target_reps")
        set_number = result.get("set_number")
        target_sets = result.get("target_sets")
        quality = result.get("rep_form_quality") or "n/a"
        tempo = result.get("rep_classification") or "n/a"
        issues = ",".join(result.get("posture_issues") or []) or "none"
        print(
            f"[{label}] Rep {rep_count}/{target_reps} "
            f"(set {set_number}/{target_sets}) — quality={quality} tempo={tempo} issues={issues}"
        )

    if result.get("exercise_complete") and not exercise_already_logged:
        print(
            f"[{label}] EXERCISE COMPLETE — "
            f"{result.get('target_sets')} sets x {result.get('target_reps')} reps done. "
            f"(good={result.get('good_reps')} / flawed={result.get('flawed_reps')})"
        )
        return True

    return exercise_already_logged


@router.websocket("/lateral_raise")
async def lateral_raise(websocket: WebSocket):
    await websocket.accept()

    print("Client connected: LateralRaise")

    target_reps = _query_int(websocket, "target_reps", default=10, lo=1, hi=100)
    target_sets = _query_int(websocket, "target_sets", default=1, lo=1, hi=20)
    set_number = _query_int(websocket, "set_number", default=1, lo=1, hi=target_sets)

    counter = await run_in_threadpool(
        LateralRaiseSession,
        target_reps=target_reps,
        target_sets=target_sets,
        set_number=set_number,
        mirrored=True,  # The lateral-raise client sends mirrored camera JPEGs.
    )

    try:
        exercise_logged = False

        last_ts = -1

        while True:
            image = await websocket.receive_text()
            timestamp = max(time.monotonic_ns() // 1_000_000, last_ts + 1)
            last_ts = timestamp
            # Inference is serial for this session, while other requests can run.
            result = await run_in_threadpool(_process_frame, counter, image, timestamp)

            exercise_logged = _log_rep_progress("LateralRaise", result, exercise_logged)

            await websocket.send_json(result)

            await asyncio.sleep(0.001)

    except WebSocketDisconnect:
        print("Disconnected: LateralRaise")

    finally:
        counter.close()
