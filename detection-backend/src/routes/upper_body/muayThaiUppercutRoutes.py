"""Validated FastAPI WebSocket route for Muay Thai uppercut practice."""

import asyncio
import base64
import binascii
import json
import logging
import re
import struct
import time

import cv2
import numpy as np
from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from src.detectors.upper_body.muay_thai_uppercut import MuayThaiUppercutSession

logger = logging.getLogger(__name__)
router = APIRouter()

MAX_IMAGE_BYTES = 6 * 1024 * 1024
MAX_IMAGE_WIDTH = 4096
MAX_IMAGE_HEIGHT = 4096
MAX_IMAGE_PIXELS = 8_000_000
MAX_QUERY_REPS = 200
MAX_QUERY_SETS = 20
_DATA_URL_PREFIX = re.compile(
    r"^data:image/(?:jpeg|jpg|png);base64,", re.IGNORECASE
)


def _jpeg_dimensions(image_bytes: bytes):
    if not image_bytes.startswith(b"\xff\xd8"):
        return None
    sof_markers = {
        0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7,
        0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF,
    }
    position = 2
    while position < len(image_bytes):
        while position < len(image_bytes) and image_bytes[position] == 0xFF:
            position += 1
        if position >= len(image_bytes):
            return None
        marker = image_bytes[position]
        position += 1
        if marker in (0xD8, 0xD9, 0x01) or 0xD0 <= marker <= 0xD7:
            continue
        if position + 2 > len(image_bytes):
            return None
        segment_length = struct.unpack(
            ">H", image_bytes[position:position + 2]
        )[0]
        if segment_length < 2 or position + segment_length > len(image_bytes):
            return None
        if marker in sof_markers:
            if segment_length < 7:
                return None
            height, width = struct.unpack(
                ">HH", image_bytes[position + 3:position + 7]
            )
            return width, height
        position += segment_length
    return None


def _image_dimensions(image_bytes: bytes):
    if image_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
        if len(image_bytes) < 24 or image_bytes[12:16] != b"IHDR":
            return None
        return struct.unpack(">II", image_bytes[16:24])
    return _jpeg_dimensions(image_bytes)


def decode_frame(raw: str):
    """Decode bounded JPEG/PNG base64 input before OpenCV allocates the image."""
    if not isinstance(raw, str) or not raw:
        raise ValueError("Frame payload must be non-empty base64 text.")
    max_encoded = ((MAX_IMAGE_BYTES + 2) // 3) * 4
    if len(raw) > max_encoded + 128:
        raise ValueError("Frame payload exceeds the configured size limit.")
    payload = raw.strip()
    if payload.lower().startswith("data:"):
        match = _DATA_URL_PREFIX.match(payload)
        if match is None:
            raise ValueError("Only JPEG or PNG base64 data URLs are supported.")
        payload = payload[match.end():]
    elif "," in payload:
        raise ValueError("Malformed frame payload; unsupported data URL format.")
    if not payload or len(payload) > max_encoded:
        raise ValueError("Frame payload is empty or exceeds the configured size limit.")
    try:
        image_bytes = base64.b64decode(payload, validate=True)
    except (binascii.Error, ValueError):
        raise ValueError("Frame payload is not valid base64.") from None
    if not image_bytes or len(image_bytes) > MAX_IMAGE_BYTES:
        raise ValueError("Frame payload is empty or exceeds the configured size limit.")
    dimensions = _image_dimensions(image_bytes)
    if dimensions is None:
        raise ValueError("Frame must be a valid JPEG or PNG image.")
    width, height = dimensions
    if (
        width <= 0
        or height <= 0
        or width > MAX_IMAGE_WIDTH
        or height > MAX_IMAGE_HEIGHT
        or width * height > MAX_IMAGE_PIXELS
    ):
        raise ValueError("Image dimensions exceed the configured frame limits.")
    encoded = np.frombuffer(image_bytes, dtype=np.uint8)
    frame = cv2.imdecode(encoded, cv2.IMREAD_COLOR)
    if (
        frame is None
        or getattr(frame, "ndim", 0) != 3
        or frame.shape[2] != 3
        or frame.shape[1] != width
        or frame.shape[0] != height
    ):
        raise ValueError("Image frame could not be decoded safely.")
    return frame


def _query_int(websocket: WebSocket, name: str, default: int, lo: int, hi: int) -> int:
    raw = websocket.query_params.get(name)
    if raw is None:
        return default
    if not isinstance(raw, str) or not re.fullmatch(r"-?\d+", raw):
        raise ValueError(f"{name} must be an integer.")
    value = int(raw)
    if not lo <= value <= hi:
        raise ValueError(f"{name} must be between {lo} and {hi}.")
    return value


def _selected_side(websocket: WebSocket) -> str:
    value = websocket.query_params.get("selected_leg", "alternating")
    if value not in ("left", "right", "alternating"):
        raise ValueError("selected_leg must be left, right, or alternating.")
    return value


def _session_options(websocket: WebSocket) -> dict:
    target_reps = _query_int(
        websocket, "target_reps", default=10, lo=1, hi=MAX_QUERY_REPS
    )
    target_sets = _query_int(
        websocket, "target_sets", default=1, lo=1, hi=MAX_QUERY_SETS
    )
    set_number = _query_int(
        websocket, "set_number", default=1, lo=1, hi=target_sets
    )
    return {
        "target_reps": target_reps,
        "target_sets": target_sets,
        "set_number": set_number,
        "selected_leg": _selected_side(websocket),
        # Retained for compatibility with other exercise session options.
        "forward_sign": _query_int(websocket, "forward_sign", default=0, lo=-1, hi=1),
    }


def _control_action(raw: str):
    """Return an action, None for frame text, or raise on malformed JSON."""
    if not raw.lstrip().startswith(("{", "[")):
        return None
    try:
        payload = json.loads(raw)
    except (json.JSONDecodeError, TypeError):
        raise ValueError("Malformed JSON message.") from None
    if not isinstance(payload, dict) or payload.get("type") != "control":
        raise ValueError("Unsupported JSON message; expected a control message.")
    action = payload.get("action")
    if not isinstance(action, str) or not action.strip():
        raise ValueError("Control message requires a string action.")
    return action.strip().lower()


def _log_progress(result: dict, already_logged: bool) -> bool:
    if result.get("rep_completed"):
        logger.info(
            "exercise_rep_completed",
            extra={
                "exercise": "muay_thai_uppercut",
                "side": result.get("strike_leg"),
                "rep_count": result.get("rep_count"),
                "classification": result.get("strike_classification"),
            },
        )
    if result.get("exercise_complete") and not already_logged:
        logger.info(
            "exercise_session_completed",
            extra={
                "exercise": "muay_thai_uppercut",
                "selected_side": result.get("selected_leg"),
                "target_reps": result.get("target_reps"),
                "target_sets": result.get("target_sets"),
            },
        )
        return True
    return already_logged


@router.websocket("/muay_thai_uppercut")
async def muay_thai_uppercut(websocket: WebSocket):
    try:
        options = _session_options(websocket)
    except ValueError as exc:
        await websocket.close(code=1008, reason=str(exc)[:120])
        return

    try:
        counter = MuayThaiUppercutSession(**options)
    except Exception:
        logger.exception("Could not initialize uppercut practice session.")
        await websocket.close(code=1011, reason="Exercise session unavailable.")
        return

    try:
        await websocket.accept()
        logger.info(
            "exercise_websocket_connected",
            extra={"exercise": "muay_thai_uppercut"},
        )
        exercise_logged = False
        last_timestamp_ms = 0
        last_processing_error_log = 0.0

        def next_timestamp():
            nonlocal last_timestamp_ms
            timestamp_ms = max(
                int(time.monotonic_ns() // 1_000_000),
                last_timestamp_ms + 1,
            )
            last_timestamp_ms = timestamp_ms
            return timestamp_ms

        while True:
            message = await websocket.receive()
            if message.get("type") == "websocket.disconnect":
                break
            try:
                raw_text = message.get("text")
                if raw_text is None:
                    if message.get("bytes") is not None:
                        raise ValueError("Binary messages are not supported; send base64 text.")
                    raise ValueError("WebSocket message must contain text.")
                action = _control_action(raw_text)
                if action is not None:
                    await websocket.send_json(
                        counter.control(action, next_timestamp())
                    )
                    continue
                frame = decode_frame(raw_text)
                result = counter.detect(frame, next_timestamp())
                exercise_logged = _log_progress(result, exercise_logged)
                await websocket.send_json(result)
                await asyncio.sleep(0)
            except ValueError as exc:
                await websocket.send_json({"type": "error", "error": str(exc)})
            except Exception:
                now = time.monotonic()
                if now - last_processing_error_log >= 5.0:
                    logger.exception("Uppercut frame processing failed.")
                    last_processing_error_log = now
                await websocket.send_json({
                    "type": "error",
                    "error": "Frame processing failed; send another valid frame.",
                })
    except WebSocketDisconnect:
        logger.info(
            "exercise_websocket_disconnected",
            extra={"exercise": "muay_thai_uppercut"},
        )
    except Exception:
        logger.exception("Uppercut WebSocket failed.")
        try:
            await websocket.close(code=1011, reason="Exercise session interrupted.")
        except Exception:
            pass
    finally:
        try:
            counter.close()
        except Exception:
            logger.exception("Could not close uppercut pose resources.")
