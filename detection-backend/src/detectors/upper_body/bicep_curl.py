"""High-reliability Bicep Curl detection.

Bicep Curl is intentionally implemented as a two-signal system:

1. YOLO must establish that the required dumbbell is actually near the active
   wrist.  The equipment gate is stateful for only a short, bounded grace
   period so a few motion-blurred YOLO misses do not break a rep.
2. MediaPipe pose landmarks provide the movement signal.  Rep counting uses a
   smoothed elbow angle and a hysteresis state machine, not a single-frame
   threshold.

This separation is important: YOLO answers "is the required dumbbell here?";
MediaPipe answers "is the arm actually curling?".
"""

from __future__ import annotations

import math
from collections import deque
from typing import Any, Optional

from src.equipment.detector import EquipmentDetector, equipment_is_associated
from src.engines.poseEngine import (
    LEFT_ELBOW,
    LEFT_HIP,
    LEFT_SHOULDER,
    LEFT_WRIST,
    PoseEngine,
    RIGHT_ELBOW,
    RIGHT_HIP,
    RIGHT_SHOULDER,
    RIGHT_WRIST,
)

EQUIPMENT_KEY = "dumbbell"
EQUIPMENT_EXERCISE_KEY = "bicep_curl"

# Pose quality
MIN_LANDMARK_VISIBILITY = 0.45

# Movement thresholds. Angles are shoulder-elbow-wrist angles in degrees.
# Hysteresis deliberately leaves a large gap between "start" and "reset" so
# jitter around a single threshold cannot create repeated reps.
DOWN_READY_ANGLE = 145.0
START_CURL_ANGLE = 125.0
TOP_ANGLE = 95.0
TOP_EXIT_ANGLE = 98.0
RETURN_ANGLE = 130.0
MIN_REP_RANGE = 45.0
MIN_DIRECTION_SPEED_DEG_S = 8.0
SMOOTH_WINDOW = 3
EMA_ALPHA = 1.0

# Equipment gating. Current-frame detections are preferred; the grace period
# exists only for normal detector dropouts such as blur/occlusion.
EQUIPMENT_ACQUIRE_WINDOW_S = 0.45
EQUIPMENT_GRACE_S = 0.85
EQUIPMENT_FRESH_EVIDENCE_S = 0.75
EQUIPMENT_PRESTART_EVIDENCE_S = 0.40
EQUIPMENT_CONFIRM_HITS = 2

# Posture checks are advisory and never gate a rep.
CALIBRATION_FRAMES = 15
ELBOW_FLARE_DELTA_DEG = 22.0
ELBOW_FLARE_HARD_MAX_DEG = 55.0
TORSO_LEAN_DELTA_DEG = 12.0
SHOULDER_SHRUG_RATIO = 0.08

JOINTS = {
    "left": {
        "shoulder": LEFT_SHOULDER,
        "elbow": LEFT_ELBOW,
        "wrist": LEFT_WRIST,
        "hip": LEFT_HIP,
        "opp_shoulder": RIGHT_SHOULDER,
        "opp_hip": RIGHT_HIP,
    },
    "right": {
        "shoulder": RIGHT_SHOULDER,
        "elbow": RIGHT_ELBOW,
        "wrist": RIGHT_WRIST,
        "hip": RIGHT_HIP,
        "opp_shoulder": LEFT_SHOULDER,
        "opp_hip": LEFT_HIP,
    },
}


class _Point:
    __slots__ = ("x", "y")

    def __init__(self, x: float, y: float):
        self.x = float(x)
        self.y = float(y)


def _midpoint(a, b) -> _Point:
    return _Point((a.x + b.x) / 2.0, (a.y + b.y) / 2.0)


def _distance(a, b) -> float:
    return math.hypot(float(a.x) - float(b.x), float(a.y) - float(b.y))


def _visible(points) -> bool:
    for p in points:
        value = getattr(p, "visibility", None)
        if value is not None and float(value) < MIN_LANDMARK_VISIBILITY:
            return False
    return True


def _angle_deg(a, b, c) -> float:
    """Angle at point b between vectors b->a and b->c."""
    bax = float(a.x) - float(b.x)
    bay = float(a.y) - float(b.y)
    bcx = float(c.x) - float(b.x)
    bcy = float(c.y) - float(b.y)
    denom = math.hypot(bax, bay) * math.hypot(bcx, bcy)
    if denom <= 1e-9:
        return 180.0
    cosine = max(-1.0, min(1.0, (bax * bcx + bay * bcy) / denom))
    return math.degrees(math.acos(cosine))


def _median(values: deque[float]) -> float:
    ordered = sorted(values)
    n = len(ordered)
    mid = n // 2
    if n % 2:
        return float(ordered[mid])
    return (float(ordered[mid - 1]) + float(ordered[mid])) / 2.0


def _body_scale(landmarks) -> float:
    if landmarks is None:
        return 0.25
    try:
        shoulders = _distance(
            landmarks[LEFT_SHOULDER], landmarks[RIGHT_SHOULDER]
        )
        hips = _distance(landmarks[LEFT_HIP], landmarks[RIGHT_HIP])
        torso = _distance(
            _midpoint(landmarks[LEFT_SHOULDER], landmarks[RIGHT_SHOULDER]),
            _midpoint(landmarks[LEFT_HIP], landmarks[RIGHT_HIP]),
        )
        return max(0.10, min(0.60, max(shoulders, hips, torso)))
    except Exception:
        return 0.25


class DumbbellPresenceGate:
    """Bounded, per-arm dumbbell gate.

    The gate never becomes active from pose alone.  It requires a real YOLO
    association first.  After confirmation, brief current-frame misses are
    allowed for at most ``EQUIPMENT_GRACE_S``.  This prevents the previous
    implementation's indefinite stale-box hallucination.
    """

    def __init__(self, side: str):
        self.side = side
        self.active = False
        self.state = "missing"
        self.last_hit_time: Optional[float] = None
        self.last_hit_confidence: Optional[float] = None
        self.last_hit: Optional[dict[str, Any]] = None
        self._recent_hits: deque[float] = deque(maxlen=6)
        self.current_hit = False
        self.hit_count = 0
        self.rep_started_at: Optional[float] = None
        self.rep_hit_count = 0

    def reset(self) -> None:
        self.active = False
        self.state = "missing"
        self.last_hit_time = None
        self.last_hit_confidence = None
        self.last_hit = None
        self._recent_hits.clear()
        self.current_hit = False
        self.hit_count = 0
        self.rep_started_at = None
        self.rep_hit_count = 0

    def update(
        self,
        timestamp_s: float,
        wrist,
        detections: list[dict[str, Any]],
        detector: EquipmentDetector | None,
        detector_ready: bool,
        body_scale: float,
    ) -> dict[str, Any]:
        if not detector_ready or detector is None:
            self.active = False
            self.state = "model_unavailable"
            self.current_hit = False
            return self.snapshot(timestamp_s)

        hit = equipment_is_associated(
            detector,
            EQUIPMENT_KEY,
            detections,
            wrist,
            body_scale=body_scale,
        )
        self.current_hit = hit is not None

        if hit is not None:
            # Start a new acquisition burst if the previous evidence is old.
            if (
                self.last_hit_time is None
                or timestamp_s - self.last_hit_time > EQUIPMENT_ACQUIRE_WINDOW_S
            ):
                self._recent_hits.clear()
                self.hit_count = 0

            self._recent_hits.append(timestamp_s)
            self.hit_count += 1
            self.last_hit_time = timestamp_s
            self.last_hit_confidence = float(hit.get("confidence", 0.0))
            self.last_hit = hit

            recent_hits = [
                t for t in self._recent_hits
                if timestamp_s - t <= EQUIPMENT_ACQUIRE_WINDOW_S
            ]
            # Require two fresh associated observations. This intentionally
            # ignores a one-frame "strong" false positive near the hand.
            if len(recent_hits) >= EQUIPMENT_CONFIRM_HITS:
                self.active = True
                self.state = "detected"

            if self.rep_started_at is not None:
                self.rep_hit_count += 1
        elif self.active and self.last_hit_time is not None:
            age = timestamp_s - self.last_hit_time
            if age <= EQUIPMENT_GRACE_S:
                self.state = "grace"
            else:
                self.active = False
                self.state = "expired"
                self.last_hit = None
        else:
            self.active = False
            self.state = "missing"

        return self.snapshot(timestamp_s)

    def start_rep(self, timestamp_s: float) -> None:
        self.rep_started_at = timestamp_s
        self.rep_hit_count = 1 if self.current_hit else 0

    def finish_rep(self) -> None:
        self.rep_started_at = None
        self.rep_hit_count = 0

    def can_complete_rep(self, timestamp_s: float) -> bool:
        if not self.active or self.last_hit_time is None or self.rep_started_at is None:
            return False

        # A completed rep must have recent YOLO evidence. The grace period
        # may preserve an in-progress state, but it cannot by itself authorize
        # a rep after the detector has been silent for too long.
        age = timestamp_s - self.last_hit_time
        return (
            age <= EQUIPMENT_FRESH_EVIDENCE_S
            and self.last_hit_time >= self.rep_started_at - EQUIPMENT_PRESTART_EVIDENCE_S
        )

    def snapshot(self, timestamp_s: float) -> dict[str, Any]:
        age_ms = None
        if self.last_hit_time is not None:
            age_ms = max(0, int((timestamp_s - self.last_hit_time) * 1000))
        return {
            "active": self.active,
            "state": self.state,
            "current_hit": self.current_hit,
            "last_hit_age_ms": age_ms,
            "last_confidence": self.last_hit_confidence,
            "detection": self.last_hit,
            "rep_evidence_hits": self.rep_hit_count,
            "can_complete_rep": self.can_complete_rep(timestamp_s),
        }


class ArmCurlAnalyzer:
    """Stateful, per-arm Bicep Curl analyzer."""

    def __init__(self, side: str, target_reps: Optional[int] = None):
        if side not in ("left", "right"):
            raise ValueError("side must be 'left' or 'right'")

        cfg = JOINTS[side]
        self.side = side
        self.shoulder_idx = cfg["shoulder"]
        self.elbow_idx = cfg["elbow"]
        self.wrist_idx = cfg["wrist"]
        self.hip_idx = cfg["hip"]
        self.opp_shoulder_idx = cfg["opp_shoulder"]
        self.opp_hip_idx = cfg["opp_hip"]
        self.target_reps = target_reps

        self.phase = "waiting_for_dumbbell"
        self.rep_count = 0
        self.good_reps = 0
        self.flawed_reps = 0
        self.partial_rep_count = 0

        self.raw_angle: Optional[float] = None
        self.smoothed_angle: Optional[float] = None
        self.last_angle: Optional[float] = None
        self.last_timestamp_s: Optional[float] = None
        self.angle_samples: deque[float] = deque(maxlen=SMOOTH_WINDOW)
        self.raw_angle_history: deque[float] = deque(maxlen=4)
        self.angle_velocity: Optional[float] = None

        self.rep_start_time: Optional[float] = None
        self.rep_min_angle: Optional[float] = None
        self.rep_down_anchor: Optional[float] = None
        self.rep_angle_travel = 0.0
        self.rep_direction_frames = 0
        self._last_rep_quality_issues: set[str] = set()
        self._current_rep_issues: set[str] = set()

        self.session_start_time: Optional[float] = None
        self.calibrated = False
        self._calib_samples: list[tuple[float, float, float, float]] = []
        self._baseline_elbow_flare = 0.0
        self._baseline_torso_lean = 0.0
        self._baseline_shoulder_offset = 0.0
        self._baseline_torso_length = 1.0

        self.equipment_gate = DumbbellPresenceGate(side)

    def _is_complete(self) -> bool:
        return self.target_reps is not None and self.rep_count >= self.target_reps

    def _classify_tempo(self, duration: Optional[float]) -> Optional[str]:
        if duration is None:
            return None
        if duration < 0.45:
            return "fast"
        if duration < 1.20:
            return "good"
        if duration < 2.00:
            return "slow"
        return "controlled_slow"

    def _finish_calibration(self) -> None:
        if not self._calib_samples:
            return
        n = len(self._calib_samples)
        self._baseline_elbow_flare = sum(s[0] for s in self._calib_samples) / n
        self._baseline_torso_lean = sum(s[1] for s in self._calib_samples) / n
        self._baseline_shoulder_offset = sum(s[2] for s in self._calib_samples) / n
        self._baseline_torso_length = max(
            sum(s[3] for s in self._calib_samples) / n, 1e-6
        )
        self.calibrated = True

    def _cancel_attempt(self) -> None:
        self.rep_start_time = None
        self.rep_min_angle = None
        self.rep_down_anchor = None
        self.rep_angle_travel = 0.0
        self.rep_direction_frames = 0
        self._current_rep_issues.clear()
        if self.equipment_gate.active:
            self.phase = "down"
        else:
            self.phase = "waiting_for_dumbbell"
        self.equipment_gate.finish_rep()

    def _stage_for_output(self) -> str:
        if self.phase in ("curling_up", "top", "returning_down"):
            return "up"
        return "down"

    def update(
        self,
        landmarks,
        timestamp_ms: int,
        equipment_detections=None,
        equipment_detector_ready: bool = False,
        equipment_detector: EquipmentDetector | None = None,
        pose_fresh: bool = True,
    ) -> dict[str, Any]:
        t = timestamp_ms / 1000.0
        if self.session_start_time is None:
            self.session_start_time = t
        elapsed = max(0.0, t - self.session_start_time)

        response: dict[str, Any] = {
            "side": self.side,
            "pose_detected": landmarks is not None,
            "pose_fresh": bool(pose_fresh),
            "angle": self.raw_angle,
            "smoothed_angle": self.smoothed_angle,
            "angle_velocity": self.angle_velocity,
            "stage": self._stage_for_output(),
            "rep_phase": self.phase,
            "movement_detected": False,
            "movement_direction": "stationary",
            "rep_count": self.rep_count,
            "good_reps": self.good_reps,
            "flawed_reps": self.flawed_reps,
            "target_reps": self.target_reps,
            "session_complete": self._is_complete(),
            "rep_completed": False,
            "rep_duration": None,
            "rep_avg_speed": None,
            "rep_classification": None,
            "rep_form_quality": None,
            "calibrated": self.calibrated,
            "posture_ok": True,
            "posture_issues": [],
            "posture_messages": [],
            "feedback": None,
            "low_visibility": False,
            "weight_detected": False,
            "weight_label": None,
            "dumbbell_required": True,
            "equipment_detector_loaded": equipment_detector_ready,
            "required_equipment": [EQUIPMENT_KEY],
            "equipment_status": equipment_detector.status if equipment_detector else {},
            "equipment_detected": False,
            "equipment_gate_active": False,
            "equipment_gate_state": "missing",
            "equipment_detection": None,
            "equipment_last_hit_age_ms": None,
            "equipment_confidence": None,
            "equipment_evidence_hits": 0,
            "no_dumbbell": False,
            "dumbbell_detector_error": None,
            "elapsed_time": round(elapsed, 2),
        }

        if landmarks is None:
            # The pose engine may be holding a previous frame internally, but
            # when it returns None there is no safe angle to score.
            if not self.equipment_gate.active:
                self.phase = "waiting_for_dumbbell"
            response["stage"] = self._stage_for_output()
            if not equipment_detector_ready:
                response["feedback"] = "Dumbbell detector unavailable — counting is disabled."
            else:
                response["feedback"] = "No person detected — step into frame."
            return response

        try:
            shoulder = landmarks[self.shoulder_idx]
            elbow = landmarks[self.elbow_idx]
            wrist = landmarks[self.wrist_idx]
            hip = landmarks[self.hip_idx]
            opp_shoulder = landmarks[self.opp_shoulder_idx]
            opp_hip = landmarks[self.opp_hip_idx]
        except (IndexError, TypeError):
            response["pose_detected"] = False
            response["feedback"] = "Pose landmarks are incomplete — reposition in frame."
            return response

        if not _visible((shoulder, elbow, wrist)):
            response["low_visibility"] = True
            response["pose_detected"] = True
            response["angle"] = self.raw_angle
            response["smoothed_angle"] = self.smoothed_angle
            response["stage"] = self._stage_for_output()
            response["rep_phase"] = self.phase
            response["feedback"] = (
                f"Can't see your {self.side} arm clearly — keep the arm inside the camera view."
            )
            return response

        body_scale = _body_scale(landmarks)
        detections = (equipment_detections or {}).get(EQUIPMENT_KEY, [])

        gate_snapshot = self.equipment_gate.update(
            timestamp_s=t,
            wrist=wrist,
            detections=detections,
            detector=equipment_detector,
            detector_ready=equipment_detector_ready,
            body_scale=body_scale,
        )

        response.update(
            {
                "equipment_detected": bool(gate_snapshot["current_hit"]),
                "equipment_gate_active": bool(gate_snapshot["active"]),
                "equipment_gate_state": gate_snapshot["state"],
                "equipment_detection": gate_snapshot["detection"],
                "equipment_last_hit_age_ms": gate_snapshot["last_hit_age_ms"],
                "equipment_confidence": gate_snapshot["last_confidence"],
                "equipment_evidence_hits": gate_snapshot["rep_evidence_hits"],
                "weight_detected": bool(gate_snapshot["active"]),
                "weight_label": (
                    gate_snapshot["detection"].get("label")
                    if gate_snapshot["detection"]
                    else None
                ),
                "no_dumbbell": not gate_snapshot["active"],
            }
        )

        # A hard equipment loss cancels an in-progress rep. A short grace
        # period (handled inside the gate) is allowed for normal YOLO misses.
        if not gate_snapshot["active"]:
            if self.phase not in ("waiting_for_dumbbell", "waiting_for_down"):
                self._cancel_attempt()
            else:
                self.phase = "waiting_for_dumbbell"
            response["stage"] = self._stage_for_output()
            response["rep_phase"] = self.phase
            # Telemetry only: publish the live elbow angle even while the
            # dumbbell gate blocks counting. Does not touch rep-counting
            # state (history/smoothing/phase), so counting is unchanged.
            live_angle = _angle_deg(shoulder, elbow, wrist)
            response["angle"] = live_angle
            response["smoothed_angle"] = live_angle
            if not equipment_detector_ready:
                response["feedback"] = (
                    "Dumbbell detector unavailable — Bicep Curl counting is disabled."
                )
            else:
                response["feedback"] = (
                    f"No dumbbell detected near your {self.side} hand — pick it up to start counting."
                )
            return response

        # Use held MediaPipe landmarks for visual continuity but NEVER let a
        # held frame create a state transition or count a rep. This removes a
        # subtle source of hallucinated movement around temporary pose misses.
        if not pose_fresh:
            response.update(
                {
                    "angle": self.raw_angle,
                    "smoothed_angle": self.smoothed_angle,
                    "angle_velocity": 0.0,
                    "stage": self._stage_for_output(),
                    "rep_phase": self.phase,
                    "feedback": "Tracking recovered — continuing from the last trusted pose.",
                }
            )
            return response

        raw_angle = _angle_deg(shoulder, elbow, wrist)
        self.raw_angle = raw_angle
        self.raw_angle_history.append(raw_angle)
        self.angle_samples.append(raw_angle)
        median_angle = _median(self.angle_samples)
        if self.smoothed_angle is None:
            self.smoothed_angle = median_angle
        else:
            self.smoothed_angle = (
                EMA_ALPHA * median_angle + (1.0 - EMA_ALPHA) * self.smoothed_angle
            )

        velocity = 0.0
        if self.last_angle is not None and self.last_timestamp_s is not None:
            dt = t - self.last_timestamp_s
            if dt > 0.001:
                velocity = (self.smoothed_angle - self.last_angle) / dt
        self.angle_velocity = velocity

        movement = abs(velocity) >= MIN_DIRECTION_SPEED_DEG_S or (
            self.last_angle is not None and abs(self.smoothed_angle - self.last_angle) >= 1.5
        )
        if velocity < -MIN_DIRECTION_SPEED_DEG_S:
            direction = "curling_up"
        elif velocity > MIN_DIRECTION_SPEED_DEG_S:
            direction = "returning_down"
        else:
            direction = "stationary"
        response["movement_detected"] = movement
        response["movement_direction"] = direction

        torso_visible = _visible((hip, opp_shoulder, opp_hip))
        issues: list[str] = []
        messages: list[str] = []

        elbow_flare = torso_lean = shoulder_offset = torso_length = None
        if torso_visible:
            elbow_flare = _angle_deg(hip, shoulder, elbow)
            mid_shoulder = _midpoint(shoulder, opp_shoulder)
            mid_hip = _midpoint(hip, opp_hip)
            vertical_ref = _Point(mid_hip.x, mid_hip.y - 1.0)
            torso_lean = _angle_deg(vertical_ref, mid_hip, mid_shoulder)
            torso_length = _distance(shoulder, hip)
            shoulder_offset = hip.y - shoulder.y

            if self.phase in ("waiting_for_down", "down") and not self.calibrated:
                self._calib_samples.append(
                    (elbow_flare, torso_lean, shoulder_offset, max(torso_length, 1e-6))
                )
                if len(self._calib_samples) >= CALIBRATION_FRAMES:
                    self._finish_calibration()

        if self.calibrated and torso_visible:
            if (
                elbow_flare - self._baseline_elbow_flare > ELBOW_FLARE_DELTA_DEG
                or elbow_flare > ELBOW_FLARE_HARD_MAX_DEG
            ):
                issues.append("elbow_flare")
                messages.append(
                    f"Keep your {self.side} elbow closer to your side."
                )

            if abs(torso_lean - self._baseline_torso_lean) > TORSO_LEAN_DELTA_DEG:
                issues.append("torso_sway")
                messages.append("Keep your torso steady and avoid swinging.")

            normalized_shrug = (
                shoulder_offset - self._baseline_shoulder_offset
            ) / self._baseline_torso_length
            if normalized_shrug > SHOULDER_SHRUG_RATIO:
                issues.append("shoulder_shrug")
                messages.append(f"Relax your {self.side} shoulder.")

        angle = float(self.smoothed_angle)
        raw = float(raw_angle)

        # Raw-angle threshold helpers avoid latency from smoothing. Two recent
        # raw observations must agree before a threshold transition is made.
        top_raw_confirmed = sum(1 for v in list(self.raw_angle_history)[-3:] if v <= TOP_ANGLE) >= 1
        top_exit_raw_confirmed = sum(1 for v in list(self.raw_angle_history)[-3:] if v >= TOP_EXIT_ANGLE) >= 1
        return_raw_confirmed = sum(1 for v in list(self.raw_angle_history)[-3:] if v >= RETURN_ANGLE) >= 1
        start_raw_confirmed = sum(1 for v in list(self.raw_angle_history)[-3:] if v <= START_CURL_ANGLE) >= 2

        # ----------------------- Movement state machine -------------------
        if self.phase == "waiting_for_dumbbell":
            if angle >= DOWN_READY_ANGLE:
                self.phase = "down"
                self.rep_down_anchor = angle
            else:
                self.phase = "waiting_for_down"

        elif self.phase == "waiting_for_down":
            if angle >= DOWN_READY_ANGLE:
                self.phase = "down"
                self.rep_down_anchor = angle

        elif self.phase == "down":
            self.rep_down_anchor = max(self.rep_down_anchor or angle, angle)
            excursion_from_down = (self.rep_down_anchor or angle) - angle
            if (angle <= START_CURL_ANGLE or (start_raw_confirmed and velocity <= 3.0)) and excursion_from_down >= 15.0:
                self.phase = "curling_up"
                self.rep_start_time = t
                self.rep_min_angle = angle
                self.rep_angle_travel = 0.0
                self.rep_direction_frames = 1 if velocity < 0 else 0
                self._current_rep_issues = set()
                self.equipment_gate.start_rep(t)

        elif self.phase == "curling_up":
            self.rep_min_angle = min(self.rep_min_angle if self.rep_min_angle is not None else raw, raw)
            if self.last_angle is not None:
                self.rep_angle_travel += abs(angle - self.last_angle)
            if velocity < -MIN_DIRECTION_SPEED_DEG_S:
                self.rep_direction_frames += 1

            if angle <= TOP_ANGLE or top_raw_confirmed:
                self.phase = "top"
            elif angle > START_CURL_ANGLE + 12 and velocity > MIN_DIRECTION_SPEED_DEG_S:
                # The person started but reversed before reaching the top.
                self.partial_rep_count += 1
                self.phase = "down"
                self.rep_min_angle = None
                self.rep_start_time = None
                self.equipment_gate.finish_rep()

        elif self.phase == "top":
            self.rep_min_angle = min(self.rep_min_angle if self.rep_min_angle is not None else raw, raw)
            if self.last_angle is not None:
                self.rep_angle_travel += abs(angle - self.last_angle)
            if (angle >= TOP_EXIT_ANGLE or top_exit_raw_confirmed) and velocity >= 0:
                self.phase = "returning_down"
            self._current_rep_issues.update(issues)

        elif self.phase == "returning_down":
            self.rep_min_angle = min(self.rep_min_angle if self.rep_min_angle is not None else raw, raw)
            if self.last_angle is not None:
                self.rep_angle_travel += abs(angle - self.last_angle)

            if angle <= TOP_ANGLE + 2 or raw <= TOP_ANGLE:
                self.phase = "top"
            elif angle >= RETURN_ANGLE or return_raw_confirmed:
                rep_completed = False
                rep_class = None
                rep_form_quality = None
                self._current_rep_issues.update(issues)
                rep_duration = (
                    t - self.rep_start_time if self.rep_start_time is not None else None
                )
                min_angle = self.rep_min_angle if self.rep_min_angle is not None else angle
                down_anchor = self.rep_down_anchor if self.rep_down_anchor is not None else angle
                range_of_motion = max(0.0, down_anchor - min_angle)

                # Crucially, duration is NOT a rejection criterion. The user
                # asked for a counter that counts valid movement reliably;
                # tempo is reported rather than used to silently discard reps.
                movement_valid = (
                    min_angle <= TOP_ANGLE + 2.0
                    and range_of_motion >= MIN_REP_RANGE
                    and self.rep_direction_frames >= 1
                )
                equipment_valid = self.equipment_gate.can_complete_rep(t)

                if movement_valid and equipment_valid:
                    self.rep_count += 1
                    rep_completed = True
                    rep_class = self._classify_tempo(rep_duration)
                    rep_form_quality = (
                        "needs_improvement" if self._current_rep_issues else "good"
                    )
                    if self._current_rep_issues:
                        self.flawed_reps += 1
                    else:
                        self.good_reps += 1
                elif movement_valid and not equipment_valid:
                    # Do not hallucinate a rep just because the pose movement
                    # was correct. The equipment evidence was insufficient.
                    feedback = "Movement detected, but I need fresh dumbbell evidence before counting the rep."
                else:
                    feedback = "Keep the curl controlled through the full range of motion."

                if rep_completed:
                    feedback = f"Rep {self.rep_count} counted."
                    if rep_class == "slow":
                        feedback = f"Rep {self.rep_count} counted — nice and controlled."
                    elif rep_class == "fast":
                        feedback = f"Rep {self.rep_count} counted — keep the movement controlled."
                    if rep_form_quality == "needs_improvement":
                        feedback += " Watch your form."

                response["rep_duration"] = rep_duration
                response["rep_avg_speed"] = (
                    self.rep_angle_travel / rep_duration
                    if rep_duration and rep_duration > 0
                    else None
                )
                response["rep_classification"] = rep_class
                response["rep_form_quality"] = rep_form_quality
                response["rep_completed"] = rep_completed

                # Reset the attempt regardless of whether it counted, so the
                # next rep cannot inherit stale state.
                self.rep_start_time = None
                self.rep_min_angle = None
                self.rep_angle_travel = 0.0
                self.rep_direction_frames = 0
                self._current_rep_issues = set()
                self.equipment_gate.finish_rep()
                self.phase = "down"
                self.rep_down_anchor = max(angle, DOWN_READY_ANGLE)

        if self.phase in ("curling_up", "top", "returning_down"):
            self._current_rep_issues.update(issues)

        self.last_angle = angle
        self.last_timestamp_s = t

        if response.get("feedback") is None:
            if messages and issues:
                response["feedback"] = messages[0]
            elif not gate_snapshot["active"]:
                response["feedback"] = (
                    f"No dumbbell detected near your {self.side} hand — pick it up to start counting."
                )
            elif self.phase == "down" and movement:
                response["feedback"] = "Ready — curl the dumbbell up."
            else:
                response["feedback"] = None

        response.update(
            {
                "pose_detected": True,
                "pose_fresh": True,
                "angle": raw_angle,
                "smoothed_angle": angle,
                "angle_velocity": velocity,
                "stage": self._stage_for_output(),
                "rep_phase": self.phase,
                "rep_count": self.rep_count,
                "good_reps": self.good_reps,
                "flawed_reps": self.flawed_reps,
                "session_complete": self._is_complete(),
                "calibrated": self.calibrated,
                "posture_ok": len(issues) == 0,
                "posture_issues": issues,
                "posture_messages": messages,
            }
        )
        return response


class SingleArmCurlSession:
    def __init__(
        self,
        side: str,
        target_reps: Optional[int] = None,
        target_sets: int = 1,
        set_number: int = 1,
    ):
        self.engine = PoseEngine()
        self.equipment = EquipmentDetector(EQUIPMENT_EXERCISE_KEY)
        self.analyzer = ArmCurlAnalyzer(side, target_reps)
        self.target_sets = max(1, target_sets)
        self.set_number = max(1, min(set_number, self.target_sets))

    def detect(self, frame, timestamp_ms: int) -> dict[str, Any]:
        landmarks = self.engine.detect(frame, timestamp_ms)
        pose_fresh = not bool(getattr(self.engine, "last_frame_was_held", False))

        focus_points = []
        if landmarks is not None:
            idx = self.analyzer.wrist_idx
            wrist = landmarks[idx]
            if _visible((wrist,)):
                focus_points.append((float(wrist.x), float(wrist.y)))

        equipment_detections = (
            self.equipment.detect(frame, focus_points=focus_points)
            if self.equipment.required_equipment
            else {}
        )
        result = self.analyzer.update(
            landmarks,
            timestamp_ms,
            equipment_detections,
            equipment_detector_ready=self.equipment.ready,
            equipment_detector=self.equipment,
            pose_fresh=pose_fresh,
        )

        equipment_status = self.equipment.status
        dumbbell_status = equipment_status.get(EQUIPMENT_KEY, {})
        result.update(
            {
                "equipment_detector_loaded": self.equipment.ready,
                "required_equipment": self.equipment.required_equipment,
                "equipment_status": equipment_status,
                "equipment_detections": equipment_detections,
                "dumbbell_model_classes": dumbbell_status.get("classes", []),
                "dumbbell_detector_error": dumbbell_status.get("error"),
                "dumbbell_model_path": dumbbell_status.get("model_path"),
                "dumbbell_model_loaded": dumbbell_status.get("loaded", False),
                "landmarks": PoseEngine.landmarks_to_json(landmarks) if landmarks else [],
                "yolo_detections": equipment_detections.get(EQUIPMENT_KEY, []),
                "set_number": self.set_number,
                "target_sets": self.target_sets,
            }
        )
        result["exercise_complete"] = bool(
            result["session_complete"] and self.set_number >= self.target_sets
        )
        return result

    def close(self):
        self.engine.close()
        self.equipment.close()


def _association_score(detection: dict[str, Any], wrist) -> float:
    if detection is None:
        return float("inf")
    box = detection.get("box", {})
    px, py = float(wrist.x), float(wrist.y)
    dx = max(box.get("x1", 0.0) - px, 0.0, px - box.get("x2", 0.0))
    dy = max(box.get("y1", 0.0) - py, 0.0, py - box.get("y2", 0.0))
    distance = math.hypot(dx, dy)
    inside = (
        box.get("x1", 0.0) <= px <= box.get("x2", 0.0)
        and box.get("y1", 0.0) <= py <= box.get("y2", 0.0)
    )
    return distance - (0.05 if inside else 0.0) - 0.03 * float(detection.get("confidence", 0.0))


def _allocate_both_arm_dumbbells(detections, left_wrist, right_wrist, detector, body_scale):
    """Assign current-frame dumbbell detections to wrists without double use."""
    if not detections:
        return [], []

    left_hit = equipment_is_associated(
        detector, EQUIPMENT_KEY, detections, left_wrist, body_scale=body_scale
    )
    right_hit = equipment_is_associated(
        detector, EQUIPMENT_KEY, detections, right_wrist, body_scale=body_scale
    )

    if left_hit is None:
        left_detections = []
    else:
        left_detections = [left_hit]

    if right_hit is None:
        right_detections = []
    else:
        right_detections = [right_hit]

    if left_hit is not None and right_hit is not None:
        left_id = int(left_hit.get("detection_index", -1))
        right_id = int(right_hit.get("detection_index", -2))
        if left_id == right_id:
            if _association_score(left_hit, left_wrist) <= _association_score(right_hit, right_wrist):
                right_alt = equipment_is_associated(
                    detector,
                    EQUIPMENT_KEY,
                    detections,
                    right_wrist,
                    body_scale=body_scale,
                    exclude_detection_ids={left_id},
                )
                right_detections = [right_alt] if right_alt is not None else []
            else:
                left_alt = equipment_is_associated(
                    detector,
                    EQUIPMENT_KEY,
                    detections,
                    left_wrist,
                    body_scale=body_scale,
                    exclude_detection_ids={right_id},
                )
                left_detections = [left_alt] if left_alt is not None else []

    return left_detections, right_detections


class BothArmCurlSession:
    """Both-arm session using one pose inference and unique dumbbell assignment."""

    def __init__(
        self,
        target_reps: Optional[int] = None,
        target_sets: int = 1,
        set_number: int = 1,
    ):
        self.engine = PoseEngine()
        self.equipment = EquipmentDetector(EQUIPMENT_EXERCISE_KEY)
        self.left = ArmCurlAnalyzer("left", target_reps)
        self.right = ArmCurlAnalyzer("right", target_reps)
        self.target_reps = target_reps
        self.target_sets = max(1, target_sets)
        self.set_number = max(1, min(set_number, self.target_sets))
        self.combined_rep_count = 0
        self.combined_good_reps = 0
        self.combined_flawed_reps = 0

    def detect(self, frame, timestamp_ms: int) -> dict[str, Any]:
        landmarks = self.engine.detect(frame, timestamp_ms)
        pose_fresh = not bool(getattr(self.engine, "last_frame_was_held", False))

        focus_points = []
        left_wrist = right_wrist = None
        if landmarks is not None:
            left_wrist = landmarks[LEFT_WRIST]
            right_wrist = landmarks[RIGHT_WRIST]
            if _visible((left_wrist,)):
                focus_points.append((float(left_wrist.x), float(left_wrist.y)))
            if _visible((right_wrist,)):
                focus_points.append((float(right_wrist.x), float(right_wrist.y)))

        equipment_detections = (
            self.equipment.detect(frame, focus_points=focus_points)
            if self.equipment.required_equipment
            else {}
        )

        current_detections = equipment_detections.get(EQUIPMENT_KEY, [])
        body_scale = _body_scale(landmarks)
        left_dets = right_dets = []
        if left_wrist is not None and right_wrist is not None:
            left_dets, right_dets = _allocate_both_arm_dumbbells(
                current_detections,
                left_wrist,
                right_wrist,
                self.equipment,
                body_scale,
            )

        left_result = self.left.update(
            landmarks,
            timestamp_ms,
            {EQUIPMENT_KEY: left_dets},
            equipment_detector_ready=self.equipment.ready,
            equipment_detector=self.equipment,
            pose_fresh=pose_fresh,
        )
        right_result = self.right.update(
            landmarks,
            timestamp_ms,
            {EQUIPMENT_KEY: right_dets},
            equipment_detector_ready=self.equipment.ready,
            equipment_detector=self.equipment,
            pose_fresh=pose_fresh,
        )

        new_count = min(left_result["rep_count"], right_result["rep_count"])
        newly_completed = new_count > self.combined_rep_count
        self.combined_rep_count = max(self.combined_rep_count, new_count)
        if newly_completed:
            if left_result.get("rep_form_quality") == "needs_improvement" or right_result.get(
                "rep_form_quality"
            ) == "needs_improvement":
                self.combined_flawed_reps += 1
            else:
                self.combined_good_reps += 1

        rep_diff = left_result["rep_count"] - right_result["rep_count"]
        sync_ok = abs(rep_diff) <= 1
        if not sync_ok:
            lagging = "right" if rep_diff > 0 else "left"
            feedback = f"Move both arms together — your {lagging} arm is falling behind."
        elif newly_completed:
            feedback = f"Nice, synced rep #{self.combined_rep_count}."
        else:
            feedback = left_result.get("feedback") or right_result.get("feedback")

        equipment_status = self.equipment.status
        model_classes = equipment_status.get(EQUIPMENT_KEY, {}).get("classes", [])
        session_complete = (
            self.target_reps is not None and self.combined_rep_count >= self.target_reps
        )

        return {
            "pose_detected": bool(left_result["pose_detected"] or right_result["pose_detected"]),
            "left_arm": left_result,
            "right_arm": right_result,
            "stage": self._combined_stage(left_result["stage"], right_result["stage"]),
            "rep_count": self.combined_rep_count,
            "good_reps": self.combined_good_reps,
            "flawed_reps": self.combined_flawed_reps,
            "target_reps": self.target_reps,
            "session_complete": session_complete,
            "set_number": self.set_number,
            "target_sets": self.target_sets,
            "exercise_complete": bool(session_complete and self.set_number >= self.target_sets),
            "rep_completed": newly_completed,
            "sync_ok": sync_ok,
            "feedback": feedback,
            "elapsed_time": max(left_result["elapsed_time"], right_result["elapsed_time"]),
            "landmarks": PoseEngine.landmarks_to_json(landmarks) if landmarks else [],
            "yolo_detections": current_detections,
            "equipment_detections": equipment_detections,
            "required_equipment": self.equipment.required_equipment,
            "equipment_detector_loaded": self.equipment.ready,
            "equipment_status": equipment_status,
            "no_dumbbell": bool(left_result["no_dumbbell"] or right_result["no_dumbbell"]),
            "dumbbell_required": True,
            "dumbbell_model_loaded": self.equipment.ready,
            "dumbbell_model_classes": model_classes,
            "dumbbell_detector_error": equipment_status.get(EQUIPMENT_KEY, {}).get("error"),
            "pose_fresh": pose_fresh,
        }

    @staticmethod
    def _combined_stage(left_stage: str, right_stage: str) -> str:
        if left_stage == "up" and right_stage == "up":
            return "up"
        if left_stage == "down" and right_stage == "down":
            return "down"
        return "mixed"

    def close(self):
        self.engine.close()
        self.equipment.close()
