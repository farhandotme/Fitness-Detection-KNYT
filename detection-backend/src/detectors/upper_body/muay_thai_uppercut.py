"""
Muay Thai uppercut practice detector.

This follows a visible, camera-checkable sequence: stable guard -> controlled
load/dip -> compact upward hand path with a bent elbow -> reversal -> guard.
MediaPipe Pose cannot reliably see fist rotation, contact, force, or depth, so
those are explained as practice cues rather than claimed as measured results.

Thresholds are initial engineering heuristics, not validated biomechanical
limits or competitive judging criteria. This detector is a solo-practice aid.
"""

import logging
import math
import statistics
import time
from typing import Any, Optional

from src.engines.poseEngine import (
    LEFT_ANKLE,
    LEFT_ELBOW,
    LEFT_HIP,
    LEFT_KNEE,
    LEFT_SHOULDER,
    LEFT_WRIST,
    PoseEngine,
    RIGHT_ANKLE,
    RIGHT_ELBOW,
    RIGHT_HIP,
    RIGHT_KNEE,
    RIGHT_SHOULDER,
    RIGHT_WRIST,
)

logger = logging.getLogger(__name__)

MIN_LANDMARK_VISIBILITY = 0.45
MAX_TARGET_REPS = 200
MAX_TARGET_SETS = 20
MAX_SAFE_TIMESTAMP_MS = (1 << 53) - 1
MAX_TIMESTAMP_GAP_MS = 400
MAX_LANDMARK_JUMP = 0.65

STABLE_STANCE_FRAMES = 8
CALIBRATION_MOVE_TOLERANCE = 0.075
FRAME_EDGE_MARGIN = 0.025
BBOX_TOO_CLOSE = 0.985
BBOX_TOO_FAR = 0.10

# Normalized by calibrated shoulder-to-hip length. These are adjustable
# starting points for making the visible low-to-high arc distinct from a jab,
# hook, arm raise, or ordinary dip. They require tuning against real clips.
MIN_LOAD_DEPTH_RATIO = 0.12
MAX_LOAD_DEPTH_RATIO = 0.95
MIN_UPWARD_TRAVEL_RATIO = 0.16
MAX_SIDEWAYS_TO_UPWARD_RATIO = 0.85
MAX_FINISH_HAND_DROP_RATIO = 0.12
MIN_BENT_ELBOW_DEG = 38.0
MAX_BENT_ELBOW_DEG = 160.0
SOFT_MAX_ELBOW_DEG = 145.0
GUARD_WRIST_DROP_MIN = -0.70
GUARD_WRIST_DROP_MAX = 0.10
GUARD_WRIST_DISTANCE_MAX = 0.85
MIN_CONFIRM_FRAMES = 2
RECOVERY_STABLE_FRAMES = 3
MAX_CYCLE_DURATION = 2.8
MIN_CYCLE_DURATION = 0.12
MAX_TORSO_TILT_CHANGE_DEG = 20.0
MAX_BODY_SHIFT_RATIO = 0.28
MAX_DIP_RATIO = 0.38
MAX_SUPPORT_SHIFT_RATIO = 0.30

UPPERCUT_GUIDE: dict[str, Any] = {
    "title": "Muay Thai Uppercut",
    "summary": (
        "Practise a compact rising punch: start in guard, make a small "
        "controlled dip, drive the fist upward on a short path, and recover "
        "to guard. This camera drill checks visible movement and return, not "
        "palm orientation, impact, power, distance, or fighting effectiveness."
    ),
    "camera_setup": [
        "Use a steady camera around chest height, far enough away to show your head, shoulders, elbows, wrists, hips, knees, and ankles.",
        "Stand at a slight three-quarter angle so both arms and the upper body stay visible. Avoid a fully side-on or fully front-on view if one arm disappears behind your body.",
        "Keep both hands in frame during the dip and punch. Use even lighting and clothing that does not hide your elbows or wrists.",
        "The detector reads wrist, elbow, shoulder, and body landmarks in 2D. It cannot see fist rotation or reliably recover movement toward or away from the camera.",
    ],
    "how_to": [
        {"step": 1, "title": "Set your stance", "instruction": "Stand balanced with soft knees, torso controlled, chin comfortably tucked, and both hands near your cheeks. Hold still until stance calibration finishes."},
        {"step": 2, "title": "Load lightly", "instruction": "Make a small, quick bend through the knees and hips as you prepare the punch. Avoid a deep squat or a long, obvious wind-up."},
        {"step": 3, "title": "Drive upward", "instruction": "Send the punching hand on a compact rising path from around waist or lower-rib height toward chin height. Keep the elbow bent rather than reaching with a straight arm."},
        {"step": 4, "title": "Use the body", "instruction": "Let the legs and punching-side hip help the punch rise. Keep this rotation controlled; the camera cannot confirm force transfer or judge the exact hip turn."},
        {"step": 5, "title": "Protect and recover", "instruction": "Keep the other hand high by your face, then return the punching hand to guard and regain balance before the next rep."},
    ],
    "how_counting_works": [
        "The detector tracks left and right arms separately and requires stable guard, a visible lowering/load, a mainly upward wrist path, a bent elbow near the top, and a return to guard.",
        "A hand raise without a preceding load, a mostly sideways hook-like path, an arm that straightens too far, or an incomplete return does not count.",
        "The pose skeleton cannot verify palm direction, fist shape, target contact, power, intent, or true 3D hip rotation. These remain coaching instructions, not scoring claims.",
        "The default target is 10 reps per selected side. In alternating mode, complete the target on each side; rep_count is the combined total.",
        "Movement thresholds are configurable, normalized heuristics. Test them on varied body sizes, camera placements, and recorded practice before relying on them.",
        "If an arm or the stance is obscured, the detector pauses counting instead of treating missing landmarks as a technique flaw.",
    ],
    "common_mistakes": [
        "Dropping the hands well before the punch or dipping too deeply and telegraphing the movement.",
        "Scooping the fist outward like a hook instead of keeping the visible path compact and rising.",
        "Straightening or forcefully locking the elbow at the top.",
        "Letting the non-punching hand fall away from the face.",
        "Leaning or swaying excessively instead of staying balanced through the punch.",
        "Leaving the punching hand low or extended rather than returning to guard.",
    ],
    "practice_tips": [
        "Start slowly with 5 controlled repetitions per side. Make the load, upward path, and return easy to see before adding speed.",
        "Practise in front of a mirror or with a qualified coach to check palm orientation, hand shape, and hip use—this camera cannot judge those details.",
        "Choose one cue for each set, such as a smaller dip, a tighter rising path, or keeping the other hand high.",
        "Rest between sets and stop if you feel pain. Practise shadow punches without contact unless a qualified coach has set up suitable pads and supervision.",
    ],
}

FLAW_INFO: dict[str, dict[str, str]] = {
    "rear_hand_dropped": {
        "message": "Your other hand dropped while you punched.",
        "fix": "Keep the non-punching hand near your cheek as the uppercut rises.",
        "drill": "Do 5 slow uppercuts per side while checking that the opposite hand stays beside your face.",
    },
    "excessive_torso_movement": {
        "message": "Your torso swayed or leaned a lot during the punch.",
        "fix": "Use a smaller, balanced movement and let your legs and hip assist without tipping your upper body.",
        "drill": "Practise 5 small uppercuts in front of a mirror; pause after each one and check that your shoulders stay over your base.",
    },
    "excessive_dip": {
        "message": "Your dip was deeper than needed for a controlled uppercut.",
        "fix": "Use a short knee bend instead of dropping into a squat.",
        "drill": "Practise 5 small dips without punching, then add a slow rising hand path while keeping the dip shallow.",
    },
    "support_leg_unstable": {
        "message": "Your base shifted noticeably during the punch.",
        "fix": "Keep your feet grounded and make the uppercut smaller until you can stay balanced.",
        "drill": "Practise 5 light uppercuts per side with a pause in guard after each rep; check that your feet stay planted.",
    },
    "elbow_overextended": {
        "message": "Your arm opened more than needed at the top.",
        "fix": "Keep a comfortable bend in the elbow through the rising path; do not force it straight.",
        "drill": "Do 5 slow uppercuts while stopping just short of full extension, then return to guard.",
    },
}


def _validate_integer(value: Any, name: str, minimum: int, maximum: int) -> int:
    if type(value) is not int or not minimum <= value <= maximum:
        raise ValueError(f"{name} must be an integer from {minimum} to {maximum}.")
    return value


def _validate_target_reps(value: Any) -> Optional[int]:
    if value is None:
        return None
    return _validate_integer(value, "target_reps", 1, MAX_TARGET_REPS)


def _validate_selected_side(value: Any) -> str:
    if not isinstance(value, str) or value not in ("left", "right", "alternating"):
        raise ValueError("selected_leg must be 'left', 'right', or 'alternating'.")
    return value


def _validate_timestamp_ms(value: Any) -> int:
    if type(value) is not int or value < 0 or value > MAX_SAFE_TIMESTAMP_MS:
        raise ValueError("timestamp_ms must be a finite, non-negative integer.")
    return value


class _Point:
    __slots__ = ("x", "y", "visibility")

    def __init__(self, x: float, y: float, visibility: float = 1.0):
        self.x = float(x)
        self.y = float(y)
        self.visibility = float(visibility)


def _get_point(landmarks, index: int):
    try:
        return landmarks[index] if landmarks is not None else None
    except (IndexError, KeyError, TypeError, ValueError, AttributeError):
        return None


def _coordinate(point, name: str) -> Optional[float]:
    try:
        value = getattr(point, name, None)
        if isinstance(value, bool):
            return None
        value = float(value)
    except Exception:
        return None
    if not math.isfinite(value) or not 0.0 <= value <= 1.0:
        return None
    return value


def _visibility(point) -> float:
    try:
        value = getattr(point, "visibility", None)
        if isinstance(value, bool):
            return 0.0
        value = float(value)
    except Exception:
        return 0.0
    return value if math.isfinite(value) and 0.0 <= value <= 1.0 else 0.0


def _visible(points, threshold: float = MIN_LANDMARK_VISIBILITY) -> bool:
    return all(
        point is not None
        and _visibility(point) >= threshold
        and _coordinate(point, "x") is not None
        and _coordinate(point, "y") is not None
        for point in points
    )


def _copy_point(point) -> _Point:
    return _Point(_coordinate(point, "x"), _coordinate(point, "y"), _visibility(point))


def _mean_point(points: list[_Point]) -> _Point:
    return _Point(
        statistics.fmean(p.x for p in points),
        statistics.fmean(p.y for p in points),
        statistics.fmean(p.visibility for p in points),
    )


def _midpoint(a: _Point, b: _Point) -> _Point:
    return _Point((a.x + b.x) / 2.0, (a.y + b.y) / 2.0)


def _distance(a: _Point, b: _Point) -> float:
    return math.hypot(a.x - b.x, a.y - b.y)


def _angle_deg(a: _Point, b: _Point, c: _Point) -> float:
    v1 = (a.x - b.x, a.y - b.y)
    v2 = (c.x - b.x, c.y - b.y)
    d1 = math.hypot(*v1)
    d2 = math.hypot(*v2)
    if d1 < 1e-8 or d2 < 1e-8:
        return float("nan")
    cosine = max(-1.0, min(1.0, (v1[0] * v2[0] + v1[1] * v2[1]) / (d1 * d2)))
    return math.degrees(math.acos(cosine))


def _torso_angle(shoulder_mid: _Point, hip_mid: _Point) -> float:
    dx = shoulder_mid.x - hip_mid.x
    dy = shoulder_mid.y - hip_mid.y
    return math.degrees(math.atan2(abs(dx), max(1e-8, abs(dy))))


def _sanitize_json(value):
    if value is None or isinstance(value, (str, bool, int)):
        return value
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, dict):
        return {str(k): _sanitize_json(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_sanitize_json(v) for v in value]
    try:
        numeric = float(value)
        return numeric if math.isfinite(numeric) else None
    except (TypeError, ValueError, OverflowError):
        return None


def _frame_framing(points: list[_Point]) -> Optional[str]:
    if not points:
        return "Keep your head, arms, hips, and feet in view."
    if any(
        p.x < FRAME_EDGE_MARGIN
        or p.x > 1.0 - FRAME_EDGE_MARGIN
        or p.y < FRAME_EDGE_MARGIN
        or p.y > 1.0 - FRAME_EDGE_MARGIN
        for p in points
    ):
        return "Step back slightly and keep both hands and your full stance inside the frame."
    width = max(p.x for p in points) - min(p.x for p in points)
    height = max(p.y for p in points) - min(p.y for p in points)
    if width > BBOX_TOO_CLOSE or height > BBOX_TOO_CLOSE:
        return "Step back so your whole stance and both hands fit in frame."
    if width < BBOX_TOO_FAR or height < BBOX_TOO_FAR:
        return "Move closer or adjust the camera so your shoulders, arms, and stance are easy to see."
    return None


class _UppercutTracker:
    """A per-arm guard -> load -> upward drive -> return state machine."""

    def __init__(self, side: str):
        self.side = side
        self.count = 0
        self.stage = "WAIT_GUARD"
        self.elbow_angle: Optional[float] = None
        self.incomplete_recoveries = 0
        self.last_event: Optional[dict[str, Any]] = None
        self._reset_cycle()

    @property
    def active(self) -> bool:
        return self.stage in ("LOAD", "DRIVE", "PEAK_OR_REVERSAL", "RECOVERY")

    def _reset_cycle(self):
        self._cycle_start: Optional[float] = None
        self._guard_rel_y: Optional[float] = None
        self._guard_rel_x: Optional[float] = None
        self._low_rel_y = -math.inf
        self._low_rel_x = 0.0
        self._peak_rel_y = math.inf
        self._peak_elbow_angle: Optional[float] = None
        self._upward_confirm = 0
        self._reversal_confirm = 0
        self._return_confirm = 0
        self._max_hip_dip = 0.0
        self._max_torso_change = 0.0
        self._max_body_shift = 0.0
        self._max_support_shift = 0.0
        self._max_rear_hand_drop = -math.inf
        self._max_upward = 0.0
        self._max_sideways = 0.0

    def reset_for_recalibration(self):
        self.stage = "WAIT_GUARD"
        self._reset_cycle()

    def cancel_for_pause(self):
        if self.active:
            self.incomplete_recoveries += 1
        self.stage = "WAIT_GUARD"
        self._reset_cycle()

    def tracking_lost(self):
        if self.active:
            self.incomplete_recoveries += 1
        self.stage = "WAIT_GUARD"
        self._reset_cycle()

    def _guard_ok(self, wrist_rel_x: float, wrist_rel_y: float, scale: float, angle: float) -> bool:
        drop = wrist_rel_y / scale
        distance = math.hypot(wrist_rel_x, wrist_rel_y) / scale
        return (
            GUARD_WRIST_DROP_MIN <= drop <= GUARD_WRIST_DROP_MAX
            and distance <= GUARD_WRIST_DISTANCE_MAX
            and math.isfinite(angle)
            and MIN_BENT_ELBOW_DEG <= angle <= MAX_BENT_ELBOW_DEG
        )

    def update(
        self,
        t: float,
        shoulder: _Point,
        elbow: _Point,
        wrist: _Point,
        other_shoulder: _Point,
        other_wrist: _Point,
        scale: float,
        hip_dip_ratio: float,
        torso_change: float,
        shoulder_shift: float,
        support_shift: float,
        enabled: bool,
    ) -> dict[str, Any]:
        self.last_event = None
        self.elbow_angle = _angle_deg(shoulder, elbow, wrist)
        if not enabled:
            self.stage = "WAIT_GUARD"
            self._reset_cycle()
            return {"completed": False, "feedback": None}

        scale = max(scale, 1e-5)
        rel_x = wrist.x - shoulder.x
        rel_y = wrist.y - shoulder.y
        angle = self.elbow_angle
        other_drop = (other_wrist.y - other_shoulder.y) / scale

        if self.stage == "WAIT_GUARD":
            if self._guard_ok(rel_x, rel_y, scale, angle):
                self.stage = "GUARD"
                self._guard_rel_x = rel_x
                self._guard_rel_y = rel_y
                return {"completed": False, "feedback": "Guard set. Make a small dip, then drive the fist upward."}
            return {"completed": False, "feedback": "Bring both hands back near your cheeks before the next uppercut."}

        if self.stage == "GUARD":
            load_depth = (
                (rel_y - self._guard_rel_y) / scale
                if self._guard_rel_y is not None
                else 0.0
            )
            if load_depth >= MIN_LOAD_DEPTH_RATIO:
                self._cycle_start = t
                self._low_rel_y = rel_y
                self._low_rel_x = rel_x
                self._peak_rel_y = rel_y
                self._max_upward = 0.0
                self._max_sideways = 0.0
                self._max_hip_dip = hip_dip_ratio
                self._max_torso_change = torso_change
                self._max_body_shift = shoulder_shift
                self._max_support_shift = support_shift
                self._max_rear_hand_drop = other_drop
                self.stage = "LOAD"
            elif self._guard_ok(rel_x, rel_y, scale, angle):
                if self._guard_rel_y is None or self._guard_rel_x is None:
                    self._guard_rel_x = rel_x
                    self._guard_rel_y = rel_y
            else:
                return {"completed": False, "feedback": "Reset your hand near guard before loading the uppercut."}
            return {"completed": False, "feedback": None}

        if self._guard_rel_y is None or self._guard_rel_x is None:
            self.stage = "GUARD"
            self._reset_cycle()
            return {"completed": False, "feedback": None}

        self._max_hip_dip = max(self._max_hip_dip, hip_dip_ratio)
        self._max_torso_change = max(self._max_torso_change, torso_change)
        self._max_body_shift = max(self._max_body_shift, shoulder_shift)
        self._max_support_shift = max(self._max_support_shift, support_shift)
        self._max_rear_hand_drop = max(self._max_rear_hand_drop, other_drop)

        if self.stage == "LOAD":
            if self._cycle_start is not None and t - self._cycle_start > MAX_CYCLE_DURATION:
                self.tracking_lost()
                return {"completed": False, "feedback": "Reset in guard; do not hold the hand low before the punch."}
            load_depth = (self._low_rel_y - self._guard_rel_y) / scale
            if rel_y > self._low_rel_y:
                self._low_rel_y = rel_y
                self._low_rel_x = rel_x
                load_depth = (self._low_rel_y - self._guard_rel_y) / scale
            if load_depth > MAX_LOAD_DEPTH_RATIO:
                self.tracking_lost()
                return {"completed": False, "feedback": "Use a smaller, controlled dip rather than dropping very low."}
            upward = (self._low_rel_y - rel_y) / scale
            sideways = abs(rel_x - self._low_rel_x) / scale
            self._max_upward = max(self._max_upward, upward)
            self._max_sideways = max(self._max_sideways, sideways)
            finish_drop = rel_y / scale
            path_is_upward = (
                upward >= MIN_UPWARD_TRAVEL_RATIO
                and upward >= max(0.04, sideways * MAX_SIDEWAYS_TO_UPWARD_RATIO)
                and finish_drop <= MAX_FINISH_HAND_DROP_RATIO
                and math.isfinite(angle)
                and MIN_BENT_ELBOW_DEG <= angle <= MAX_BENT_ELBOW_DEG
            )
            if path_is_upward:
                self._upward_confirm += 1
                if self._upward_confirm >= MIN_CONFIRM_FRAMES:
                    self.stage = "DRIVE"
                    self._peak_rel_y = rel_y
                    self._peak_elbow_angle = angle
            else:
                self._upward_confirm = 0
                if rel_y <= self._guard_rel_y + scale * 0.05:
                    self.stage = "GUARD"
                    self._reset_cycle()
                    return {"completed": False, "feedback": "Show a clear rising path from the load; a hand raise alone is not enough."}
            return {"completed": False, "feedback": None}

        if self.stage == "DRIVE":
            upward = (self._low_rel_y - rel_y) / scale
            sideways = abs(rel_x - self._low_rel_x) / scale
            self._max_upward = max(self._max_upward, upward)
            self._max_sideways = max(self._max_sideways, sideways)
            if rel_y < self._peak_rel_y:
                self._peak_rel_y = rel_y
                self._peak_elbow_angle = angle
            if (
                not math.isfinite(angle)
                or angle < MIN_BENT_ELBOW_DEG
                or angle > MAX_BENT_ELBOW_DEG
                or upward < MIN_UPWARD_TRAVEL_RATIO
                or upward < sideways * MAX_SIDEWAYS_TO_UPWARD_RATIO
            ):
                self.tracking_lost()
                return {"completed": False, "feedback": "Keep the uppercut compact and rising; avoid a sideways scoop or straight-arm reach."}
            if self._cycle_start is not None and t - self._cycle_start > MAX_CYCLE_DURATION:
                self.tracking_lost()
                return {"completed": False, "feedback": "Reset in guard and practise one controlled uppercut at a time."}
            if rel_y > self._peak_rel_y + scale * 0.045:
                self._reversal_confirm += 1
                if self._reversal_confirm >= 2:
                    self.stage = "RECOVERY"
                    self._return_confirm = 0
            else:
                self._reversal_confirm = 0
            return {"completed": False, "feedback": None}

        if self.stage == "RECOVERY":
            returned = (
                abs(rel_y - self._guard_rel_y) / scale <= 0.22
                and abs(rel_x - self._guard_rel_x) / scale <= 0.35
                and self._guard_ok(rel_x, rel_y, scale, angle)
            )
            self._return_confirm = self._return_confirm + 1 if returned else 0
            if self._cycle_start is not None and t - self._cycle_start > MAX_CYCLE_DURATION:
                self.tracking_lost()
                return {"completed": False, "feedback": "Return to guard promptly, then reset before the next rep."}
            if self._return_confirm < RECOVERY_STABLE_FRAMES:
                return {"completed": False, "feedback": None}

            duration = t - self._cycle_start if self._cycle_start is not None else 0.0
            if not MIN_CYCLE_DURATION <= duration <= MAX_CYCLE_DURATION:
                self.tracking_lost()
                return {"completed": False, "feedback": "Movement was too quick or too long to verify. Repeat it at a controlled pace."}

            flaws = self._form_flaws()
            quality = "good" if not flaws else "needs_improvement"
            self.count += 1
            analysis = {
                "hand": self.side,
                "duration": round(duration, 3),
                "peak_upward_travel_ratio": round(self._max_upward, 3),
                "load_depth_ratio": round(
                    (self._low_rel_y - self._guard_rel_y) / scale, 3
                ),
                "peak_elbow_angle_deg": (
                    round(self._peak_elbow_angle, 1)
                    if self._peak_elbow_angle is not None
                    and math.isfinite(self._peak_elbow_angle)
                    else None
                ),
                "recovery_confirmed": True,
                "checks": {
                    "started_from_guard": True,
                    "visible_load": (
                        (self._low_rel_y - self._guard_rel_y) / scale
                        >= MIN_LOAD_DEPTH_RATIO
                    ),
                    "upward_path": self._max_upward >= MIN_UPWARD_TRAVEL_RATIO,
                    "elbow_bent": (
                        self._peak_elbow_angle is not None
                        and MIN_BENT_ELBOW_DEG
                        <= self._peak_elbow_angle
                        <= MAX_BENT_ELBOW_DEG
                    ),
                    "returned_to_guard": True,
                    "fist_rotation_or_impact_measured": False,
                },
            }
            self.last_event = {
                "duration": duration,
                "classification": quality,
                "flaws": flaws,
                "analysis": analysis,
                "avg_speed": self._max_upward / duration if duration > 0 else None,
            }
            self.stage = "GUARD"
            self._reset_cycle()
            return {"completed": True, "feedback": None}

        return {"completed": False, "feedback": None}

    def _form_flaws(self) -> list[dict[str, str]]:
        codes = []
        if self._max_rear_hand_drop > 0.28:
            codes.append("rear_hand_dropped")
        if self._max_torso_change > MAX_TORSO_TILT_CHANGE_DEG or self._max_body_shift > MAX_BODY_SHIFT_RATIO:
            codes.append("excessive_torso_movement")
        if self._max_hip_dip > MAX_DIP_RATIO:
            codes.append("excessive_dip")
        if self._max_support_shift > MAX_SUPPORT_SHIFT_RATIO:
            codes.append("support_leg_unstable")
        if self._peak_elbow_angle is not None and self._peak_elbow_angle > SOFT_MAX_ELBOW_DEG:
            codes.append("elbow_overextended")
        return [
            {
                "code": code,
                "message": FLAW_INFO[code]["message"],
                "fix": FLAW_INFO[code]["fix"],
            }
            for code in codes
        ]


class MuayThaiUppercutAnalyzer:
    """Bilateral uppercut analyzer with stable stance and camera checks."""

    def __init__(
        self,
        target_reps: Optional[int] = 10,
        selected_leg: str = "alternating",
        forward_sign: int = 0,
    ):
        self.target_reps = _validate_target_reps(target_reps)
        self.selected_leg = _validate_selected_side(selected_leg)
        if type(forward_sign) is not int or forward_sign not in (-1, 0, 1):
            raise ValueError("forward_sign must be -1, 0, or 1.")
        self.forward_sign = forward_sign
        self.left = _UppercutTracker("left")
        self.right = _UppercutTracker("right")
        self.good_reps = 0
        self.flawed_reps = 0
        self.flaw_counts: dict[str, int] = {}
        self._guide_sent = False
        self._calibration_frames: list[dict[str, _Point]] = []
        self._stance_streak = 0
        self._last_calibration_points: Optional[dict[str, _Point]] = None
        self._last_points: Optional[dict[str, _Point]] = None
        self._last_timestamp_ms: Optional[int] = None
        self._baseline_shoulder: Optional[_Point] = None
        self._baseline_hip: Optional[_Point] = None
        self._baseline_ankles: Optional[_Point] = None
        self._baseline_torso_angle: Optional[float] = None
        self._baseline_torso_length: Optional[float] = None
        self.ready = False
        self.paused = False
        self._session_start: Optional[float] = None
        self._paused_since_ms: Optional[int] = None
        self._paused_total_ms = 0

    @staticmethod
    def get_guide() -> dict[str, Any]:
        return UPPERCUT_GUIDE

    def check_timestamp(self, timestamp_ms: Any, *, accept: bool = False) -> bool:
        timestamp = _validate_timestamp_ms(timestamp_ms)
        previous = self._last_timestamp_ms
        if previous is not None and timestamp <= previous:
            detail = "Duplicate" if timestamp == previous else "Out-of-order"
            raise ValueError(f"{detail} timestamp_ms; observation was not processed.")
        gap = timestamp - previous if previous is not None else 0
        if accept:
            self._last_timestamp_ms = timestamp
        return gap > MAX_TIMESTAMP_GAP_MS

    def _active_side(self) -> str:
        if self.selected_leg in ("left", "right"):
            return self.selected_leg
        return "left" if self.left.count <= self.right.count else "right"

    def _is_complete(self) -> bool:
        if self.target_reps is None:
            return False
        if self.selected_leg == "left":
            return self.left.count >= self.target_reps
        if self.selected_leg == "right":
            return self.right.count >= self.target_reps
        return self.left.count >= self.target_reps and self.right.count >= self.target_reps

    def _extract_points(self, landmarks) -> dict[str, _Point]:
        indices = {
            "left_shoulder": LEFT_SHOULDER,
            "right_shoulder": RIGHT_SHOULDER,
            "left_elbow": LEFT_ELBOW,
            "right_elbow": RIGHT_ELBOW,
            "left_wrist": LEFT_WRIST,
            "right_wrist": RIGHT_WRIST,
            "left_hip": LEFT_HIP,
            "right_hip": RIGHT_HIP,
            "left_knee": LEFT_KNEE,
            "right_knee": RIGHT_KNEE,
            "left_ankle": LEFT_ANKLE,
            "right_ankle": RIGHT_ANKLE,
        }
        return {name: _get_point(landmarks, index) for name, index in indices.items()}

    @staticmethod
    def _required_keys():
        return (
            "left_shoulder", "right_shoulder",
            "left_elbow", "right_elbow",
            "left_wrist", "right_wrist",
            "left_hip", "right_hip",
            "left_knee", "right_knee",
            "left_ankle", "right_ankle",
        )

    def _frame_points(self, points: dict[str, _Point]) -> list[_Point]:
        return [points[k] for k in self._required_keys()]

    def _stable_calibration_frame(self, points: dict[str, _Point]) -> bool:
        required = self._frame_points(points)
        if not _visible(required):
            return False
        shoulder = _midpoint(points["left_shoulder"], points["right_shoulder"])
        hip = _midpoint(points["left_hip"], points["right_hip"])
        torso = _distance(shoulder, hip)
        if torso < 0.08:
            return False
        if _torso_angle(shoulder, hip) > 35:
            return False
        for side in ("left", "right"):
            sh, elbow, wrist = (
                points[f"{side}_shoulder"],
                points[f"{side}_elbow"],
                points[f"{side}_wrist"],
            )
            angle = _angle_deg(sh, elbow, wrist)
            drop = (wrist.y - sh.y) / torso
            if not (
                GUARD_WRIST_DROP_MIN <= drop <= GUARD_WRIST_DROP_MAX
                and _distance(sh, wrist) / torso <= GUARD_WRIST_DISTANCE_MAX
                and math.isfinite(angle)
                and MIN_BENT_ELBOW_DEG <= angle <= MAX_BENT_ELBOW_DEG
            ):
                return False
            knee_angle = _angle_deg(
                points[f"{side}_hip"],
                points[f"{side}_knee"],
                points[f"{side}_ankle"],
            )
            if not math.isfinite(knee_angle) or knee_angle < 85:
                return False
        return True

    def _calibration_stable_against_previous(self, points: dict[str, _Point]) -> bool:
        previous = self._last_calibration_points
        if previous is None:
            return True
        scale = max(
            _distance(
                _midpoint(previous["left_shoulder"], previous["right_shoulder"]),
                _midpoint(previous["left_hip"], previous["right_hip"]),
            ),
            1e-5,
        )
        return all(
            _distance(points[key], previous[key]) / scale <= CALIBRATION_MOVE_TOLERANCE
            for key in self._required_keys()
        )

    def _finish_calibration(self):
        frames = self._calibration_frames[-STABLE_STANCE_FRAMES:]
        if len(frames) < STABLE_STANCE_FRAMES:
            return
        means = {
            key: _mean_point([frame[key] for frame in frames])
            for key in self._required_keys()
        }
        self._baseline_shoulder = _midpoint(means["left_shoulder"], means["right_shoulder"])
        self._baseline_hip = _midpoint(means["left_hip"], means["right_hip"])
        self._baseline_ankles = _midpoint(means["left_ankle"], means["right_ankle"])
        self._baseline_torso_length = max(
            _distance(self._baseline_shoulder, self._baseline_hip), 1e-5
        )
        self._baseline_torso_angle = _torso_angle(
            self._baseline_shoulder, self._baseline_hip
        )
        self.ready = True
        self.left.reset_for_recalibration()
        self.right.reset_for_recalibration()

    def _mark_tracking_unavailable(self, response=None):
        self.left.tracking_lost()
        self.right.tracking_lost()
        self.ready = False
        self._stance_streak = 0
        self._calibration_frames.clear()
        self._last_calibration_points = None
        self._last_points = None
        if response is not None:
            response["ready"] = False
            response["stance_ok"] = False
            response["left_stage"] = self.left.stage
            response["right_stage"] = self.right.stage
            response["incomplete_recoveries"] = (
                self.left.incomplete_recoveries + self.right.incomplete_recoveries
            )
            active = self._active_side()
            response["active_leg"] = active
            response["current_phase"] = (
                self.left.stage if active == "left" else self.right.stage
            )

    def _check_jump(self, points: dict[str, _Point]) -> bool:
        previous = self._last_points
        self._last_points = {k: _copy_point(v) for k, v in points.items() if v is not None}
        if previous is None:
            return False
        shoulder = _midpoint(points["left_shoulder"], points["right_shoulder"])
        hip = _midpoint(points["left_hip"], points["right_hip"])
        scale = max(_distance(shoulder, hip), 1e-5)
        return any(
            key in previous and _distance(points[key], previous[key]) / scale > MAX_LANDMARK_JUMP
            for key in self._required_keys()
        )

    def _calibrate(self, points, response) -> bool:
        if not self._stable_calibration_frame(points):
            self._stance_streak = 0
            self._calibration_frames.clear()
            self._last_calibration_points = None
            response["stance_message"] = (
                "Stand balanced with both hands near your cheeks; keep shoulders, elbows, wrists, hips, knees, and ankles visible."
            )
            response["feedback"] = response["stance_message"]
            response["camera_quality"] = "calibrating"
            response["coaching"] = {
                "phase": "calibration",
                "instruction": response["stance_message"],
                "tip": "Use a steady three-quarter view and hold still for a moment.",
            }
            return False

        if not self._calibration_stable_against_previous(points):
            self._stance_streak = 0
            self._calibration_frames.clear()
        frame = {key: _copy_point(points[key]) for key in self._required_keys()}
        self._calibration_frames.append(frame)
        self._calibration_frames = self._calibration_frames[-STABLE_STANCE_FRAMES:]
        self._stance_streak = len(self._calibration_frames)
        self._last_calibration_points = frame
        response["stance_message"] = (
            "Hold your balanced guard still while the camera calibrates."
        )
        response["feedback"] = response["stance_message"]
        response["camera_quality"] = "calibrating"
        response["coaching"] = {
            "phase": "calibration",
            "instruction": response["stance_message"],
            "tip": f"Stable guard: {self._stance_streak}/{STABLE_STANCE_FRAMES} frames.",
        }
        if self._stance_streak >= STABLE_STANCE_FRAMES:
            self._finish_calibration()
            response["ready"] = True
            response["stance_ok"] = True
            response["stance_message"] = "Guard calibrated. Begin one controlled uppercut."
            response["feedback"] = response["stance_message"]
            response["camera_quality"] = "good"
        return self.ready

    def _form_geometry(self, points):
        shoulder = _midpoint(points["left_shoulder"], points["right_shoulder"])
        hip = _midpoint(points["left_hip"], points["right_hip"])
        ankles = _midpoint(points["left_ankle"], points["right_ankle"])
        torso = max(_distance(shoulder, hip), 1e-5)
        hip_dip = max(0.0, (hip.y - self._baseline_hip.y) / torso)
        torso_change = abs(_torso_angle(shoulder, hip) - self._baseline_torso_angle)
        shoulder_shift = _distance(shoulder, self._baseline_shoulder) / torso
        support_shift = _distance(ankles, self._baseline_ankles) / torso
        return shoulder, hip, torso, hip_dip, torso_change, shoulder_shift, support_shift

    def control(self, action: str, timestamp_ms: Optional[int] = None) -> dict[str, Any]:
        accepted = action in ("pause", "resume", "reset", "recalibrate")
        control_time = (
            _validate_timestamp_ms(timestamp_ms)
            if timestamp_ms is not None
            else self._last_timestamp_ms
        )
        if control_time is not None:
            self.check_timestamp(control_time, accept=True)
        if action == "pause":
            if not self.paused:
                self._paused_since_ms = control_time
            self.left.cancel_for_pause()
            self.right.cancel_for_pause()
            self.paused = True
        elif action == "resume":
            self._close_paused_interval(control_time)
            self.paused = False
            self.recalibrate()
        elif action == "recalibrate":
            self._close_paused_interval(control_time)
            self.recalibrate()
        elif action == "reset":
            target_reps = self.target_reps
            selected = self.selected_leg
            forward_sign = self.forward_sign
            last_timestamp = self._last_timestamp_ms
            self.__init__(target_reps, selected, forward_sign)
            self._last_timestamp_ms = last_timestamp
        return {
            "type": "control_ack",
            "action": action,
            "accepted": accepted,
            "paused": self.paused,
            "selected_leg": self.selected_leg,
            "message": (
                "Session reset." if action == "reset"
                else "Recalibration started." if action == "recalibrate"
                else "Session paused." if action == "pause"
                else "Session resumed." if action == "resume"
                else "Unknown control action."
            ),
        }

    def recalibrate(self):
        self.left.reset_for_recalibration()
        self.right.reset_for_recalibration()
        self.ready = False
        self._stance_streak = 0
        self._calibration_frames.clear()
        self._last_calibration_points = None
        self._baseline_shoulder = None
        self._baseline_hip = None
        self._baseline_ankles = None
        self._baseline_torso_angle = None
        self._baseline_torso_length = None

    def _close_paused_interval(self, timestamp_ms):
        if self._paused_since_ms is not None and timestamp_ms is not None:
            self._paused_total_ms += max(0, timestamp_ms - self._paused_since_ms)
        self._paused_since_ms = None

    def update(self, landmarks, timestamp_ms: int) -> dict[str, Any]:
        timestamp_gap = self.check_timestamp(timestamp_ms, accept=True)
        t = self._last_timestamp_ms / 1000.0
        if self._session_start is None:
            self._session_start = t
        paused_ms = self._paused_total_ms
        if self.paused and self._paused_since_ms is not None:
            paused_ms += max(0, self._last_timestamp_ms - self._paused_since_ms)
        elapsed = max(0.0, t - self._session_start - paused_ms / 1000.0)
        active = self._active_side()
        total = self.left.count + self.right.count
        response: dict[str, Any] = {
            "pose_detected": False,
            "ready": self.ready,
            "stance_ok": self.ready,
            "stance_message": None,
            "framing_ok": True,
            "framing_message": None,
            "left_knee_angle": None,
            "right_knee_angle": None,
            "left_stage": self.left.stage,
            "right_stage": self.right.stage,
            "left_count": self.left.count,
            "right_count": self.right.count,
            "rep_count": total,
            "target_reps": self.target_reps,
            "good_reps": self.good_reps,
            "flawed_reps": self.flawed_reps,
            "rep_completed": False,
            "rep_form_quality": None,
            "session_complete": self._is_complete(),
            "strike_leg": None,
            "strike_duration": None,
            "strike_avg_speed": None,
            "strike_classification": None,
            "feedback": None,
            "low_visibility": False,
            "elapsed_time": round(elapsed, 2),
            "exercise_guide": None,
            "coaching": None,
            "leg_visibility": {"left": False, "right": False},
            "rep_analysis": None,
            "rep_flaws": [],
            "flaw_counts": dict(self.flaw_counts),
            "practice_focus": None,
            "selected_leg": self.selected_leg,
            "active_leg": active,
            "current_phase": self.left.stage if active == "left" else self.right.stage,
            "camera_quality": "unknown",
            "camera_quality_message": None,
            "camera_forward_direction": None,
            "incomplete_recoveries": (
                self.left.incomplete_recoveries + self.right.incomplete_recoveries
            ),
            "left_knee_lift_ratio": None,
            "right_knee_lift_ratio": None,
            "left_forward_drive_ratio": None,
            "right_forward_drive_ratio": None,
            "paused": self.paused,
        }
        if not self._guide_sent:
            response["exercise_guide"] = UPPERCUT_GUIDE
            self._guide_sent = True
        if self.paused:
            response["feedback"] = "Session paused."
            response["camera_quality"] = "paused"
            response["coaching"] = {
                "phase": "paused",
                "instruction": response["feedback"],
                "tip": "Your completed reps are held until you reset the session.",
            }
            return response
        if self._is_complete():
            response["feedback"] = "Target complete. Rest before the next set."
            response["session_complete"] = True
            response["camera_quality"] = "good"
            response["camera_quality_message"] = "Target complete; no further reps will be counted."
            response["coaching"] = {
                "phase": "complete",
                "instruction": response["feedback"],
                "tip": "Rest, then start another set or reset the exercise.",
            }
            return response
        if timestamp_gap:
            landmarks = None
        if landmarks is None:
            self._mark_tracking_unavailable(response)
            response["low_visibility"] = True
            response["feedback"] = (
                "Frame timing jumped; return to a stable guard before continuing."
                if timestamp_gap
                else "No person detected — step into frame."
            )
            response["camera_quality"] = "poor_visibility" if timestamp_gap else "no_person"
            response["camera_quality_message"] = response["feedback"]
            response["coaching"] = {
                "phase": "setup",
                "instruction": response["feedback"],
                "tip": "Keep both hands, shoulders, hips, knees, and ankles visible.",
            }
            return response

        points = self._extract_points(landmarks)
        required = self._frame_points(points)
        if not _visible(required):
            self._mark_tracking_unavailable(response)
            response["low_visibility"] = True
            response["camera_quality"] = "poor_visibility"
            response["feedback"] = "I can't see your arms and stance clearly; adjust the camera and try again."
            response["camera_quality_message"] = response["feedback"]
            response["coaching"] = {
                "phase": "show_body",
                "instruction": response["feedback"],
                "tip": "Use a three-quarter view and keep both elbows, wrists, hips, knees, and ankles in frame.",
            }
            return response

        response["pose_detected"] = True
        response["leg_visibility"] = {
            side: _visible((points[f"{side}_hip"], points[f"{side}_knee"], points[f"{side}_ankle"]))
            for side in ("left", "right")
        }
        response["left_knee_angle"] = _angle_deg(
            points["left_hip"], points["left_knee"], points["left_ankle"]
        )
        response["right_knee_angle"] = _angle_deg(
            points["right_hip"], points["right_knee"], points["right_ankle"]
        )

        framing = _frame_framing(required)
        if framing:
            self._mark_tracking_unavailable(response)
            response["framing_ok"] = False
            response["framing_message"] = framing
            response["low_visibility"] = True
            response["camera_quality"] = "off_center"
            response["feedback"] = framing
            response["camera_quality_message"] = framing
            response["coaching"] = {
                "phase": "setup",
                "instruction": framing,
                "tip": "Keep your hands and full stance inside the frame.",
            }
            return response
        if self._check_jump(points):
            self._mark_tracking_unavailable(response)
            response["low_visibility"] = True
            response["camera_quality"] = "poor_visibility"
            response["feedback"] = "Pose tracking jumped unexpectedly; hold guard still and let the camera reacquire you."
            response["camera_quality_message"] = response["feedback"]
            return response

        if not self.ready:
            self._calibrate(points, response)
            response["ready"] = self.ready
            response["stance_ok"] = self.ready
            response["left_stage"] = self.left.stage
            response["right_stage"] = self.right.stage
            response["current_phase"] = (
                self.left.stage if active == "left" else self.right.stage
            )
            return response

        shoulder, hip, torso, hip_dip, torso_change, shoulder_shift, support_shift = (
            self._form_geometry(points)
        )
        if self._baseline_torso_length is not None:
            torso = self._baseline_torso_length
        left_arm_ok = _visible(
            (points["left_shoulder"], points["left_elbow"], points["left_wrist"])
        )
        right_arm_ok = _visible(
            (points["right_shoulder"], points["right_elbow"], points["right_wrist"])
        )
        if not (left_arm_ok and right_arm_ok):
            self._mark_tracking_unavailable(response)
            response["low_visibility"] = True
            response["camera_quality"] = "poor_visibility"
            response["feedback"] = "Keep both arms visible so the punch and guarding hand can be checked."
            response["camera_quality_message"] = response["feedback"]
            return response

        sides = ("left", "right")
        results = {}
        for side in sides:
            tracker = self.left if side == "left" else self.right
            own = points[f"{side}_wrist"]
            other = points["right_wrist" if side == "left" else "left_wrist"]
            results[side] = tracker.update(
                t,
                points[f"{side}_shoulder"],
                points[f"{side}_elbow"],
                own,
                points["right_shoulder" if side == "left" else "left_shoulder"],
                other,
                torso,
                hip_dip,
                torso_change,
                shoulder_shift,
                support_shift,
                side == active,
            )
        for side, tracker in (("left", self.left), ("right", self.right)):
            response[f"{side}_stage"] = tracker.stage
            response[f"{side}_count"] = tracker.count
        response["rep_count"] = self.left.count + self.right.count
        response["ready"] = self.ready
        response["stance_ok"] = self.ready
        response["camera_quality"] = "good"
        response["current_phase"] = self.left.stage if active == "left" else self.right.stage
        completed_side = next(
            (side for side in sides if results[side]["completed"]), None
        )
        feedback = next(
            (results[side]["feedback"] for side in sides if results[side]["feedback"]),
            None,
        )
        if completed_side:
            tracker = self.left if completed_side == "left" else self.right
            event = tracker.last_event or {}
            flaws = event.get("flaws", [])
            response["rep_completed"] = True
            response["strike_leg"] = completed_side
            response["strike_duration"] = event.get("duration")
            response["strike_avg_speed"] = event.get("avg_speed")
            response["strike_classification"] = event.get("classification")
            response["rep_form_quality"] = event.get("classification")
            response["rep_analysis"] = event.get("analysis")
            response["rep_flaws"] = flaws
            self.flawed_reps += bool(flaws)
            self.good_reps += not bool(flaws)
            for flaw in flaws:
                code = flaw["code"]
                self.flaw_counts[code] = self.flaw_counts.get(code, 0) + 1
            feedback = (
                flaws[0]["message"] if flaws
                else f"Clean {completed_side} uppercut. Return to guard before the next rep."
            )
        response["good_reps"] = self.good_reps
        response["flawed_reps"] = self.flawed_reps
        response["flaw_counts"] = dict(self.flaw_counts)
        response["session_complete"] = self._is_complete()
        if self.flaw_counts:
            top = max(self.flaw_counts, key=self.flaw_counts.get)
            response["practice_focus"] = {
                "code": top,
                "count": self.flaw_counts[top],
                "message": FLAW_INFO[top]["message"],
                "drill": FLAW_INFO[top]["drill"],
            }
        if feedback is None:
            current_stage = self.left.stage if active == "left" else self.right.stage
            feedback = {
                "WAIT_GUARD": "Bring both hands near your cheeks to set guard.",
                "GUARD": "Guard set — make a small dip, then drive the fist up.",
                "LOAD": "Small load — keep the dip controlled, then punch upward.",
                "DRIVE": "Drive the fist up on a compact path; keep the elbow bent.",
                "PEAK_OR_REVERSAL": "Return the hand to guard and regain balance.",
                "RECOVERY": "Bring the hand fully back to guard.",
            }.get(current_stage, "Practise a controlled uppercut and return to guard.")
        response["feedback"] = feedback
        response["coaching"] = {
            "phase": self.left.stage if active == "left" else self.right.stage,
            "instruction": feedback,
            "tip": (
                "Keep the other hand near your cheek; the camera checks its position, "
                "but cannot measure fist rotation or hip power."
            ),
        }
        return response


class MuayThaiUppercutSession:
    """PoseEngine wrapper using the shared exercise session/set protocol."""

    def __init__(
        self,
        target_reps: Optional[int] = 10,
        target_sets: int = 1,
        set_number: int = 1,
        selected_leg: str = "alternating",
        forward_sign: int = 0,
    ):
        self.target_reps = _validate_target_reps(target_reps)
        self.target_sets = _validate_integer(target_sets, "target_sets", 1, MAX_TARGET_SETS)
        self.set_number = _validate_integer(set_number, "set_number", 1, self.target_sets)
        self.selected_leg = _validate_selected_side(selected_leg)
        if type(forward_sign) is not int or forward_sign not in (-1, 0, 1):
            raise ValueError("forward_sign must be -1, 0, or 1.")
        self.forward_sign = forward_sign
        self.analyzer = MuayThaiUppercutAnalyzer(
            self.target_reps, self.selected_leg, self.forward_sign
        )
        self.engine = PoseEngine()
        self._closed = False
        self._last_error_log = 0.0

    def detect(self, frame, timestamp_ms: int) -> dict[str, Any]:
        if self._closed:
            raise RuntimeError("MuayThaiUppercutSession is closed.")
        gap = self.analyzer.check_timestamp(timestamp_ms, accept=False)
        inference_failed = False
        if gap or self.analyzer.paused or self.analyzer._is_complete():
            landmarks = None
        else:
            try:
                landmarks = self.engine.detect(frame, timestamp_ms)
            except Exception:
                now = time.monotonic()
                if now - self._last_error_log >= 5.0:
                    logger.exception("Uppercut pose inference failed.")
                    self._last_error_log = now
                landmarks = None
                inference_failed = True
        result = self.analyzer.update(landmarks, timestamp_ms)
        if inference_failed:
            result["feedback"] = "Pose tracking failed for this frame; hold guard and try again."
            result["camera_quality"] = "poor_visibility"
            result["camera_quality_message"] = result["feedback"]
        try:
            raw_landmarks = (
                PoseEngine.landmarks_to_json(landmarks) if landmarks else []
            )
        except Exception:
            raw_landmarks = []
        safe_landmarks = _sanitize_json(raw_landmarks)
        result["landmarks"] = safe_landmarks if isinstance(safe_landmarks, list) else []
        result["set_number"] = self.set_number
        result["target_sets"] = self.target_sets
        result["exercise_complete"] = bool(
            result["session_complete"] and self.set_number >= self.target_sets
        )
        return result

    def control(self, action: str, timestamp_ms: Optional[int] = None) -> dict[str, Any]:
        if self._closed:
            raise RuntimeError("MuayThaiUppercutSession is closed.")
        return self.analyzer.control(action, timestamp_ms)

    def close(self):
        if not self._closed:
            self._closed = True
            self.engine.close()
