"""
Bicep-curl detection for the production fitness backend.

Important design rule:
    YOLO answers: "Is the required dumbbell present/associated with this hand?"
    MediaPipe answers: "How is the arm moving?"

The two signals are fused in this module.  A rep can NEVER be counted when the
user has never had a dumbbell associated with the target hand, but a brief YOLO
miss during a real curl does not instantly cancel the rep.
"""

from __future__ import annotations

from collections import deque
import math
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

# -------------------------------------------------------------------------
# Bicep-curl tuning
# -------------------------------------------------------------------------

# MediaPipe landmark visibility can dip briefly during fast movement or blur.
# Keep the body-points strict enough to reject garbage, but less strict than
# the old 0.50 all-or-nothing gate so the wrist can survive a brief dip.
MIN_SHOULDER_VISIBILITY = 0.40
MIN_ELBOW_VISIBILITY = 0.40
MIN_WRIST_VISIBILITY = 0.25

# Temporal angle smoothing. Five samples is still responsive at ~30 FPS while
# suppressing one-frame pose spikes.
ANGLE_HISTORY_SIZE = 5

# Movement model. The old implementation required <50° and >160°, which is too
# strict for many camera angles and body geometries.  We instead learn the
# person's best extension angle and use a moderate flexion excursion.
MIN_CURL_RANGE_DEG = 30.0
START_FLEXION_DELTA_DEG = 25.0
MIN_START_ANGLE_DEG = 75.0
MAX_START_ANGLE_DEG = 110.0
RETURN_TOLERANCE_DEG = 25.0
MIN_RETURN_ANGLE_DEG = 110.0

# Timing/debounce. A valid repetition can be slow, but tiny pose jitter should
# never create a rapid double count.
MIN_REP_DURATION = 0.30
MAX_REP_DURATION = 12.0
MIN_REP_INTERVAL = 0.35

# Angle movement required before we expose "movement_detected" in the output.
MOVEMENT_DELTA_DEG = 1.8

# Equipment gating.  Once a real dumbbell is associated with the wrist, keep a
# short-lived latch so motion blur / hand occlusion does not instantly disable
# the rep counter.  The latch is only ever acquired from an actual YOLO hit.
DUMBBELL_GRACE_SECONDS = 1.75

# Personal posture calibration
CALIBRATION_FRAMES = 15
ELBOW_FLARE_DELTA_DEG = 22.0
ELBOW_FLARE_HARD_MAX_DEG = 55.0
TORSO_LEAN_DELTA_DEG = 12.0
SHOULDER_SHRUG_RATIO = 0.08

# Partial-rep coaching
PARTIAL_REP_MARGIN_DEG = 12.0
PARTIAL_REP_MIN_DESCENT_DEG = 20.0
PARTIAL_REP_BOUNCE_DEG = 8.0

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

EQUIPMENT_KEY = "dumbbell"
EQUIPMENT_EXERCISE_KEY = "bicep_curl"

NO_EQUIPMENT_MESSAGE = (
    "No dumbbell detected in your {side} hand — pick up a dumbbell to start counting."
)
MODEL_MISSING_MESSAGE = (
    "Required dumbbell detector is unavailable. Check the backend console. "
    "The Bicep Curl rep counter is disabled until the detector is loaded."
)


class _Point:
    __slots__ = ("x", "y")

    def __init__(self, x: float, y: float):
        self.x = float(x)
        self.y = float(y)


def _midpoint(a, b) -> _Point:
    return _Point((a.x + b.x) / 2.0, (a.y + b.y) / 2.0)


def _distance(a: _Point, b: _Point) -> float:
    return math.hypot(a.x - b.x, a.y - b.y)


def _visible(point, minimum: float) -> bool:
    value = getattr(point, "visibility", None)
    if value is None:
        # Some MediaPipe objects may omit visibility. Position itself is still
        # useful, so don't reject solely because the field is unavailable.
        return True
    return float(value) >= minimum


def _arm_visible(shoulder, elbow, wrist) -> bool:
    return (
        _visible(shoulder, MIN_SHOULDER_VISIBILITY)
        and _visible(elbow, MIN_ELBOW_VISIBILITY)
        and _visible(wrist, MIN_WRIST_VISIBILITY)
    )


def _angle_deg(a, b, c) -> float:
    """Angle at vertex `b`, between rays b->a and b->c."""
    ba_x = a.x - b.x
    ba_y = a.y - b.y
    bc_x = c.x - b.x
    bc_y = c.y - b.y

    ba_len = math.hypot(ba_x, ba_y)
    bc_len = math.hypot(bc_x, bc_y)
    if ba_len < 1e-8 or bc_len < 1e-8:
        return 180.0

    cos_angle = (ba_x * bc_x + ba_y * bc_y) / (ba_len * bc_len)
    cos_angle = max(-1.0, min(1.0, cos_angle))
    return math.degrees(math.acos(cos_angle))


def _point_to_box_distance(point: _Point, box: dict[str, float]) -> float:
    dx = max(box["x1"] - point.x, 0.0, point.x - box["x2"])
    dy = max(box["y1"] - point.y, 0.0, point.y - box["y2"])
    return math.hypot(dx, dy)


# -------------------------------------------------------------------------
# Equipment association / hysteresis
# -------------------------------------------------------------------------


def _equipment_in_hand(
    detector: EquipmentDetector,
    equipment: str,
    detections,
    wrist,
    elbow=None,
):
    """Find a dumbbell near the wrist.

    First use the generic registry association.  If that strict box-distance
    check fails, use a bicep-specific fallback based on normalized forearm
    length. This matters because a dumbbell can be a little farther from the
    wrist landmark than its bounding box suggests while the user is curling.
    """
    detections = detections or []

    hit = equipment_is_associated(detector, equipment, detections, wrist)
    if hit is not None:
        return hit

    forearm = _distance(elbow, wrist) if elbow is not None else 0.10
    # The tolerance is deliberately generous but bounded.  The object must
    # still be an expected YOLO class, so this does not unlock on arbitrary
    # background objects.
    tolerance = max(0.11, min(0.22, forearm * 1.25 + 0.025))

    best = None
    best_score = float("inf")
    for detection in detections:
        if not detection.get("is_expected_class"):
            continue
        box = detection.get("box") or {}
        distance = _point_to_box_distance(wrist, box)
        if distance <= tolerance:
            score = distance - (0.08 * float(detection.get("confidence", 0.0)))
            if score < best_score:
                best = detection
                best_score = score

    return best


class _DumbbellGate:
    """Short-lived per-arm equipment latch.

    `detected_now` is the current YOLO association.
    `active` is the actual permission signal used by the rep counter.

    A gate can only become active from a real detection. Once active, it can
    survive a short YOLO gap to handle motion blur/occlusion. It expires
    completely after the grace period, which prevents no-weight arm motions
    from being counted.
    """

    def __init__(self, grace_seconds: float = DUMBBELL_GRACE_SECONDS):
        self.grace_seconds = grace_seconds
        self.last_seen_s: Optional[float] = None
        self.last_detection: Optional[dict[str, Any]] = None
        self.active = False

    def update(self, detection: Optional[dict[str, Any]], timestamp_s: float) -> tuple[bool, bool]:
        detected_now = detection is not None
        if detected_now:
            self.last_seen_s = timestamp_s
            self.last_detection = detection
            self.active = True
            return True, False

        if (
            self.active
            and self.last_seen_s is not None
            and timestamp_s - self.last_seen_s <= self.grace_seconds
        ):
            return False, True

        self.active = False
        self.last_seen_s = None
        self.last_detection = None
        return False, False

    def close(self):
        self.active = False
        self.last_seen_s = None
        self.last_detection = None


class ArmCurlAnalyzer:
    """Stateful bicep-curl detector for one arm."""

    def __init__(self, side: str, target_reps: Optional[int] = None):
        if side not in ("left", "right"):
            raise ValueError("side must be 'left' or 'right'")

        self.side = side
        cfg = JOINTS[side]
        self.shoulder_idx = cfg["shoulder"]
        self.elbow_idx = cfg["elbow"]
        self.wrist_idx = cfg["wrist"]
        self.hip_idx = cfg["hip"]
        self.opp_shoulder_idx = cfg["opp_shoulder"]
        self.opp_hip_idx = cfg["opp_hip"]

        self.target_reps = target_reps

        # Rep state
        self.stage = "down"
        self.movement = "stationary"
        self.rep_count = 0
        self.good_reps = 0
        self.flawed_reps = 0
        self.partial_rep_count = 0

        # Angle history
        self._angle_history: deque[float] = deque(maxlen=ANGLE_HISTORY_SIZE)
        self.smoothed_angle: Optional[float] = None
        self.last_angle: Optional[float] = None
        self.last_timestamp_s: Optional[float] = None
        self.rep_start_time: Optional[float] = None
        self._rep_angle_acc = 0.0
        self._last_rep_completed_time: Optional[float] = None

        # Adaptive range-of-motion tracking
        self._extension_angle: Optional[float] = None
        self._rep_min_angle: Optional[float] = None
        self._rep_max_angle: Optional[float] = None
        self._attempt_started_at: Optional[float] = None

        # Equipment gate
        self._dumbbell_gate = _DumbbellGate()

        # Session timing
        self.session_start_time: Optional[float] = None

        # Partial rep coaching
        self._attempt_flagged = False

        # Personal posture baseline
        self._calib_samples: list[tuple[float, float, float, float]] = []
        self.calibrated = False
        self._baseline_elbow_flare = 0.0
        self._baseline_torso_lean = 0.0
        self._baseline_shoulder_offset = 0.0
        self._baseline_torso_length = 1.0
        self._current_rep_issues: set[str] = set()

    # ---------------------------------------------------------------
    def _classify_tempo(self, duration: Optional[float]) -> Optional[str]:
        if duration is None:
            return None
        if duration >= 4.0:
            return "too_slow"
        if duration >= 2.0:
            return "slow"
        if duration >= 0.8:
            return "good"
        if duration >= 0.4:
            return "fast"
        return "too_fast"

    def _is_complete(self) -> bool:
        return self.target_reps is not None and self.rep_count >= self.target_reps

    def _finish_calibration(self):
        n = len(self._calib_samples)
        if n == 0:
            return
        self._baseline_elbow_flare = sum(s[0] for s in self._calib_samples) / n
        self._baseline_torso_lean = sum(s[1] for s in self._calib_samples) / n
        self._baseline_shoulder_offset = sum(s[2] for s in self._calib_samples) / n
        self._baseline_torso_length = max(
            sum(s[3] for s in self._calib_samples) / n, 1e-6
        )
        self.calibrated = True

    def _reset_active_rep(self):
        self.stage = "down"
        self.rep_start_time = None
        self._rep_angle_acc = 0.0
        self._rep_min_angle = None
        self._rep_max_angle = None
        self._attempt_started_at = None
        self._attempt_flagged = False
        self._current_rep_issues = set()

    def _adaptive_start_threshold(self) -> float:
        if self._extension_angle is None:
            return MAX_START_ANGLE_DEG
        return max(
            MIN_START_ANGLE_DEG,
            min(MAX_START_ANGLE_DEG, self._extension_angle - 55.0),
        )

    def _return_threshold(self) -> float:
        if self._extension_angle is None:
            return MIN_RETURN_ANGLE_DEG
        return max(MIN_RETURN_ANGLE_DEG, self._extension_angle - RETURN_TOLERANCE_DEG)

    def _register_completed_rep(
        self,
        timestamp_s: float,
        issues: list[str],
        angle_acc: float,
    ) -> tuple[bool, Optional[float], Optional[float], Optional[str], Optional[str], Optional[str]]:
        duration = (
            timestamp_s - self.rep_start_time
            if self.rep_start_time is not None
            else None
        )
        avg_speed = angle_acc / duration if duration and duration > 0 else None

        enough_range = (
            self._extension_angle is not None
            and self._rep_min_angle is not None
            and (self._extension_angle - self._rep_min_angle) >= MIN_CURL_RANGE_DEG
        )
        duration_ok = (
            duration is not None
            and MIN_REP_DURATION <= duration <= MAX_REP_DURATION
        )
        interval_ok = (
            self._last_rep_completed_time is None
            or timestamp_s - self._last_rep_completed_time >= MIN_REP_INTERVAL
        )

        if not (enough_range and duration_ok and interval_ok and angle_acc >= 20.0):
            return False, duration, avg_speed, None, None, None

        self.rep_count += 1
        self._last_rep_completed_time = timestamp_s
        classification = self._classify_tempo(duration)

        if issues:
            quality = "needs_improvement"
            self.flawed_reps += 1
        else:
            quality = "good"
            self.good_reps += 1

        if issues:
            issue_text = ", ".join(i.replace("_", " ") for i in sorted(set(issues)))
            feedback = f"Rep {self.rep_count} counted, but watch your form ({issue_text})."
        elif classification in ("good", "fast"):
            feedback = f"Clean rep — {classification} tempo ({duration:.2f}s)."
        elif classification in ("slow", "too_slow"):
            feedback = f"Good form, nice and controlled ({duration:.2f}s)."
        else:
            feedback = f"Clean rep, but control the tempo ({duration:.2f}s)."

        return True, duration, avg_speed, classification, quality, feedback

    # ---------------------------------------------------------------
    def update(
        self,
        landmarks,
        timestamp_ms: int,
        equipment_detections=None,
        equipment_detector_ready: bool = False,
        equipment_detector: EquipmentDetector | None = None,
    ) -> dict[str, Any]:
        t = timestamp_ms / 1000.0
        if self.session_start_time is None:
            self.session_start_time = t
        elapsed = max(0.0, t - self.session_start_time)

        response: dict[str, Any] = {
            "side": self.side,
            "pose_detected": False,
            "angle": None,
            "smoothed_angle": None,
            "angle_velocity": None,
            "stage": self.stage,
            "movement": self.movement,
            "movement_detected": False,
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
            "equipment_gate_mode": "inactive",
            "equipment_detection": None,
            "no_dumbbell": equipment_detector_ready,
            "dumbbell_detector_error": None,
            "elapsed_time": round(elapsed, 2),
        }

        if not equipment_detector_ready:
            self._dumbbell_gate.close()
            self._reset_active_rep()
            response["dumbbell_detector_error"] = (
                equipment_detector.status.get(EQUIPMENT_KEY, {}).get("error")
                if equipment_detector
                else None
            )
            response["feedback"] = MODEL_MISSING_MESSAGE
            return response

        if landmarks is None:
            # Don't manufacture movement out of missing pose data. The
            # equipment latch remains alive, but the arm state is untouched.
            _, grace = self._dumbbell_gate.update(None, t)
            response["equipment_gate_active"] = self._dumbbell_gate.active
            response["equipment_gate_mode"] = "grace" if grace else "inactive"
            response["no_dumbbell"] = not self._dumbbell_gate.active
            response["equipment_detection"] = self._dumbbell_gate.last_detection
            response["equipment_detected"] = self._dumbbell_gate.last_detection is not None
            response["weight_detected"] = self._dumbbell_gate.last_detection is not None
            response["weight_label"] = (
                self._dumbbell_gate.last_detection.get("label")
                if self._dumbbell_gate.last_detection
                else None
            )
            response["feedback"] = (
                NO_EQUIPMENT_MESSAGE.format(side=self.side)
                if not self._dumbbell_gate.active
                else "Keep your arm in view — tracking your movement."
            )
            return response

        shoulder = landmarks[self.shoulder_idx]
        elbow = landmarks[self.elbow_idx]
        wrist = landmarks[self.wrist_idx]
        hip = landmarks[self.hip_idx]
        opp_shoulder = landmarks[self.opp_shoulder_idx]
        opp_hip = landmarks[self.opp_hip_idx]

        # -------------------------------------------------------------
        # Dumbbell association happens BEFORE rep logic.
        # -------------------------------------------------------------
        equipment_for_hand = (equipment_detections or {}).get(EQUIPMENT_KEY, [])
        weight_hit = _equipment_in_hand(
            equipment_detector,
            EQUIPMENT_KEY,
            equipment_for_hand,
            wrist,
            elbow,
        )
        detected_now, grace_active = self._dumbbell_gate.update(weight_hit, t)
        equipment_active = self._dumbbell_gate.active

        response["equipment_detected"] = detected_now
        response["equipment_gate_active"] = equipment_active
        response["equipment_gate_mode"] = (
            "detected" if detected_now else "grace" if grace_active else "inactive"
        )
        response["equipment_detection"] = (
            weight_hit if weight_hit is not None else self._dumbbell_gate.last_detection
            if equipment_active
            else None
        )
        response["weight_detected"] = equipment_active
        response["weight_label"] = (
            response["equipment_detection"].get("label")
            if response["equipment_detection"]
            else None
        )
        response["no_dumbbell"] = not equipment_active

        # -------------------------------------------------------------
        # Pose visibility / elbow angle
        # -------------------------------------------------------------
        if not _arm_visible(shoulder, elbow, wrist):
            response["pose_detected"] = True
            response["low_visibility"] = True
            response["angle"] = self.last_angle
            response["smoothed_angle"] = self.smoothed_angle
            response["stage"] = self.stage
            response["movement"] = self.movement
            response["feedback"] = (
                NO_EQUIPMENT_MESSAGE.format(side=self.side)
                if not equipment_active
                else f"Can't see your {self.side} arm clearly — keep the elbow and wrist in view."
            )
            return response

        raw_angle = _angle_deg(shoulder, elbow, wrist)
        self._angle_history.append(raw_angle)
        self.smoothed_angle = float(sorted(self._angle_history)[len(self._angle_history) // 2])

        angle_velocity = None
        angle_delta = 0.0
        dt = None
        if self.last_angle is not None and self.last_timestamp_s is not None:
            dt = t - self.last_timestamp_s
            if dt > 0:
                angle_delta = self.smoothed_angle - self.last_angle
                angle_velocity = angle_delta / dt

        movement_detected = abs(angle_delta) >= MOVEMENT_DELTA_DEG and equipment_active

        # Per-frame output values. Keep them initialized even when the
        # equipment gate is inactive so the response contract stays stable.
        rep_completed = False
        rep_duration = None
        rep_avg_speed = None
        rep_class = None
        rep_form_quality = None
        feedback = None

        # -------------------------------------------------------------
        # Posture metrics / calibration (doesn't gate counting).
        # -------------------------------------------------------------
        torso_visible = all(
            _visible(p, 0.30) for p in (hip, opp_shoulder, opp_hip)
        )

        elbow_flare = torso_lean = shoulder_offset = torso_length = None
        if torso_visible:
            elbow_flare = _angle_deg(hip, shoulder, elbow)
            mid_shoulder = _midpoint(shoulder, opp_shoulder)
            mid_hip = _midpoint(hip, opp_hip)
            vertical_ref = _Point(mid_hip.x, mid_hip.y - 1.0)
            torso_lean = _angle_deg(vertical_ref, mid_hip, mid_shoulder)
            torso_length = math.hypot(shoulder.x - hip.x, shoulder.y - hip.y) or 1e-6
            shoulder_offset = hip.y - shoulder.y

            if equipment_active and self.stage == "down" and not self.calibrated:
                self._calib_samples.append(
                    (elbow_flare, torso_lean, shoulder_offset, torso_length)
                )
                if len(self._calib_samples) >= CALIBRATION_FRAMES:
                    self._finish_calibration()

        issues: list[str] = []
        messages: list[str] = []
        if self.calibrated and torso_visible:
            if (
                elbow_flare - self._baseline_elbow_flare > ELBOW_FLARE_DELTA_DEG
                or elbow_flare > ELBOW_FLARE_HARD_MAX_DEG
            ):
                issues.append("elbow_flare")
                messages.append(
                    f"Pin your {self.side} elbow to your side — it's drifting away from your body."
                )

            if abs(torso_lean - self._baseline_torso_lean) > TORSO_LEAN_DELTA_DEG:
                issues.append("torso_sway")
                messages.append("Keep your torso steady — don't swing your body for momentum.")

            normalized_shrug = (
                shoulder_offset - self._baseline_shoulder_offset
            ) / self._baseline_torso_length
            if normalized_shrug > SHOULDER_SHRUG_RATIO:
                issues.append("shoulder_shrug")
                messages.append(
                    f"Relax your {self.side} shoulder — don't shrug it toward your ear."
                )

        # -------------------------------------------------------------
        # Equipment is a HARD prerequisite.
        # No active gate => absolutely no movement state transition.
        # -------------------------------------------------------------
        if not equipment_active:
            self._reset_active_rep()
            self.movement = "no_dumbbell"
        else:
            # Start / maintain the adaptive extension reference.
            if self._extension_angle is None:
                self._extension_angle = self.smoothed_angle
            elif self.stage == "down":
                # Slowly move the reference upward when a more extended arm is
                # observed, but don't chase downward motion once a rep starts.
                self._extension_angle = max(
                    self._extension_angle,
                    self.smoothed_angle,
                )
                self._extension_angle = min(self._extension_angle, 180.0)

            start_threshold = self._adaptive_start_threshold()
            return_threshold = self._return_threshold()
            # ---------------------- DOWN -> UP ------------------------
            if self.stage == "down":
                self.movement = "curling_up" if angle_velocity is not None and angle_velocity < -10.0 else (
                    "moving" if movement_detected else "stationary"
                )

                excursion_from_extension = (
                    self._extension_angle - self.smoothed_angle
                    if self._extension_angle is not None
                    else 0.0
                )

                if excursion_from_extension >= START_FLEXION_DELTA_DEG and self.smoothed_angle <= start_threshold:
                    self.stage = "up"
                    self.movement = "curling_up"
                    self.rep_start_time = t
                    self._rep_min_angle = self.smoothed_angle
                    self._rep_max_angle = self._extension_angle
                    self._rep_angle_acc = 0.0
                    self._attempt_started_at = t
                    self._attempt_flagged = False
                    self._current_rep_issues = set()

            # ------------------------ UP state ------------------------
            elif self.stage == "up":
                self.movement = "curling_up" if angle_velocity is not None and angle_velocity < -10.0 else (
                    "lowering" if angle_velocity is not None and angle_velocity > 10.0 else "moving"
                )

                if self._rep_min_angle is None or self.smoothed_angle < self._rep_min_angle:
                    self._rep_min_angle = self.smoothed_angle
                if self._rep_max_angle is None or self.smoothed_angle > self._rep_max_angle:
                    self._rep_max_angle = self.smoothed_angle

                if self.last_angle is not None:
                    self._rep_angle_acc += abs(self.smoothed_angle - self.last_angle)
                self._current_rep_issues.update(issues)

                # Partial rep coaching: dipped meaningfully and then bounced
                # upward without completing a valid curl cycle.
                if (
                    not self._attempt_flagged
                    and self._rep_min_angle is not None
                    and self._extension_angle is not None
                    and self.smoothed_angle - self._rep_min_angle > PARTIAL_REP_BOUNCE_DEG
                    and self._rep_min_angle > MIN_START_ANGLE_DEG + PARTIAL_REP_MARGIN_DEG
                    and self._extension_angle - self._rep_min_angle > PARTIAL_REP_MIN_DESCENT_DEG
                ):
                    self._attempt_flagged = True
                    self.partial_rep_count += 1
                    feedback = (
                        f"Curl a little higher — you stopped around {self._rep_min_angle:.0f}°."
                    )

                # Complete only after the arm comes back toward the user's
                # learned extension. This keeps the cycle robust while allowing
                # different camera angles and body proportions.
                if self.smoothed_angle >= return_threshold:
                    
                    completed, duration, avg_speed, classification, quality, rep_feedback = (
                        self._register_completed_rep(t, list(self._current_rep_issues), self._rep_angle_acc)
                    )
                    rep_duration = duration
                    rep_avg_speed = avg_speed
                    rep_class = classification
                    rep_form_quality = quality

                    if completed:
                        rep_completed = True
                        feedback = rep_feedback

                    # Whether valid or not, this arm is now back in its down
                    # cycle. A failed attempt will not accidentally count on the
                    # next frame.
                    self._reset_active_rep()

                    # Don't lower the extension reference after a completed
                    # cycle. The observed return angle is useful as a stable
                    # personal baseline for the next repetition.
                    if self.smoothed_angle is not None:
                        self._extension_angle = max(
                            self._extension_angle or self.smoothed_angle,
                            self.smoothed_angle,
                        )
                    self.movement = "completed" if rep_completed else "moving"

                    if not rep_completed and feedback is None:
                        if rep_duration is not None and rep_duration < MIN_REP_DURATION:
                            feedback = "Too fast — control the curl."
                        elif rep_duration is not None and rep_duration > MAX_REP_DURATION:
                            feedback = "That curl took too long — keep a steady rhythm."
                        else:
                            feedback = "Not enough range of motion — curl higher and return under control."

            if self.stage == "down" and movement_detected and self.movement == "stationary":
                self.movement = "moving"

            # If a real dumbbell is actively associated, surface the live form
            # feedback even when it isn't a rep-completion event.
            if feedback is None and messages:
                feedback = messages[0]

        # -------------------------------------------------------------
        self.last_angle = self.smoothed_angle
        self.last_timestamp_s = t

        if not equipment_active:
            feedback = NO_EQUIPMENT_MESSAGE.format(side=self.side)
        elif feedback is None and messages:
            feedback = messages[0]
        elif feedback is None and movement_detected:
            feedback = "Good — keep curling with a controlled movement."

        response.update(
            {
                "pose_detected": True,
                "angle": round(raw_angle, 2),
                "smoothed_angle": round(self.smoothed_angle, 2),
                "angle_velocity": round(angle_velocity, 2) if angle_velocity is not None else None,
                "stage": self.stage,
                "movement": self.movement,
                "movement_detected": movement_detected,
                "rep_count": self.rep_count,
                "good_reps": self.good_reps,
                "flawed_reps": self.flawed_reps,
                "session_complete": self._is_complete(),
                "rep_completed": rep_completed if equipment_active else False,
                "rep_duration": round(rep_duration, 3) if rep_duration is not None else None,
                "rep_avg_speed": round(rep_avg_speed, 2) if rep_avg_speed is not None else None,
                "rep_classification": rep_class,
                "rep_form_quality": rep_form_quality,
                "calibrated": self.calibrated,
                "posture_ok": len(issues) == 0,
                "posture_issues": issues,
                "posture_messages": messages,
                "feedback": feedback,
                "curl_range_reference": round(self._extension_angle, 2) if self._extension_angle is not None else None,
                "curl_min_angle": round(self._rep_min_angle, 2) if self._rep_min_angle is not None else None,
            }
        )
        return response


class SingleArmCurlSession:
    """Single-arm bicep-curl session."""

    def __init__(
        self,
        side: str,
        target_reps: Optional[int] = None,
        target_sets: int = 1,
        set_number: int = 1,
    ):
        self.engine = PoseEngine(
            min_detection_confidence=0.45,
            min_presence_confidence=0.45,
            min_tracking_confidence=0.45,
            min_average_visibility=0.30,
            enable_jump_rejection=False,
        )
        self.equipment = EquipmentDetector(EQUIPMENT_EXERCISE_KEY)
        self.analyzer = ArmCurlAnalyzer(side, target_reps)
        self.target_sets = max(1, target_sets)
        self.set_number = max(1, min(set_number, self.target_sets))

    def detect(self, frame, timestamp_ms: int) -> dict[str, Any]:
        landmarks = self.engine.detect(frame, timestamp_ms)
        equipment_detections = (
            self.equipment.detect(frame) if self.equipment.required_equipment else {}
        )
        result = self.analyzer.update(
            landmarks,
            timestamp_ms,
            equipment_detections,
            equipment_detector_ready=self.equipment.ready,
            equipment_detector=self.equipment,
        )

        result["equipment_detector_loaded"] = self.equipment.ready
        result["required_equipment"] = self.equipment.required_equipment
        result["equipment_status"] = self.equipment.status
        result["equipment_detections"] = equipment_detections

        dumbbell_status = self.equipment.status.get(EQUIPMENT_KEY, {})
        result["dumbbell_model_classes"] = dumbbell_status.get("classes", [])
        result["dumbbell_detector_error"] = dumbbell_status.get("error")
        result["dumbbell_model_path"] = dumbbell_status.get("model_path")
        result["dumbbell_model_loaded"] = dumbbell_status.get("loaded", False)
        result["landmarks"] = PoseEngine.landmarks_to_json(landmarks) if landmarks else []
        result["yolo_detections"] = equipment_detections.get(EQUIPMENT_KEY, [])

        result["set_number"] = self.set_number
        result["target_sets"] = self.target_sets
        result["exercise_complete"] = bool(
            result["session_complete"] and self.set_number >= self.target_sets
        )
        return result

    def close(self):
        self.analyzer._dumbbell_gate.close()
        self.engine.close()
        self.equipment.close()


class BothArmCurlSession:
    """Both-arm bicep-curl session.

    Each arm has its own dumbbell gate and movement state. The combined count is
    `min(left, right)` so one arm can't inflate a bilateral set.
    """

    def __init__(
        self,
        target_reps: Optional[int] = None,
        target_sets: int = 1,
        set_number: int = 1,
    ):
        self.engine = PoseEngine(
            min_detection_confidence=0.45,
            min_presence_confidence=0.45,
            min_tracking_confidence=0.45,
            min_average_visibility=0.30,
            enable_jump_rejection=False,
        )
        self.equipment = EquipmentDetector(EQUIPMENT_EXERCISE_KEY)
        self.left = ArmCurlAnalyzer("left", target_reps)
        self.right = ArmCurlAnalyzer("right", target_reps)
        self.target_reps = target_reps
        self.target_sets = max(1, target_sets)
        self.set_number = max(1, min(set_number, self.target_sets))

        self.combined_rep_count = 0
        self.combined_good_reps = 0
        self.combined_flawed_reps = 0
        self._last_left_quality: Optional[str] = None
        self._last_right_quality: Optional[str] = None

    def detect(self, frame, timestamp_ms: int) -> dict[str, Any]:
        landmarks = self.engine.detect(frame, timestamp_ms)
        equipment_detections = (
            self.equipment.detect(frame) if self.equipment.required_equipment else {}
        )

        left_result = self.left.update(
            landmarks,
            timestamp_ms,
            equipment_detections,
            equipment_detector_ready=self.equipment.ready,
            equipment_detector=self.equipment,
        )
        right_result = self.right.update(
            landmarks,
            timestamp_ms,
            equipment_detections,
            equipment_detector_ready=self.equipment.ready,
            equipment_detector=self.equipment,
        )

        equipment_status = self.equipment.status
        model_classes = equipment_status.get(EQUIPMENT_KEY, {}).get("classes", [])

        if left_result.get("rep_form_quality"):
            self._last_left_quality = left_result["rep_form_quality"]
        if right_result.get("rep_form_quality"):
            self._last_right_quality = right_result["rep_form_quality"]

        new_count = min(left_result["rep_count"], right_result["rep_count"])
        newly_completed = new_count > self.combined_rep_count
        if newly_completed:
            self.combined_rep_count = new_count
            if "needs_improvement" in (
                self._last_left_quality,
                self._last_right_quality,
            ):
                self.combined_flawed_reps += 1
            else:
                self.combined_good_reps += 1

        rep_diff = left_result["rep_count"] - right_result["rep_count"]
        sync_ok = abs(rep_diff) <= 1

        if not sync_ok:
            lagging = "right" if rep_diff > 0 else "left"
            feedback = f"Move both arms together — your {lagging} arm is falling behind."
        elif newly_completed:
            feedback = f"Nice, synced rep #{self.combined_rep_count} on both arms!"
        else:
            feedback = left_result.get("feedback") or right_result.get("feedback")

        missing = [
            r["side"] for r in (left_result, right_result) if r.get("no_dumbbell")
        ]
        if not self.equipment.ready:
            feedback = (
                equipment_status.get(EQUIPMENT_KEY, {}).get("error")
                or MODEL_MISSING_MESSAGE
            )
        elif missing:
            feedback = (
                "No dumbbell detected in your "
                + " and ".join(missing)
                + (" hands" if len(missing) > 1 else " hand")
                + " — please pick up a dumbbell in each hand."
            )

        session_complete = (
            self.target_reps is not None
            and self.combined_rep_count >= self.target_reps
        )
        landmarks_json = PoseEngine.landmarks_to_json(landmarks) if landmarks else []
        exercise_complete = bool(
            session_complete and self.set_number >= self.target_sets
        )

        return {
            "pose_detected": left_result["pose_detected"]
            or right_result["pose_detected"],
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
            "exercise_complete": exercise_complete,
            "rep_completed": newly_completed,
            "sync_ok": sync_ok,
            "feedback": feedback,
            "elapsed_time": max(left_result["elapsed_time"], right_result["elapsed_time"]),
            "landmarks": landmarks_json,
            "yolo_detections": equipment_detections.get(EQUIPMENT_KEY, []),
            "equipment_detections": equipment_detections,
            "required_equipment": self.equipment.required_equipment,
            "equipment_detector_loaded": self.equipment.ready,
            "equipment_status": equipment_status,
            "no_dumbbell": bool(missing),
            "dumbbell_required": True,
            "dumbbell_model_loaded": self.equipment.ready,
            "dumbbell_model_classes": model_classes,
            "dumbbell_detector_error": equipment_status.get(EQUIPMENT_KEY, {}).get("error"),
        }

    @staticmethod
    def _combined_stage(left_stage: str, right_stage: str) -> str:
        if left_stage == "up" and right_stage == "up":
            return "up"
        if left_stage == "down" and right_stage == "down":
            return "down"
        return "mixed"

    def close(self):
        self.left._dumbbell_gate.close()
        self.right._dumbbell_gate.close()
        self.engine.close()
        self.equipment.close()
