from fastapi import APIRouter, WebSocket, WebSocketDisconnect

import asyncio
import base64
import json
import time

import cv2
import numpy as np

from src.detectors.lower_body.straight_knee_strike import (
    StraightKneeStrikeSession,
)

router = APIRouter()


def decode_frame(raw: str):
    if "," in raw:
        raw = raw.split(",", 1)[1]

    image_bytes = base64.b64decode(raw)
    np_array = np.frombuffer(image_bytes, dtype=np.uint8)
    return cv2.imdecode(np_array, cv2.IMREAD_COLOR)


def _query_int(
    websocket: WebSocket, name: str, default: int, lo: int, hi: int
) -> int:
    raw = websocket.query_params.get(name)
    if raw is None:
        return default
    try:
        value = int(raw)
    except (TypeError, ValueError):
        return default
    return max(lo, min(hi, value))


def _selected_leg(websocket: WebSocket) -> str:
    value = websocket.query_params.get("selected_leg", "alternating").lower()
    return value if value in ("left", "right", "alternating") else "alternating"


def _control_action(raw: str):
    """Accept optional JSON control messages alongside the normal frame stream."""
    if not raw.lstrip().startswith("{"):
        return None
    try:
        payload = json.loads(raw)
    except (json.JSONDecodeError, TypeError):
        return None
    if not isinstance(payload, dict):
        return None
    action = payload.get("action")
    if payload.get("type") == "control" and isinstance(action, str):
        return action.strip().lower()
    return None


def _log_rep_progress(label: str, result: dict, exercise_already_logged: bool) -> bool:
    """Print once per recovered strike, and once when the exercise completes."""
    if result.get("rep_completed"):
        leg = result.get("strike_leg")
        leg_count = result.get(f"{leg}_count") if leg in ("left", "right") else None
        print(
            f"[{label}] {leg} knee strike "
            f"{leg_count}/{result.get('target_reps')} "
            f"(set {result.get('set_number')}/{result.get('target_sets')}) "
            f"— form={result.get('strike_classification')}"
        )

    if result.get("exercise_complete") and not exercise_already_logged:
        print(
            f"[{label}] EXERCISE COMPLETE — "
            f"selected leg={result.get('selected_leg')}, "
            f"target={result.get('target_reps')} per selected leg, "
            f"sets={result.get('target_sets')}."
        )
        return True
    return exercise_already_logged


@router.websocket("/muay_thai_straight_knee_strike")
async def straight_knee_strike(websocket: WebSocket):
    await websocket.accept()
    print("Client connected: Straight Knee Strike")

    target_reps = _query_int(websocket, "target_reps", default=10, lo=1, hi=200)
    target_sets = _query_int(websocket, "target_sets", default=1, lo=1, hi=20)
    set_number = _query_int(websocket, "set_number", default=1, lo=1, hi=target_sets)
    selected_leg = _selected_leg(websocket)
    # forward_sign: 0 = infer from heel/toe landmarks; 1 = facing screen-right;
    # -1 = facing screen-left. Use only when the automatic view calibration is
    # unclear and the camera is side-on or three-quarter.
    forward_sign = _query_int(websocket, "forward_sign", default=0, lo=-1, hi=1)

    counter = StraightKneeStrikeSession(
        target_reps=target_reps,
        target_sets=target_sets,
        set_number=set_number,
        selected_leg=selected_leg,
        forward_sign=forward_sign,
    )

    try:
        exercise_logged = False
        while True:
            raw_message = await websocket.receive_text()
            action = _control_action(raw_message)
            if action is not None:
                await websocket.send_json(counter.control(action))
                continue

            frame = decode_frame(raw_message)
            timestamp = int(time.time() * 1000)
            result = counter.detect(frame, timestamp)
            exercise_logged = _log_rep_progress(
                "Straight Knee Strike", result, exercise_logged
            )
            await websocket.send_json(result)
            await asyncio.sleep(0.001)

    except WebSocketDisconnect:
        print("Disconnected: Straight Knee Strike")
    finally:
        counter.close()
