from fastapi import APIRouter, WebSocket, WebSocketDisconnect

import asyncio
import base64
import logging
import time

import cv2
import numpy as np

from src.detectors.upper_body.bicep_curl import (
    SingleArmCurlSession,
    BothArmCurlSession,
)

router = APIRouter()
logger = logging.getLogger(__name__)

# Max time one frame may take before we stop waiting and answer with the last
# good result, so the client (which sends one frame at a time and waits for the
# reply) can never stall and the socket never sits silent.
FRAME_TIMEOUT_S = 8.0


def decode_frame(raw: str):
    if "," in raw:
        raw = raw.split(",")[1]

    image_bytes = base64.b64decode(raw)
    np_array = np.frombuffer(image_bytes, dtype=np.uint8)

    return cv2.imdecode(np_array, cv2.IMREAD_COLOR)


def _query_int(websocket: WebSocket, name: str, default: int, lo: int, hi: int) -> int:
    """Read an integer query param off the websocket URL, clamped to [lo, hi].

    The coach-assigned plan (reps per set / sets / current set) reaches the
    backend this way. Completion flags are set only by the session classes.
    """
    raw = websocket.query_params.get(name)
    if raw is None:
        return default
    try:
        value = int(raw)
    except (TypeError, ValueError):
        return default
    return max(lo, min(hi, value))


async def _stream(websocket: WebSocket, counter, label: str):
    """Receive frames, run detection OFF the event loop, always reply.

    Why the bicep-curl socket dropped mid-exercise:
      * MediaPipe + YOLO ran synchronously inside the async handler, freezing
        the event loop so websocket keep-alive pings went unanswered.
      * Any exception on one frame (e.g. the UnboundLocalError in the rep
        logic) escaped the loop and closed the socket.
    Now inference runs in a worker thread and a failure on one frame only
    skips that frame.
    """
    last_result = None
    try:
        while True:
            image = await websocket.receive_text()
            try:
                frame = decode_frame(image)
                if frame is None:
                    if last_result is not None:
                        await websocket.send_json(last_result)
                    continue

                timestamp = int(time.time() * 1000)
                result = await asyncio.wait_for(
                    asyncio.to_thread(counter.detect, frame, timestamp),
                    timeout=FRAME_TIMEOUT_S,
                )
                last_result = result
            except WebSocketDisconnect:
                raise
            except Exception:
                logger.exception("%s: frame processing failed; skipping frame", label)
                result = last_result

            if result is not None:
                await websocket.send_json(result)
            await asyncio.sleep(0.001)
    except WebSocketDisconnect:
        print(f"Disconnected: {label}")


async def _run(websocket: WebSocket, label: str, factory):
    await websocket.accept()
    print(f"Client connected: {label}")
    counter = await asyncio.to_thread(factory)
    try:
        await _stream(websocket, counter, label)
    finally:
        counter.close()


def _plan(websocket: WebSocket):
    target_reps = _query_int(websocket, "target_reps", default=10, lo=1, hi=100)
    target_sets = _query_int(websocket, "target_sets", default=1, lo=1, hi=20)
    set_number = _query_int(websocket, "set_number", default=1, lo=1, hi=target_sets)
    return target_reps, target_sets, set_number


@router.websocket("/bicep_curl_left_arm")
async def left_arm(websocket: WebSocket):
    reps, sets, num = _plan(websocket)
    await _run(
        websocket,
        "Left Arm",
        lambda: SingleArmCurlSession(
            side="left", target_reps=reps, target_sets=sets, set_number=num
        ),
    )


@router.websocket("/bicep_curl_right_arm")
async def right_arm(websocket: WebSocket):
    reps, sets, num = _plan(websocket)
    await _run(
        websocket,
        "Right Arm",
        lambda: SingleArmCurlSession(
            side="right", target_reps=reps, target_sets=sets, set_number=num
        ),
    )


@router.websocket("/bicep_curl_both_arm")
async def both_arm(websocket: WebSocket):
    reps, sets, num = _plan(websocket)
    await _run(
        websocket,
        "Both Arms",
        lambda: BothArmCurlSession(
            target_reps=reps, target_sets=sets, set_number=num
        ),
    )
