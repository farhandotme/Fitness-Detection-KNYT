"""
Straight knee-strike practice detector.

The detector follows the supplied rules: calibrate a stable stance and the
camera's projected forward direction, track both legs independently, require
a lifted/flexed knee plus measurable forward drive, and count only after the
striking foot returns to its calibrated stance position. A vertical knee raise
alone is not a rep.

Thresholds below are initial, configurable engineering heuristics—not
competitive judging criteria or validated biomechanical limits. This detector
does not estimate impact force or prove that a strike would work on an opponent.
"""

import math
import logging
import statistics
import time
from typing import Any, Optional

from src.engines.poseEngine import (
    LEFT_ANKLE,
    LEFT_HIP,
    LEFT_KNEE,
    LEFT_SHOULDER,
    PoseEngine,
    RIGHT_ANKLE,
    RIGHT_HIP,
    RIGHT_KNEE,
    RIGHT_SHOULDER,
)

logger = logging.getLogger(__name__)

# MediaPipe Pose landmark indices for the foot points used only to estimate
# which horizontal direction the user's toes face in a side/three-quarter view.
LEFT_HEEL_INDEX = 29
RIGHT_HEEL_INDEX = 30
LEFT_FOOT_INDEX = 31
RIGHT_FOOT_INDEX = 32

MIN_LANDMARK_VISIBILITY = 0.45
MAX_TARGET_REPS = 200
MAX_TARGET_SETS = 20
TORSO_INCLINE_STANDING_MIN_DEG = 55.0
STABLE_STANCE_FRAMES = 8
CALIBRATION_MOVE_TOLERANCE = 0.10
CAMERA_DIRECTION_MIN_PROJECTION = 0.008
CAMERA_DIRECTION_MIN_VOTES = 4
MIN_CALIBRATION_KNEE_ANGLE_DEG = 95.0
MAX_CALIBRATION_KNEE_ANGLE_DEG = 180.0
MAX_CALIBRATION_KNEE_ANGLE_DIFFERENCE_DEG = 55.0
MIN_NEUTRAL_KNEE_DROP_RATIO = 0.12
MIN_CALIBRATION_LEG_LENGTH = 0.10
MAX_CALIBRATION_LEG_LENGTH = 1.50
MAX_CALIBRATION_LEG_LENGTH_RATIO = 2.0
MAX_CALIBRATION_DIRECTION_DISAGREEMENT = 0.20
MAX_NORMALIZED_LANDMARK_JUMP = 0.70
MAX_NORMALIZED_LANDMARK_SPEED = 18.0
MAX_SUBJECT_SHIFT_RATIO = 0.65
MAX_TIMESTAMP_GAP_MS = 400.0
MAX_SAFE_TIMESTAMP_MS = (1 << 53) - 1

# Configurable starting heuristics normalized by calibrated hip-to-ankle length.
MIN_KNEE_LIFT_RATIO = 0.12
MIN_FORWARD_DRIVE_RATIO = 0.10
MIN_FORWARD_TO_LIFT_RATIO = 0.65
MIN_KNEE_FLEXION_DELTA_DEG = 18.0
MIN_BENT_KNEE_ANGLE_DEG = 158.0
MIN_LIFT_CONFIRM_FRAMES = 2
MIN_DRIVE_CONFIRM_FRAMES = 2
REVERSAL_DELTA_RATIO = 0.025
RECOVERY_LIFT_MAX_RATIO = 0.08
RECOVERY_HOME_TOLERANCE_RATIO = 0.20
RECOVERY_STABLE_FRAMES = 4
MIN_CYCLE_DURATION = 0.12
MAX_CYCLE_DURATION = 8.0
MAX_UNCERTAIN_GAP_SECONDS = 0.40
MAX_TORSO_LEAN_CHANGE_DEG = 22.0
MAX_SUPPORT_LEG_SHIFT_RATIO = 0.28
FOOT_LEADS_KNEE_MARGIN_RATIO = 0.10

FRAME_EDGE_MARGIN = 0.025
BBOX_TOO_CLOSE = 0.98
BBOX_TOO_FAR = 0.10

STRAIGHT_KNEE_GUIDE: dict[str, Any] = {
    "title": "Straight Knee Strike",
    "summary": (
        "Practise one controlled knee strike: begin in a stable stance, lift "
        "and bend the knee, drive it forward and upward, then return the foot "
        "to the same stance before the next rep. This camera exercise checks "
        "visible movement and recovery—not impact force or fighting effectiveness."
    ),
    "camera_setup": [
        "Use a steady camera at about hip height, far enough away to show your head, hips, both knees, ankles, heels, and feet.",
        "Use a side-on or three-quarter view. Keep both feet visible and point your toes generally toward the direction you intend to strike.",
        "The detector estimates screen-space forward direction from visible heel-to-foot landmarks. If your view is nearly front-on, depth movement may disappear from the image; turn side-on or three-quarter. forward_sign only sets left/right screen direction and cannot recover hidden depth.",
        "Use even lighting, a plain background, and clothing that does not hide your knees or ankles. Pause if the striking leg or supporting foot is obscured.",
    ],
    "how_to": [
        {"step": 1, "title": "Starting stance", "instruction": "Stand tall and balanced with both feet on or near the floor. Let your shoulders relax and keep your torso controlled. Hold still briefly so the camera can calibrate your stance."},
        {"step": 2, "title": "Lift and fold", "instruction": "Raise one knee toward your torso and bend the leg. Lead with the knee; do not simply swing a mostly straight leg."},
        {"step": 3, "title": "Drive", "instruction": "Move the bent knee forward and upward through your intended target line. A knee that only rises vertically is treated as a knee lift, not a completed strike."},
        {"step": 4, "title": "Recover", "instruction": "Retract the leg and lower the foot toward its starting position. Stay controlled and let the camera see the return."},
        {"step": 5, "title": "Reset", "instruction": "Regain a stable stance before the next strike. The rep is counted only after the return is confirmed; holding the knee up does not complete it."},
    ],
    "how_counting_works": [
        "Each leg has its own state machine: stance → knee lift → forward drive → peak/reversal → recovery.",
        "A rep counts once, after the knee has lifted and flexed, driven forward/upward, and the foot has returned near its calibrated starting position for several reliable observations.",
        "A vertical-only knee raise, a mostly straight-leg swing, or an incomplete recovery does not count as a completed rep.",
        "The default practice target is 10 reps per selected leg. In alternating mode, complete the target with each leg; rep_count is the combined total.",
        "Initial movement thresholds are configurable heuristics. They are normalized to your calibrated leg length, but should still be tuned against recorded examples.",
        "If the relevant landmarks are hidden or unreliable, counting pauses; the detector reports unclear tracking rather than treating it as a technique failure.",
    ],
    "common_mistakes": [
        "Starting before the stance calibration finishes.",
        "Lifting the knee straight upward without moving it forward.",
        "Swinging the lower leg while the knee stays relatively straight.",
        "Leaning or twisting excessively to create apparent knee travel.",
        "Dropping the foot somewhere different and starting the next rep before regaining stance.",
        "Turning front-on or hiding the feet so forward direction and recovery cannot be judged.",
    ],
    "practice_tips": [
        "Begin with slow shadow repetitions and make the knee path clear before adding speed.",
        "Practise one leg at a time first; choose alternating mode once each side can return to a steady stance.",
        "Use the live coaching cue to work on one point—forward drive, torso control, or recovery—during the next few reps.",
        "Take a short rest between sets and stop if you feel pain. The counter is a solo-practice aid, not a substitute for a qualified Muay Thai coach.",
    ],
}

FLAW_INFO: dict[str, dict[str, str]] = {
    "excessive_torso_movement": {
        "message": "Your torso moved a lot during the strike.",
        "fix": "Keep your upper body controlled and let the knee create the movement; a steady torso makes the knee path easier to repeat.",
        "drill": "Do 5 slow knee strikes per side in front of a mirror, pausing after each one to check your shoulders stayed controlled.",
    },
    "foot_swings_out": {
        "message": "Your foot appeared to swing ahead of the knee.",
        "fix": "Lead with the bent knee and keep the lower leg folded and controlled instead of swinging the foot.",
        "drill": "Practise 5 small knee lifts per side, checking that the knee moves first and the lower leg stays relaxed.",
    },
    "support_leg_unstable": {
        "message": "Your supporting leg moved noticeably.",
        "fix": "Keep your base steady and practise a smaller, controlled strike before increasing range.",
        "drill": "Hold a comfortable stance and do 5 low-height knee drives per side while keeping the supporting foot planted.",
    },
}


def _validate_integer(value: Any, name: str, minimum: int, maximum: int) -> int:
    if type(value) is not int:
        raise ValueError(f"{name} must be an integer from {minimum} to {maximum}.")
    if not minimum <= value <= maximum:
        raise ValueError(f"{name} must be from {minimum} to {maximum}.")
    return value


def _validate_target_reps(value: Any) -> Optional[int]:
    if value is None:
        return None
    return _validate_integer(value, "target_reps", 1, MAX_TARGET_REPS)


def _validate_selected_leg(value: Any) -> str:
    if value not in ("left", "right", "alternating"):
        raise ValueError("selected_leg must be 'left', 'right', or 'alternating'.")
    return value


def _validate_forward_sign(value: Any) -> int:
    if type(value) is not int or value not in (-1, 0, 1):
        raise ValueError("forward_sign must be -1, 0, or 1.")
    return value


def _validate_timestamp_ms(value: Any) -> int:
    if type(value) is not int:
        raise ValueError("timestamp_ms must be a finite, non-negative number.")
    if value < 0 or value > MAX_SAFE_TIMESTAMP_MS:
        raise ValueError("timestamp_ms must be a finite, non-negative number.")
    return value


class _Point:
    __slots__ = ("x", "y", "visibility")

    def __init__(self, x: float, y: float, visibility: float = 1.0):
        self.x = float(x)
        self.y = float(y)
        self.visibility = float(visibility)


def _get_point(landmarks, index: int):
    if landmarks is None:
        return None
    try:
        return landmarks[index]
    except (IndexError, KeyError, TypeError, ValueError, AttributeError):
        return None


def _point_visibility(point) -> float:
    if point is None:
        return 0.0
    try:
        value = getattr(point, "visibility", None)
    except Exception:
        return 0.0
    if isinstance(value, bool):
        return 0.0
    try:
        value = float(value)
    except Exception:
        return 0.0
    return value if math.isfinite(value) and 0.0 <= value <= 1.0 else 0.0


def _coordinate(point, name: str) -> Optional[float]:
    try:
        value = getattr(point, name, None)
    except Exception:
        return None
    if isinstance(value, bool):
        return None
    try:
        value = float(value)
    except Exception:
        return None
    if not math.isfinite(value) or not 0.0 <= value <= 1.0:
        return None
    return value


def _visible(points, threshold: float = MIN_LANDMARK_VISIBILITY) -> bool:
    for point in points:
        if (
            point is None
            or _point_visibility(point) < threshold
            or _coordinate(point, "x") is None
            or _coordinate(point, "y") is None
        ):
            return False
    return True


def _copy_point(point) -> _Point:
    x = _coordinate(point, "x")
    y = _coordinate(point, "y")
    if x is None or y is None:
        raise ValueError("Cannot copy a landmark with invalid coordinates.")
    return _Point(x, y, _point_visibility(point))


def _sanitize_json_value(value):
    """Keep a PoseEngine payload JSON-safe without changing its container shape."""
    if isinstance(value, bool) or value is None or isinstance(value, (str, int)):
        return value
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, dict):
        return {
            key: _sanitize_json_value(item)
            for key, item in value.items()
            if isinstance(key, str)
        }
    if isinstance(value, (list, tuple)):
        return [_sanitize_json_value(item) for item in value]
    return None


def _mean_point(points) -> _Point:
    # Coordinate medians make the neutral baseline less sensitive to a single
    # noisy pose-estimation frame than an arithmetic mean.
    return _Point(
        statistics.median(p.x for p in points),
        statistics.median(p.y for p in points),
        statistics.median(_point_visibility(p) for p in points),
    )


def _midpoint(a, b) -> _Point:
    return _Point((a.x + b.x) / 2.0, (a.y + b.y) / 2.0)


def _distance(a, b) -> float:
    return math.hypot(a.x - b.x, a.y - b.y)


def _angle_deg(a, b, c) -> float:
    bax, bay = a.x - b.x, a.y - b.y
    bcx, bcy = c.x - b.x, c.y - b.y
    denom = math.hypot(bax, bay) * math.hypot(bcx, bcy)
    if denom <= 1e-9:
        return 0.0
    cosine = max(-1.0, min(1.0, (bax * bcx + bay * bcy) / denom))
    return math.degrees(math.acos(cosine))


def _torso_incline_deg(mid_shoulder, mid_hip) -> Optional[float]:
    dx = mid_shoulder.x - mid_hip.x
    dy = mid_hip.y - mid_shoulder.y
    if abs(dx) < 1e-9 and abs(dy) < 1e-9:
        return None
    return math.degrees(math.atan2(abs(dy), max(abs(dx), 1e-9)))


def _forward_direction_sign(landmarks) -> int:
    """Infer screen-left/right from heel -> toe projection; 0 means unclear."""
    projections: list[float] = []
    for heel_idx, toe_idx in (
        (LEFT_HEEL_INDEX, LEFT_FOOT_INDEX),
        (RIGHT_HEEL_INDEX, RIGHT_FOOT_INDEX),
    ):
        heel = _get_point(landmarks, heel_idx)
        toe = _get_point(landmarks, toe_idx)
        if _visible((heel, toe), threshold=0.50):
            dx = float(toe.x) - float(heel.x)
            if abs(dx) >= CAMERA_DIRECTION_MIN_PROJECTION:
                projections.append(dx)

    if not projections:
        return 0
    positive = sum(1 for dx in projections if dx > 0)
    negative = sum(1 for dx in projections if dx < 0)
    if positive == negative:
        return 0
    return 1 if positive > negative else -1


def _framing_feedback(points: list[_Point]) -> Optional[str]:
    if not points:
        return "Keep your full body and both feet in view."
    if any(
        p.x < FRAME_EDGE_MARGIN
        or p.x > 1.0 - FRAME_EDGE_MARGIN
        or p.y < FRAME_EDGE_MARGIN
        or p.y > 1.0 - FRAME_EDGE_MARGIN
        for p in points
    ):
        return "Part of your body or a foot is near the frame edge — step back and keep both legs visible."
    if len(points) < 4:
        return None
    width = max(p.x for p in points) - min(p.x for p in points)
    height = max(p.y for p in points) - min(p.y for p in points)
    if width > BBOX_TOO_CLOSE or height > BBOX_TOO_CLOSE:
        return "You're too close to the camera — step back so both legs and feet fit in frame."
    if width < BBOX_TOO_FAR and height < BBOX_TOO_FAR:
        return "You're too far from the camera — move closer while keeping both feet visible."
    return None


def _relative_xy(point, hip) -> tuple[float, float]:
    return point.x - hip.x, point.y - hip.y


def _round_optional(value: Optional[float], digits: int = 3):
    return None if value is None else round(float(value), digits)


class _KneeTracker:
    """One calibrated, independent state machine for one leg."""

    _ACTIVE_STAGES = {
        "KNEE_LIFT",
        "KNEE_DRIVE",
        "PEAK_OR_REVERSAL",
        "RECOVERY",
    }

    def __init__(self, label: str):
        self.label = label
        self.stage = "UNCERTAIN"
        self.count = 0
        self.incomplete_recoveries = 0
        self.smoothed_angle: Optional[float] = None
        self.baseline_hip: Optional[_Point] = None
        self.baseline_knee: Optional[_Point] = None
        self.baseline_ankle: Optional[_Point] = None
        self.baseline_angle: Optional[float] = None
        self.leg_length = 0.0

        self._cycle_start_time: Optional[float] = None
        self._lift_candidate_start: Optional[float] = None
        self._lift_confirm_frames = 0
        self._drive_confirm_frames = 0
        self._return_frames = 0
        self._reversal_frames = 0
        self._max_lift = 0.0
        self._max_forward = 0.0
        self._max_ankle_forward = 0.0
        self._max_flexion_delta = 0.0
        self._max_torso_change = 0.0
        self._max_support_shift = 0.0
        self._drive_verified = False
        self._previous_lift = 0.0
        self._previous_forward = 0.0
        self._last_reliable_time: Optional[float] = None
        self._uncertain_since: Optional[float] = None
        self._resume_stage: Optional[str] = None
        self._last_relative_knee: Optional[tuple[float, float]] = None
        self._last_relative_ankle: Optional[tuple[float, float]] = None
        self._needs_rearm_stance = False
        self._rearm_stance_frames = 0

    def set_baseline(self, hip, knee, ankle):
        self.baseline_hip = _copy_point(hip)
        self.baseline_knee = _copy_point(knee)
        self.baseline_ankle = _copy_point(ankle)
        self.baseline_angle = _angle_deg(hip, knee, ankle)
        self.leg_length = max(_distance(hip, ankle), 1e-4)
        self.smoothed_angle = self.baseline_angle
        self._last_reliable_time = None
        self._last_relative_knee = None
        self._last_relative_ankle = None
        self._needs_rearm_stance = False
        self._rearm_stance_frames = 0
        self._reset_cycle()

    def reset_for_recalibration(self):
        if (
            self.stage in self._ACTIVE_STAGES
            or self._resume_stage in self._ACTIVE_STAGES
        ) and self._drive_verified:
            self.incomplete_recoveries += 1
        self.baseline_hip = None
        self.baseline_knee = None
        self.baseline_ankle = None
        self.baseline_angle = None
        self.leg_length = 0.0
        self.smoothed_angle = None
        self._last_reliable_time = None
        self._last_relative_knee = None
        self._last_relative_ankle = None
        self._needs_rearm_stance = False
        self._rearm_stance_frames = 0
        self.stage = "UNCERTAIN"
        self._clear_cycle_fields()

    def cancel_for_pause(self):
        """Cancel pending motion so a pause cannot bridge two observations."""
        if (
            self.stage in self._ACTIVE_STAGES
            or self._resume_stage in self._ACTIVE_STAGES
        ):
            self._cancel_cycle(incomplete=True)
        self._last_reliable_time = None
        self._last_relative_knee = None
        self._last_relative_ankle = None
        self._needs_rearm_stance = False
        self._rearm_stance_frames = 0
        self.stage = "UNCERTAIN" if self.baseline_hip is None else "READY_IN_STANCE"
        self._resume_stage = None
        self._uncertain_since = None

    def _clear_cycle_fields(self):
        self._cycle_start_time = None
        self._lift_candidate_start = None
        self._lift_confirm_frames = 0
        self._drive_confirm_frames = 0
        self._return_frames = 0
        self._reversal_frames = 0
        self._max_lift = 0.0
        self._max_forward = 0.0
        self._max_ankle_forward = 0.0
        self._max_flexion_delta = 0.0
        self._max_torso_change = 0.0
        self._max_support_shift = 0.0
        self._drive_verified = False
        self._previous_lift = 0.0
        self._previous_forward = 0.0

    def _reset_cycle(self):
        self._clear_cycle_fields()
        self.stage = (
            "READY_IN_STANCE"
            if self.baseline_hip is not None
            else "UNCERTAIN"
        )

    def _cancel_cycle(self, incomplete: bool):
        if incomplete and self._drive_verified:
            self.incomplete_recoveries += 1
        self._reset_cycle()

    def _cycle_active(self) -> bool:
        return self.stage in self._ACTIVE_STAGES

    def update(
        self,
        t: float,
        hip,
        knee,
        ankle,
        ready: bool,
        allowed: bool,
        forward_sign: int,
        torso_change: float,
        support_shift: Optional[float],
    ) -> dict[str, Any]:
        result: dict[str, Any] = {
            "stage": self.stage,
            "knee_angle": None,
            "lift_ratio": None,
            "forward_ratio": None,
            "repetition_completed": False,
            "duration": None,
            "classification": None,
            "analysis": None,
            "flaws": [],
            "event_feedback": None,
            "cycle_timed_out": False,
            "tracking_issue": None,
        }

        if not allowed:
            result["stage"] = "NOT_SELECTED"
            return result

        if not ready or any(p is None for p in (hip, knee, ankle)):
            was_active = (
                self.stage in self._ACTIVE_STAGES
                or self._resume_stage in self._ACTIVE_STAGES
            )
            if self.stage != "UNCERTAIN":
                self._resume_stage = self.stage
                self._uncertain_since = t
            elif self._uncertain_since is None:
                self._uncertain_since = t
            gap = (
                t - self._last_reliable_time
                if self._last_reliable_time is not None
                else 0.0
            )
            if was_active and gap > MAX_UNCERTAIN_GAP_SECONDS:
                self._cancel_cycle(incomplete=True)
                self._resume_stage = "READY_IN_STANCE"
                self._needs_rearm_stance = True
                self._rearm_stance_frames = 0
            self.stage = "UNCERTAIN"
            result["stage"] = "UNCERTAIN"
            result["event_feedback"] = (
                "Movement unclear — repetition not counted. Make sure both legs are visible."
            )
            return result

        if not _visible((hip, knee, ankle)):
            was_active = (
                self.stage in self._ACTIVE_STAGES
                or self._resume_stage in self._ACTIVE_STAGES
            )
            if self.stage != "UNCERTAIN":
                self._resume_stage = self.stage
                self._uncertain_since = t
            elif self._uncertain_since is None:
                self._uncertain_since = t
            gap = (
                t - self._last_reliable_time
                if self._last_reliable_time is not None
                else 0.0
            )
            if was_active and gap > MAX_UNCERTAIN_GAP_SECONDS:
                self._cancel_cycle(incomplete=True)
                self._resume_stage = "READY_IN_STANCE"
                self._needs_rearm_stance = True
                self._rearm_stance_frames = 0
            self.stage = "UNCERTAIN"
            result["stage"] = self.stage
            result["event_feedback"] = (
                "Movement unclear — repetition not counted. Keep your hip, knee, and ankle visible."
            )
            return result

        if self.stage == "UNCERTAIN":
            gap = (
                t - self._last_reliable_time
                if self._last_reliable_time is not None
                else 0.0
            )
            if gap > MAX_UNCERTAIN_GAP_SECONDS:
                self._cancel_cycle(incomplete=True)
                self._needs_rearm_stance = True
                self._rearm_stance_frames = 0
            elif self._resume_stage is not None:
                self.stage = self._resume_stage
            elif self.baseline_hip is not None:
                self.stage = "READY_IN_STANCE"
            self._resume_stage = None
            self._uncertain_since = None

        raw_angle = _angle_deg(hip, knee, ankle)
        if self.smoothed_angle is None:
            self.smoothed_angle = raw_angle
        else:
            self.smoothed_angle = 0.55 * raw_angle + 0.45 * self.smoothed_angle
        result["knee_angle"] = self.smoothed_angle

        if (
            self.baseline_hip is None
            or self.baseline_knee is None
            or self.baseline_ankle is None
            or self.baseline_angle is None
            or self.leg_length <= 0
            or forward_sign == 0
        ):
            self.stage = "UNCERTAIN"
            result["stage"] = self.stage
            return result

        scale = max(self.leg_length, 1e-4)
        base_knee_rel = _relative_xy(self.baseline_knee, self.baseline_hip)
        knee_rel = _relative_xy(knee, hip)
        base_ankle_rel = _relative_xy(self.baseline_ankle, self.baseline_hip)
        ankle_rel = _relative_xy(ankle, hip)

        if (
            self._last_reliable_time is not None
            and self._last_relative_knee is not None
            and self._last_relative_ankle is not None
        ):
            dt = t - self._last_reliable_time
            jump_limit = min(
                MAX_NORMALIZED_LANDMARK_JUMP,
                0.12 + MAX_NORMALIZED_LANDMARK_SPEED * dt,
            )
            knee_jump = math.hypot(
                knee_rel[0] - self._last_relative_knee[0],
                knee_rel[1] - self._last_relative_knee[1],
            ) / scale
            ankle_jump = math.hypot(
                ankle_rel[0] - self._last_relative_ankle[0],
                ankle_rel[1] - self._last_relative_ankle[1],
            ) / scale
            if max(knee_jump, ankle_jump) > jump_limit:
                if self.stage != "UNCERTAIN":
                    self._resume_stage = self.stage
                    self._uncertain_since = t
                self.stage = "UNCERTAIN"
                result["stage"] = self.stage
                result["tracking_issue"] = (
                    "A sudden landmark jump made this observation unreliable."
                )
                result["event_feedback"] = (
                    "Tracking jumped — hold a steady stance until your leg is visible again."
                )
                return result

        self._last_relative_knee = knee_rel
        self._last_relative_ankle = ankle_rel
        self._last_reliable_time = t

        lift_ratio = (base_knee_rel[1] - knee_rel[1]) / scale
        forward_ratio = (
            (knee_rel[0] - base_knee_rel[0]) * forward_sign / scale
        )
        ankle_forward_ratio = (
            (ankle_rel[0] - base_ankle_rel[0]) * forward_sign / scale
        )
        ankle_home_ratio = math.hypot(
            ankle_rel[0] - base_ankle_rel[0],
            ankle_rel[1] - base_ankle_rel[1],
        ) / scale
        flexion_delta = self.baseline_angle - self.smoothed_angle

        result["lift_ratio"] = lift_ratio
        result["forward_ratio"] = forward_ratio

        if self._needs_rearm_stance:
            neutral_stance = (
                lift_ratio <= RECOVERY_LIFT_MAX_RATIO
                and ankle_home_ratio <= RECOVERY_HOME_TOLERANCE_RATIO
                and abs(flexion_delta) <= 35.0
            )
            self._rearm_stance_frames = (
                self._rearm_stance_frames + 1 if neutral_stance else 0
            )
            if self._rearm_stance_frames >= STABLE_STANCE_FRAMES:
                self._needs_rearm_stance = False
                self._rearm_stance_frames = 0
                self.stage = "READY_IN_STANCE"
                self._clear_cycle_fields()
            else:
                self.stage = "READY_IN_STANCE"
                result["stage"] = self.stage
                result["event_feedback"] = (
                    "Regain a stable starting stance before continuing."
                    if not neutral_stance
                    else "Hold your starting stance briefly to re-arm counting."
                )
                return result

        if self.stage in self._ACTIVE_STAGES:
            self._max_lift = max(self._max_lift, lift_ratio)
            self._max_forward = max(self._max_forward, forward_ratio)
            self._max_ankle_forward = max(
                self._max_ankle_forward, ankle_forward_ratio
            )
            self._max_flexion_delta = max(
                self._max_flexion_delta, flexion_delta
            )
            self._max_torso_change = max(
                self._max_torso_change, abs(torso_change)
            )
            if support_shift is not None:
                self._max_support_shift = max(
                    self._max_support_shift, support_shift
                )

            if (
                self._cycle_start_time is not None
                and t - self._cycle_start_time > MAX_CYCLE_DURATION
            ):
                self._cancel_cycle(incomplete=True)
                self._needs_rearm_stance = True
                self._rearm_stance_frames = 0
                result["cycle_timed_out"] = True
                result["event_feedback"] = (
                    "Return your foot to its starting stance. Incomplete recovery was not counted."
                )
                result["stage"] = self.stage
                return result

        if self.stage == "READY_IN_STANCE":
            lift_started = (
                lift_ratio >= MIN_KNEE_LIFT_RATIO
                and flexion_delta >= MIN_KNEE_FLEXION_DELTA_DEG
                and self.smoothed_angle <= MIN_BENT_KNEE_ANGLE_DEG
            )
            if lift_started:
                if self._lift_confirm_frames == 0:
                    self._lift_candidate_start = t
                self._lift_confirm_frames += 1
                if self._lift_confirm_frames >= MIN_LIFT_CONFIRM_FRAMES:
                    self.stage = "KNEE_LIFT"
                    self._cycle_start_time = self._lift_candidate_start or t
                    self._max_lift = max(0.0, lift_ratio)
                    self._max_forward = max(0.0, forward_ratio)
                    self._max_ankle_forward = max(0.0, ankle_forward_ratio)
                    self._max_flexion_delta = max(0.0, flexion_delta)
                    self._max_torso_change = abs(torso_change)
                    self._max_support_shift = support_shift or 0.0
                    self._previous_lift = lift_ratio
                    self._previous_forward = forward_ratio
            else:
                self._lift_confirm_frames = 0
                self._lift_candidate_start = None

        elif self.stage == "KNEE_LIFT":
            drive_is_clear = (
                lift_ratio >= MIN_KNEE_LIFT_RATIO
                and forward_ratio
                >= max(
                    MIN_FORWARD_DRIVE_RATIO,
                    lift_ratio * MIN_FORWARD_TO_LIFT_RATIO,
                )
                and flexion_delta >= MIN_KNEE_FLEXION_DELTA_DEG
                and self.smoothed_angle <= MIN_BENT_KNEE_ANGLE_DEG
            )
            if drive_is_clear:
                self._drive_confirm_frames += 1
            else:
                self._drive_confirm_frames = 0

            if self._drive_confirm_frames >= MIN_DRIVE_CONFIRM_FRAMES:
                self._drive_verified = True
                self.stage = "KNEE_DRIVE"
                self._previous_lift = lift_ratio
                self._previous_forward = forward_ratio
            elif lift_ratio < RECOVERY_LIFT_MAX_RATIO and ankle_home_ratio <= RECOVERY_HOME_TOLERANCE_RATIO:
                self._return_frames += 1
                if self._return_frames >= RECOVERY_STABLE_FRAMES:
                    self._cancel_cycle(incomplete=False)
                    result["event_feedback"] = (
                        "Drive your bent knee forward and upward; a vertical knee lift alone is not counted."
                    )
            else:
                self._return_frames = 0

        elif self.stage == "KNEE_DRIVE":
            reversing = (
                lift_ratio < self._max_lift - REVERSAL_DELTA_RATIO
                or forward_ratio < self._max_forward - REVERSAL_DELTA_RATIO
            )
            if reversing:
                self._reversal_frames += 1
                if self._reversal_frames >= 2:
                    self.stage = "PEAK_OR_REVERSAL"
                    self._return_frames = 0
            else:
                self._reversal_frames = 0
            self._previous_lift = lift_ratio
            self._previous_forward = forward_ratio

        elif self.stage == "PEAK_OR_REVERSAL":
            if (
                lift_ratio < self._max_lift - REVERSAL_DELTA_RATIO
                or forward_ratio < self._max_forward - REVERSAL_DELTA_RATIO
            ):
                self._return_frames += 1
                if self._return_frames >= 2:
                    self.stage = "RECOVERY"
            else:
                self._return_frames = 0

        elif self.stage == "RECOVERY":
            returned = (
                ankle_home_ratio <= RECOVERY_HOME_TOLERANCE_RATIO
                and lift_ratio <= RECOVERY_LIFT_MAX_RATIO
            )
            if returned:
                self._return_frames += 1
            else:
                self._return_frames = 0

            if self._return_frames >= RECOVERY_STABLE_FRAMES:
                duration = (
                    t - self._cycle_start_time
                    if self._cycle_start_time is not None
                    else None
                )
                if (
                    duration is not None
                    and MIN_CYCLE_DURATION <= duration <= MAX_CYCLE_DURATION
                    and self._drive_verified
                ):
                    self.count += 1
                    flaws = self._form_flaws()
                    quality = "good" if not flaws else "needs_improvement"
                    result["repetition_completed"] = True
                    result["duration"] = duration
                    result["classification"] = quality
                    result["flaws"] = flaws
                    result["analysis"] = {
                        "leg": self.label,
                        "duration": round(duration, 3),
                        "peak_knee_lift_ratio": round(self._max_lift, 3),
                        "peak_forward_drive_ratio": round(self._max_forward, 3),
                        "knee_flexion_delta_deg": round(
                            self._max_flexion_delta, 1
                        ),
                        "recovery_confirmed": True,
                        "checks": {
                            "knee_lifted": self._max_lift
                            >= MIN_KNEE_LIFT_RATIO,
                            "forward_drive": self._drive_verified,
                            "knee_bent": self._max_flexion_delta
                            >= MIN_KNEE_FLEXION_DELTA_DEG,
                            "returned_to_stance": True,
                        },
                    }
                    if flaws:
                        result["event_feedback"] = flaws[0]["message"]
                    else:
                        result["event_feedback"] = (
                            "Good knee strike and recovery. Reset in stance before the next rep."
                        )
                else:
                    result["event_feedback"] = (
                        "Movement was too quick to verify reliably; repeat it in a controlled way."
                    )
                self._reset_cycle()

        result["stage"] = self.stage
        return result

    def _form_flaws(self) -> list[dict[str, str]]:
        codes: list[str] = []
        if self._max_torso_change > MAX_TORSO_LEAN_CHANGE_DEG:
            codes.append("excessive_torso_movement")
        if (
            self._max_ankle_forward
            > self._max_forward + FOOT_LEADS_KNEE_MARGIN_RATIO
        ):
            codes.append("foot_swings_out")
        if self._max_support_shift > MAX_SUPPORT_LEG_SHIFT_RATIO:
            codes.append("support_leg_unstable")
        return [
            {
                "code": code,
                "message": FLAW_INFO[code]["message"],
                "fix": FLAW_INFO[code]["fix"],
            }
            for code in codes
        ]


class StraightKneeStrikeAnalyzer:
    """Two-leg straight knee-strike counter with stance/camera calibration."""

    def __init__(
        self,
        target_reps: Optional[int] = 10,
        selected_leg: str = "alternating",
        forward_sign: int = 0,
    ):
        self.target_reps = _validate_target_reps(target_reps)
        self.selected_leg = _validate_selected_leg(selected_leg)
        self.forward_sign_override = _validate_forward_sign(forward_sign)
        self.forward_sign = self.forward_sign_override
        self.left = _KneeTracker("left")
        self.right = _KneeTracker("right")
        self.good_reps = 0
        self.flawed_reps = 0
        self.flaw_counts: dict[str, int] = {}
        self._guide_sent = False
        self._stance_streak = 0
        self._calibration_frames: list[dict[str, Any]] = []
        self._stance_anchor: Optional[dict[str, Any]] = None
        self._baseline_torso_angle: Optional[float] = None
        self._baseline_hip_center: Optional[_Point] = None
        self._baseline_shoulder_center: Optional[_Point] = None
        self._baseline_body_scale: Optional[float] = None
        self._calibration_failure_reason: Optional[str] = None
        self.ready = False
        self.paused = False
        self.session_start_time: Optional[float] = None
        self._last_timestamp_ms: Optional[int] = None
        self._paused_since_ms: Optional[int] = None
        self._paused_total_ms = 0
        self._resume_requires_stance = False
        self._resume_stance_frames = 0

    @staticmethod
    def get_guide() -> dict[str, Any]:
        return STRAIGHT_KNEE_GUIDE

    def check_timestamp(self, timestamp_ms: Any, *, accept: bool = False) -> bool:
        """Validate order and optionally accept a timestamp; return whether it has a long gap."""
        timestamp = _validate_timestamp_ms(timestamp_ms)
        previous = self._last_timestamp_ms
        if previous is not None:
            if timestamp == previous:
                raise ValueError("Duplicate timestamp_ms; observation was not processed.")
            if timestamp < previous:
                raise ValueError("Out-of-order timestamp_ms; observation was not processed.")
            gap = timestamp - previous
        else:
            gap = 0.0
        if accept:
            self._last_timestamp_ms = timestamp
        return gap > MAX_TIMESTAMP_GAP_MS

    def _active_leg(self) -> str:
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
        return (
            self.left.count >= self.target_reps
            and self.right.count >= self.target_reps
        )

    def _extract_points(self, landmarks) -> dict[str, Any]:
        return {
            "left_shoulder": _get_point(landmarks, LEFT_SHOULDER),
            "right_shoulder": _get_point(landmarks, RIGHT_SHOULDER),
            "left_hip": _get_point(landmarks, LEFT_HIP),
            "right_hip": _get_point(landmarks, RIGHT_HIP),
            "left_knee": _get_point(landmarks, LEFT_KNEE),
            "right_knee": _get_point(landmarks, RIGHT_KNEE),
            "left_ankle": _get_point(landmarks, LEFT_ANKLE),
            "right_ankle": _get_point(landmarks, RIGHT_ANKLE),
            "left_heel": _get_point(landmarks, LEFT_HEEL_INDEX),
            "right_heel": _get_point(landmarks, RIGHT_HEEL_INDEX),
            "left_toe": _get_point(landmarks, LEFT_FOOT_INDEX),
            "right_toe": _get_point(landmarks, RIGHT_FOOT_INDEX),
        }

    def _required_points_visible(self, points: dict[str, Any]) -> bool:
        required = (
            points["left_shoulder"], points["right_shoulder"],
            points["left_hip"], points["right_hip"],
            points["left_knee"], points["right_knee"],
            points["left_ankle"], points["right_ankle"],
        )
        return _visible(required)

    def _clone_frame(self, points: dict[str, Any], torso_angle: float):
        return {
            key: _copy_point(value) if value is not None else None
            for key, value in points.items()
        } | {"torso_angle": torso_angle}

    def _stable_against_anchor(self, points: dict[str, Any]) -> bool:
        if self._stance_anchor is None:
            self._stance_anchor = self._clone_frame(points, 90.0)
            return True

        for side in ("left", "right"):
            hip = points[f"{side}_hip"]
            knee = points[f"{side}_knee"]
            ankle = points[f"{side}_ankle"]
            shoulder = points[f"{side}_shoulder"]
            anchor_hip = self._stance_anchor[f"{side}_hip"]
            anchor_knee = self._stance_anchor[f"{side}_knee"]
            anchor_ankle = self._stance_anchor[f"{side}_ankle"]
            anchor_shoulder = self._stance_anchor[f"{side}_shoulder"]
            leg_scale = max(_distance(anchor_hip, anchor_ankle), 1e-4)
            for current, anchor in (
                (hip, anchor_hip),
                (knee, anchor_knee),
                (ankle, anchor_ankle),
                (shoulder, anchor_shoulder),
            ):
                if (
                    _distance(current, anchor) / leg_scale
                    > CALIBRATION_MOVE_TOLERANCE
                ):
                    return False
            for foot_name in (f"{side}_heel", f"{side}_toe"):
                current_foot = points.get(foot_name)
                anchor_foot = self._stance_anchor.get(foot_name)
                if current_foot is None and anchor_foot is None:
                    continue
                if current_foot is None or anchor_foot is None:
                    return False
                if (
                    _distance(current_foot, anchor_foot) / leg_scale
                    > CALIBRATION_MOVE_TOLERANCE
                ):
                    return False

        current_torso = _midpoint(points["left_shoulder"], points["right_shoulder"])
        anchor_torso = _midpoint(
            self._stance_anchor["left_shoulder"],
            self._stance_anchor["right_shoulder"],
        )
        torso_scale = max(
            _distance(
                anchor_torso,
                _midpoint(
                    self._stance_anchor["left_hip"],
                    self._stance_anchor["right_hip"],
                ),
            ),
            1e-4,
        )
        return _distance(current_torso, anchor_torso) / torso_scale <= 0.10

    def _calibration_pose_error(
        self, points: dict[str, Any], torso_angle: float, landmarks
    ) -> Optional[str]:
        if not self._required_points_visible(points):
            return "Insufficient landmark visibility — show both shoulders, hips, knees, and ankles."
        if torso_angle < TORSO_INCLINE_STANDING_MIN_DEG:
            return "Unstable starting position — stand upright and hold still."

        leg_lengths = []
        knee_angles = []
        for side in ("left", "right"):
            hip = points[f"{side}_hip"]
            knee = points[f"{side}_knee"]
            ankle = points[f"{side}_ankle"]
            length = _distance(hip, ankle)
            angle = _angle_deg(hip, knee, ankle)
            knee_drop = (knee.y - hip.y) / max(length, 1e-4)
            if not MIN_CALIBRATION_LEG_LENGTH <= length <= MAX_CALIBRATION_LEG_LENGTH:
                return "Invalid landmark geometry — move into full view and adjust the camera distance."
            if not MIN_CALIBRATION_KNEE_ANGLE_DEG <= angle <= MAX_CALIBRATION_KNEE_ANGLE_DEG:
                return "Implausible neutral knee angle — begin with both knees comfortably extended."
            if knee_drop < MIN_NEUTRAL_KNEE_DROP_RATIO:
                return "Starting stance includes a raised knee — lower both feet and stand neutrally."
            leg_lengths.append(length)
            knee_angles.append(angle)

        if max(leg_lengths) / max(min(leg_lengths), 1e-4) > MAX_CALIBRATION_LEG_LENGTH_RATIO:
            return "Invalid landmark geometry — show both legs clearly from the same camera view."
        if abs(knee_angles[0] - knee_angles[1]) > MAX_CALIBRATION_KNEE_ANGLE_DIFFERENCE_DEG:
            return "Unstable starting position — place both legs in a comfortable neutral stance."

        if self.forward_sign_override == 0:
            for side, heel_idx, toe_idx in (
                ("left", LEFT_HEEL_INDEX, LEFT_FOOT_INDEX),
                ("right", RIGHT_HEEL_INDEX, RIGHT_FOOT_INDEX),
            ):
                heel = _get_point(landmarks, heel_idx)
                toe = _get_point(landmarks, toe_idx)
                if not _visible((heel, toe), threshold=0.50):
                    return "Incomplete foot visibility — keep both heels and toes inside the frame for direction calibration."
                projection = float(toe.x) - float(heel.x)
                if abs(projection) < CAMERA_DIRECTION_MIN_PROJECTION:
                    return "Camera view unsuitable — turn to a side-on or three-quarter view so forward motion projects across the image."
            observed = _forward_direction_sign(landmarks)
            if observed == 0:
                return "Inconsistent forward direction — point both feet generally toward the same practice direction."
        return None

    def _subject_position_shifted(self, points: dict[str, Any]) -> bool:
        if (
            self._baseline_hip_center is None
            or self._baseline_shoulder_center is None
            or not self._baseline_body_scale
        ):
            return False
        current_hip = _midpoint(points["left_hip"], points["right_hip"])
        current_shoulder = _midpoint(
            points["left_shoulder"], points["right_shoulder"]
        )
        hip_delta = (
            current_hip.x - self._baseline_hip_center.x,
            current_hip.y - self._baseline_hip_center.y,
        )
        shoulder_delta = (
            current_shoulder.x - self._baseline_shoulder_center.x,
            current_shoulder.y - self._baseline_shoulder_center.y,
        )
        scale = max(self._baseline_body_scale, 1e-4)
        hip_shift = math.hypot(*hip_delta) / scale
        shoulder_shift = math.hypot(*shoulder_delta) / scale
        delta_disagreement = math.hypot(
            hip_delta[0] - shoulder_delta[0],
            hip_delta[1] - shoulder_delta[1],
        ) / scale
        return (
            min(hip_shift, shoulder_shift) > MAX_SUBJECT_SHIFT_RATIO
            and delta_disagreement < 0.20
        )

    def _neutral_stance_observed(
        self, points: dict[str, Any], torso_angle: float
    ) -> bool:
        if not self.ready or torso_angle < TORSO_INCLINE_STANDING_MIN_DEG:
            return False
        for side, tracker in (("left", self.left), ("right", self.right)):
            hip = points[f"{side}_hip"]
            knee = points[f"{side}_knee"]
            ankle = points[f"{side}_ankle"]
            if tracker.baseline_hip is None or tracker.baseline_knee is None:
                return False
            scale = max(tracker.leg_length, 1e-4)
            base_knee = _relative_xy(tracker.baseline_knee, tracker.baseline_hip)
            current_knee = _relative_xy(knee, hip)
            base_ankle = _relative_xy(tracker.baseline_ankle, tracker.baseline_hip)
            current_ankle = _relative_xy(ankle, hip)
            lift = (base_knee[1] - current_knee[1]) / scale
            ankle_home = math.hypot(
                current_ankle[0] - base_ankle[0],
                current_ankle[1] - base_ankle[1],
            ) / scale
            angle = _angle_deg(hip, knee, ankle)
            if (
                lift > RECOVERY_LIFT_MAX_RATIO
                or ankle_home > RECOVERY_HOME_TOLERANCE_RATIO
                or abs(tracker.baseline_angle - angle) > 35.0
            ):
                return False
        return True

    def _try_calibrate(self, points: dict[str, Any], torso_angle: float, landmarks):
        self._calibration_failure_reason = self._calibration_pose_error(
            points, torso_angle, landmarks
        )
        if self._calibration_failure_reason:
            self._stance_streak = 0
            self._calibration_frames = []
            self._stance_anchor = None
            return

        if not self._stable_against_anchor(points):
            self._stance_anchor = self._clone_frame(points, torso_angle)
            self._calibration_frames = [self._clone_frame(points, torso_angle)]
            self._stance_streak = 1
            self._calibration_failure_reason = "Unstable starting position — hold your stance still."
            return

        self._stance_streak += 1
        self._calibration_frames.append(self._clone_frame(points, torso_angle))
        self._calibration_frames = self._calibration_frames[-30:]

        observed_sign = (
            _forward_direction_sign(landmarks)
            if self.forward_sign_override == 0
            else self.forward_sign_override
        )
        if observed_sign:
            # Store one vote alongside each calibration frame; only coherent
            # repeated observations are accepted as camera-forward direction.
            self._calibration_frames[-1]["forward_sign"] = observed_sign

        if self._stance_streak < STABLE_STANCE_FRAMES:
            self._calibration_failure_reason = "Hold your starting stance still while the camera calibrates."
            return

        if self.forward_sign_override:
            calibrated_sign = self.forward_sign_override
        else:
            votes = [
                frame.get("forward_sign", 0)
                for frame in self._calibration_frames
                if frame.get("forward_sign", 0)
            ]
            if len(votes) < CAMERA_DIRECTION_MIN_VOTES:
                self._calibration_failure_reason = (
                    "Incomplete foot visibility — keep both heels and toes visible for direction calibration."
                )
                return
            sign_total = sum(votes)
            if abs(sign_total) / len(votes) < 1.0 - MAX_CALIBRATION_DIRECTION_DISAGREEMENT:
                self._calibration_failure_reason = (
                    "Inconsistent forward direction — turn slightly side-on and point both feet in the same direction."
                )
                return
            calibrated_sign = 1 if sign_total > 0 else -1

        self.forward_sign = calibrated_sign
        for side, tracker in (("left", self.left), ("right", self.right)):
            tracker.set_baseline(
                _mean_point([f[f"{side}_hip"] for f in self._calibration_frames]),
                _mean_point([f[f"{side}_knee"] for f in self._calibration_frames]),
                _mean_point([f[f"{side}_ankle"] for f in self._calibration_frames]),
            )
        self._baseline_torso_angle = statistics.median(
            f["torso_angle"] for f in self._calibration_frames
        )
        self._baseline_hip_center = _mean_point([
            _midpoint(f["left_hip"], f["right_hip"])
            for f in self._calibration_frames
        ])
        self._baseline_shoulder_center = _mean_point([
            _midpoint(f["left_shoulder"], f["right_shoulder"])
            for f in self._calibration_frames
        ])
        self._baseline_body_scale = statistics.median([
            (
                _distance(f["left_hip"], f["left_ankle"])
                + _distance(f["right_hip"], f["right_ankle"])
            ) / 2.0
            for f in self._calibration_frames
        ])
        self._calibration_failure_reason = None
        self.ready = True

    def _mark_tracking_unavailable(self, t: float, response: dict[str, Any]):
        """Tell the active leg tracker that this frame cannot safely be used."""
        active_leg = self._active_leg()
        left_allowed = (
            self.selected_leg in ("left", "alternating")
            and active_leg == "left"
        )
        right_allowed = (
            self.selected_leg in ("right", "alternating")
            and active_leg == "right"
        )
        left_result = self.left.update(
            t, None, None, None, self.ready, left_allowed,
            self.forward_sign, 0.0, None,
        )
        right_result = self.right.update(
            t, None, None, None, self.ready, right_allowed,
            self.forward_sign, 0.0, None,
        )
        response["left_stage"] = left_result["stage"]
        response["right_stage"] = right_result["stage"]
        response["active_leg"] = active_leg
        response["current_phase"] = (
            left_result["stage"] if active_leg == "left" else right_result["stage"]
        )
        response["left_count"] = self.left.count
        response["right_count"] = self.right.count
        response["rep_count"] = self.left.count + self.right.count
        response["incomplete_recoveries"] = (
            self.left.incomplete_recoveries
            + self.right.incomplete_recoveries
        )
        return left_result, right_result

    def recalibrate(self):
        self.left.reset_for_recalibration()
        self.right.reset_for_recalibration()
        self.ready = False
        self._stance_streak = 0
        self._calibration_frames = []
        self._stance_anchor = None
        self._baseline_torso_angle = None
        self._baseline_hip_center = None
        self._baseline_shoulder_center = None
        self._baseline_body_scale = None
        self._calibration_failure_reason = None
        self.forward_sign = self.forward_sign_override
        self.paused = False
        self._resume_requires_stance = False
        self._resume_stance_frames = 0

    def _close_paused_interval(self, timestamp_ms: Optional[int]):
        if self._paused_since_ms is None:
            return
        end = timestamp_ms if timestamp_ms is not None else self._last_timestamp_ms
        if end is not None and self.session_start_time is not None:
            session_start_ms = int(self.session_start_time * 1000)
            start = max(self._paused_since_ms, session_start_ms)
            self._paused_total_ms += max(0, end - start)
        self._paused_since_ms = None

    def control(
        self, action: str, timestamp_ms: Optional[int] = None
    ) -> dict[str, Any]:
        accepted = action in ("pause", "resume", "reset", "recalibrate")
        control_time = (
            _validate_timestamp_ms(timestamp_ms)
            if timestamp_ms is not None
            else self._last_timestamp_ms
        )
        if action == "pause":
            if not self.paused:
                self._paused_since_ms = control_time
            self.left.cancel_for_pause()
            self.right.cancel_for_pause()
            self._resume_requires_stance = self.ready
            self._resume_stance_frames = 0
            self.paused = True
        elif action == "resume":
            self._close_paused_interval(control_time)
            self.paused = False
            self._resume_requires_stance = self.ready
            self._resume_stance_frames = 0
        elif action == "recalibrate":
            self._close_paused_interval(control_time)
            self.recalibrate()
        elif action == "reset":
            self.__init__(
                target_reps=self.target_reps,
                selected_leg=self.selected_leg,
                forward_sign=self.forward_sign_override,
            )
        return {
            "type": "control_ack",
            "action": action,
            "accepted": accepted,
            "paused": self.paused,
            "selected_leg": self.selected_leg,
            "message": (
                "Session reset."
                if action == "reset"
                else "Recalibration started."
                if action == "recalibrate"
                else "Session paused."
                if action == "pause"
                else "Session resumed."
                if action == "resume"
                else "Unknown control action."
            ),
        }

    def update(self, landmarks, timestamp_ms: int) -> dict[str, Any]:
        timestamp_gap = self.check_timestamp(timestamp_ms, accept=True)
        t = self._last_timestamp_ms / 1000.0
        if self.session_start_time is None:
            self.session_start_time = t
        paused_ms = self._paused_total_ms
        if self.paused and self._paused_since_ms is not None:
            paused_ms += max(
                0,
                self._last_timestamp_ms - max(
                    self._paused_since_ms,
                    int(self.session_start_time * 1000),
                ),
            )
        elapsed = max(
            0.0,
            t - self.session_start_time - paused_ms / 1000.0,
        )

        total_reps = self.left.count + self.right.count
        active_leg = self._active_leg()
        current_phase = (
            self.left.stage if active_leg == "left" else self.right.stage
        )
        response: dict[str, Any] = {
            "pose_detected": False,
            "ready": self.ready,
            "stance_ok": self.ready,
            "stance_message": None,
            "framing_ok": True,
            "framing_message": None,
            "left_knee_angle": self.left.smoothed_angle,
            "right_knee_angle": self.right.smoothed_angle,
            "left_stage": self.left.stage,
            "right_stage": self.right.stage,
            "left_count": self.left.count,
            "right_count": self.right.count,
            "rep_count": total_reps,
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
            "active_leg": active_leg,
            "current_phase": current_phase,
            "camera_quality": "unknown",
            "camera_quality_message": None,
            "camera_forward_direction": (
                "screen_right"
                if self.forward_sign > 0
                else "screen_left"
                if self.forward_sign < 0
                else None
            ),
            "incomplete_recoveries": (
                self.left.incomplete_recoveries
                + self.right.incomplete_recoveries
            ),
            "left_knee_lift_ratio": None,
            "right_knee_lift_ratio": None,
            "left_forward_drive_ratio": None,
            "right_forward_drive_ratio": None,
            "paused": self.paused,
        }

        if not self._guide_sent:
            response["exercise_guide"] = STRAIGHT_KNEE_GUIDE
            self._guide_sent = True

        if self.paused:
            response["feedback"] = "Session paused."
            response["camera_quality"] = "paused"
            response["coaching"] = {
                "phase": "paused",
                "instruction": "Session paused. Resume when you are ready.",
                "tip": "Your rep counts are held until you reset the session.",
            }
            return response

        if self._is_complete():
            response["feedback"] = "Target complete. Rest before the next set."
            response["camera_quality"] = "good"
            response["camera_quality_message"] = (
                "Target complete; no further repetitions will be counted."
            )
            response["session_complete"] = True
            response["coaching"] = {
                "phase": "complete",
                "instruction": response["feedback"],
                "tip": "Rest, then begin a new set or reset the exercise before continuing.",
            }
            return response

        if timestamp_gap:
            landmarks = None

        if landmarks is None:
            self._mark_tracking_unavailable(t, response)
            response["low_visibility"] = bool(timestamp_gap)
            response["feedback"] = (
                "A long frame-timing gap interrupted tracking — return to a stable stance before continuing."
                if timestamp_gap
                else "No person detected — step into frame."
            )
            response["camera_quality"] = (
                "poor_visibility" if timestamp_gap else "no_person"
            )
            response["camera_quality_message"] = response["feedback"]
            response["coaching"] = {
                "phase": "setup",
                "instruction": response["feedback"],
                "tip": "Use a side-on or three-quarter view and keep your head, hips, knees, ankles, and feet visible.",
            }
            return response

        points = self._extract_points(landmarks)
        core_visible = _visible(
            (
                points["left_shoulder"],
                points["right_shoulder"],
                points["left_hip"],
                points["right_hip"],
            )
        )
        if not core_visible:
            self._mark_tracking_unavailable(t, response)
            response["low_visibility"] = True
            response["feedback"] = (
                "Can't see your shoulders and hips clearly — adjust the camera and stay in frame."
            )
            response["camera_quality"] = "poor_visibility"
            response["camera_quality_message"] = response["feedback"]
            response["coaching"] = {
                "phase": "setup",
                "instruction": response["feedback"],
                "tip": "Use a steady side-on or three-quarter view with even lighting.",
            }
            return response

        response["pose_detected"] = True
        left_visible = _visible(
            (points["left_hip"], points["left_knee"], points["left_ankle"])
        )
        right_visible = _visible(
            (points["right_hip"], points["right_knee"], points["right_ankle"])
        )
        response["leg_visibility"] = {
            "left": left_visible,
            "right": right_visible,
        }
        tracking_ok = left_visible and right_visible
        if not tracking_ok:
            response["low_visibility"] = True

        visible_points = [
            _copy_point(p)
            for p in points.values()
            if _visible((p,))
        ]
        framing_message = _framing_feedback(visible_points)
        response["framing_ok"] = framing_message is None
        response["framing_message"] = framing_message
        observation_suitable = tracking_ok and framing_message is None

        mid_shoulder = _midpoint(
            points["left_shoulder"], points["right_shoulder"]
        )
        mid_hip = _midpoint(points["left_hip"], points["right_hip"])
        torso_length = max(_distance(mid_shoulder, mid_hip), 1e-4)
        torso_angle = _torso_incline_deg(mid_shoulder, mid_hip)
        if torso_angle is None:
            torso_angle = 0.0
        is_standing = torso_angle >= TORSO_INCLINE_STANDING_MIN_DEG

        if not self.ready:
            if observation_suitable and is_standing:
                self._try_calibrate(points, torso_angle, landmarks)
            else:
                self._stance_streak = 0
                self._calibration_frames = []
                self._stance_anchor = None
                if not tracking_ok:
                    self._calibration_failure_reason = (
                        "Insufficient landmark visibility — show both hips, knees, and ankles."
                    )
                elif framing_message:
                    self._calibration_failure_reason = framing_message
                elif not is_standing:
                    self._calibration_failure_reason = (
                        "Unstable starting position — stand upright and hold still."
                    )

            if self.ready:
                response["stance_message"] = None
            elif self._calibration_failure_reason:
                response["stance_message"] = self._calibration_failure_reason
            elif not is_standing:
                response["stance_message"] = (
                    "Stand upright with both feet on or near the floor to calibrate your starting stance."
                )
            elif not tracking_ok:
                response["stance_message"] = (
                    "Make sure both hips, knees, and ankles are visible before calibration."
                )
            elif self.forward_sign == 0:
                response["stance_message"] = (
                    "Hold a steady side-on or three-quarter stance with both feet visible so forward direction can be calibrated."
                )
            else:
                response["stance_message"] = (
                    "Hold your starting stance steady while the camera calibrates…"
                )

        response["ready"] = self.ready
        response["stance_ok"] = self.ready
        response["camera_forward_direction"] = (
            "screen_right"
            if self.forward_sign > 0
            else "screen_left"
            if self.forward_sign < 0
            else None
        )

        if self.ready and observation_suitable and self._subject_position_shifted(points):
            self.recalibrate()
            response["ready"] = False
            response["stance_ok"] = False
            response["left_stage"] = self.left.stage
            response["right_stage"] = self.right.stage
            response["incomplete_recoveries"] = (
                self.left.incomplete_recoveries
                + self.right.incomplete_recoveries
            )
            response["current_phase"] = "UNCERTAIN"
            response["camera_forward_direction"] = (
                "screen_right"
                if self.forward_sign > 0
                else "screen_left"
                if self.forward_sign < 0
                else None
            )
            response["feedback"] = (
                "Your position shifted substantially. Return to a stable stance and recalibrate before continuing."
            )
            response["stance_message"] = response["feedback"]
            response["camera_quality"] = "calibrating"
            response["camera_quality_message"] = response["feedback"]
            response["coaching"] = {
                "phase": "calibration",
                "instruction": response["feedback"],
                "tip": "Move back to the marked camera position and hold a neutral stance.",
            }
            return response

        if self._resume_requires_stance and not observation_suitable:
            self._resume_stance_frames = 0

        if self.ready:
            if torso_angle is not None and self._baseline_torso_angle is not None:
                torso_change = torso_angle - self._baseline_torso_angle
            else:
                torso_change = 0.0

            left_support_shift = None
            right_support_shift = None
            if tracking_ok:
                left_scale = max(self.left.leg_length, 1e-4)
                right_scale = max(self.right.leg_length, 1e-4)
                left_support_shift = _distance(
                    points["left_ankle"], self.left.baseline_ankle
                ) / left_scale
                right_support_shift = _distance(
                    points["right_ankle"], self.right.baseline_ankle
                ) / right_scale

            left_allowed = (
                self.selected_leg in ("left", "alternating")
                and active_leg == "left"
            )
            right_allowed = (
                self.selected_leg in ("right", "alternating")
                and active_leg == "right"
            )
            if self._resume_requires_stance and observation_suitable:
                if self._neutral_stance_observed(points, torso_angle):
                    self._resume_stance_frames += 1
                else:
                    self._resume_stance_frames = 0
                if self._resume_stance_frames >= STABLE_STANCE_FRAMES:
                    self._resume_requires_stance = False
                    self._resume_stance_frames = 0
                    response["feedback"] = (
                        "Stable stance confirmed. Start the next repetition when ready."
                    )
                else:
                    response["feedback"] = (
                        "Hold a stable starting stance briefly before counting resumes."
                    )
                response["current_phase"] = "READY_IN_STANCE"
                response["left_stage"] = self.left.stage
                response["right_stage"] = self.right.stage
                response["camera_quality"] = "good"
                response["camera_quality_message"] = (
                    "Both legs are visible; confirming a stable stance after resume."
                )
                response["coaching"] = {
                    "phase": "resume_stance",
                    "instruction": response["feedback"],
                    "tip": "Set both feet down and stay still for a moment.",
                }
                return response
            elif not observation_suitable:
                left_result, right_result = self._mark_tracking_unavailable(
                    t, response
                )
            else:
                left_result = self.left.update(
                    t,
                    points["left_hip"],
                    points["left_knee"],
                    points["left_ankle"],
                    self.ready,
                    left_allowed,
                    self.forward_sign,
                    torso_change,
                    right_support_shift,
                )
                right_result = self.right.update(
                    t,
                    points["right_hip"],
                    points["right_knee"],
                    points["right_ankle"],
                    self.ready,
                    right_allowed,
                    self.forward_sign,
                    torso_change,
                    left_support_shift,
                )
            response["left_stage"] = left_result["stage"]
            response["right_stage"] = right_result["stage"]
            response["left_knee_angle"] = left_result["knee_angle"]
            response["right_knee_angle"] = right_result["knee_angle"]
            response["left_knee_lift_ratio"] = left_result["lift_ratio"]
            response["right_knee_lift_ratio"] = right_result["lift_ratio"]
            response["left_forward_drive_ratio"] = left_result["forward_ratio"]
            response["right_forward_drive_ratio"] = right_result["forward_ratio"]

            event_result = (
                left_result
                if left_result["repetition_completed"]
                else right_result
                if right_result["repetition_completed"]
                else None
            )
            if event_result is not None:
                leg = "left" if event_result is left_result else "right"
                response["rep_completed"] = True
                response["strike_leg"] = leg
                response["strike_duration"] = event_result["duration"]
                response["strike_avg_speed"] = (
                    event_result["analysis"]["peak_forward_drive_ratio"]
                    / event_result["duration"]
                    if event_result["duration"]
                    else None
                )
                response["strike_classification"] = event_result["classification"]
                response["rep_form_quality"] = event_result["classification"]
                response["rep_analysis"] = event_result["analysis"]
                response["rep_flaws"] = event_result["flaws"]
                if event_result["classification"] == "good":
                    self.good_reps += 1
                else:
                    self.flawed_reps += 1
                for flaw in event_result["flaws"]:
                    code = flaw["code"]
                    self.flaw_counts[code] = self.flaw_counts.get(code, 0) + 1

            response["left_count"] = self.left.count
            response["right_count"] = self.right.count
            response["rep_count"] = self.left.count + self.right.count
            response["good_reps"] = self.good_reps
            response["flawed_reps"] = self.flawed_reps
            response["session_complete"] = self._is_complete()
            response["incomplete_recoveries"] = (
                self.left.incomplete_recoveries
                + self.right.incomplete_recoveries
            )
            response["flaw_counts"] = dict(self.flaw_counts)
            if self.flaw_counts:
                top = max(self.flaw_counts, key=self.flaw_counts.get)
                response["practice_focus"] = {
                    "code": top,
                    "count": self.flaw_counts[top],
                    "message": FLAW_INFO[top]["message"],
                    "drill": FLAW_INFO[top]["drill"],
                }

        active_leg = self._active_leg()
        active_result = (
            left_result
            if self.ready and active_leg == "left"
            else right_result
            if self.ready
            else None
        )
        response["active_leg"] = active_leg
        response["current_phase"] = (
            active_result["stage"] if active_result else "UNCERTAIN"
        )

        if not tracking_ok:
            response["camera_quality"] = "poor_visibility"
            response["camera_quality_message"] = (
                "Make sure both legs are visible; the supporting foot is needed to verify balance and recovery."
            )
            response["feedback"] = response["camera_quality_message"]
            response["coaching"] = {
                "phase": "show_legs",
                "instruction": response["feedback"],
                "tip": "Keep both hips, knees, and ankles inside the camera frame.",
            }
        elif framing_message:
            response["camera_quality"] = "adjust_framing"
            response["camera_quality_message"] = framing_message
            response["feedback"] = framing_message
            response["coaching"] = {
                "phase": "setup",
                "instruction": framing_message,
                "tip": "Step back slightly and keep your head, hips, knees, ankles, and feet visible.",
            }
        elif not self.ready:
            response["camera_quality"] = (
                "forward_direction_unclear"
                if self.forward_sign == 0
                else "calibrating"
            )
            response["camera_quality_message"] = response["stance_message"]
            response["feedback"] = response["stance_message"]
            response["coaching"] = {
                "phase": "calibration",
                "instruction": response["stance_message"],
                "tip": (
                    "Point your toes toward the target and hold still briefly."
                    if self.forward_sign == 0
                    else "Keep both feet down and stay still until calibration finishes."
                ),
            }
        elif active_result is not None and active_result.get("tracking_issue"):
            response["low_visibility"] = True
            response["camera_quality"] = "poor_visibility"
            response["camera_quality_message"] = active_result["tracking_issue"]
            response["feedback"] = active_result["event_feedback"]
            response["coaching"] = {
                "phase": "tracking_unreliable",
                "instruction": response["feedback"],
                "tip": "Hold your stance until your knee and ankle are clearly tracked again.",
            }
        elif active_result is not None:
            response["camera_quality"] = "good"
            response["camera_quality_message"] = "Both legs are visible and the camera direction is calibrated."
            if event_result is not None:
                response["feedback"] = event_result["event_feedback"]
                response["coaching"] = {
                    "phase": "review",
                    "instruction": response["feedback"],
                    "tip": (
                        FLAW_INFO[event_result["flaws"][0]["code"]]["drill"]
                        if event_result["flaws"]
                        else "Keep the knee bent through the drive and finish by returning to stance."
                    ),
                }
            elif active_result["event_feedback"]:
                response["feedback"] = active_result["event_feedback"]
                response["coaching"] = {
                    "phase": "review",
                    "instruction": response["feedback"],
                    "tip": "Reset your stance and make the next movement controlled.",
                }
            elif response["session_complete"]:
                response["feedback"] = "Target complete. Rest before the next set."
                response["coaching"] = {
                    "phase": "complete",
                    "instruction": response["feedback"],
                    "tip": "Review the rep feedback and keep both legs relaxed while you rest.",
                }
            elif active_result["stage"] == "KNEE_LIFT":
                response["feedback"] = "Drive your bent knee forward and upward."
                response["coaching"] = {
                    "phase": "knee_lift",
                    "instruction": response["feedback"],
                    "tip": "A vertical lift alone is not a completed straight knee strike.",
                }
            elif active_result["stage"] == "KNEE_DRIVE":
                response["feedback"] = "Keep the knee moving forward and upward; control your torso."
                response["coaching"] = {
                    "phase": "knee_drive",
                    "instruction": response["feedback"],
                    "tip": "Lead with the bent knee rather than swinging the foot.",
                }
            elif active_result["stage"] == "PEAK_OR_REVERSAL":
                response["feedback"] = "Retract the leg under control."
                response["coaching"] = {
                    "phase": "peak_or_reversal",
                    "instruction": response["feedback"],
                    "tip": "Recovery is part of the rep; bring the foot back toward its starting position.",
                }
            elif active_result["stage"] == "RECOVERY":
                response["feedback"] = "Return your foot to its starting stance."
                response["coaching"] = {
                    "phase": "recovery",
                    "instruction": response["feedback"],
                    "tip": "The rep completes only after the foot is back and your stance is stable.",
                }
            else:
                response["feedback"] = (
                    "Stabilize your stance before starting."
                    if not self._is_complete()
                    else "Session complete."
                )
                response["coaching"] = {
                    "phase": "ready",
                    "instruction": response["feedback"],
                    "tip": (
                        f"Prepare your {active_leg} leg; lift, drive, and recover before the next rep."
                    ),
                }

        return response


class StraightKneeStrikeSession:
    """PoseEngine wrapper with the same per-session set metadata as JabSession."""

    def __init__(
        self,
        target_reps: Optional[int] = 10,
        target_sets: int = 1,
        set_number: int = 1,
        selected_leg: str = "alternating",
        forward_sign: int = 0,
    ):
        self.target_reps = _validate_target_reps(target_reps)
        self.target_sets = _validate_integer(
            target_sets, "target_sets", 1, MAX_TARGET_SETS
        )
        self.set_number = _validate_integer(
            set_number, "set_number", 1, self.target_sets
        )
        self.selected_leg = _validate_selected_leg(selected_leg)
        self.forward_sign = _validate_forward_sign(forward_sign)
        # Validate all configuration before opening the model/resource.
        self.analyzer = StraightKneeStrikeAnalyzer(
            target_reps=self.target_reps,
            selected_leg=self.selected_leg,
            forward_sign=self.forward_sign,
        )
        self.engine = PoseEngine()
        self._closed = False
        self._last_inference_error_log = 0.0

    def detect(self, frame, timestamp_ms: int) -> dict[str, Any]:
        if self._closed:
            raise RuntimeError("StraightKneeStrikeSession is closed.")
        # Preflight before inference so malformed, duplicate, or out-of-order
        # timestamps cannot mutate PoseEngine state.
        timestamp_gap = self.analyzer.check_timestamp(timestamp_ms, accept=False)
        inference_failed = False
        if (
            timestamp_gap
            or self.analyzer.paused
            or self.analyzer._is_complete()
        ):
            landmarks = None
        else:
            inference_failed = False
            try:
                landmarks = self.engine.detect(frame, timestamp_ms)
            except Exception:
                now = time.monotonic()
                if now - self._last_inference_error_log >= 5.0:
                    logger.exception("Straight knee-strike pose inference failed.")
                    self._last_inference_error_log = now
                landmarks = None
                inference_failed = True
        result = self.analyzer.update(landmarks, timestamp_ms)
        if inference_failed:
            result["feedback"] = (
                "Pose tracking failed for this frame — hold your stance and try again."
            )
            result["camera_quality"] = "poor_visibility"
            result["camera_quality_message"] = result["feedback"]
        try:
            landmark_data = (
                PoseEngine.landmarks_to_json(landmarks) if landmarks else []
            )
        except Exception:
            landmark_data = []
        sanitized_landmarks = _sanitize_json_value(landmark_data)
        result["landmarks"] = (
            sanitized_landmarks if isinstance(sanitized_landmarks, list) else []
        )
        result["set_number"] = self.set_number
        result["target_sets"] = self.target_sets
        result["exercise_complete"] = bool(
            result["session_complete"] and self.set_number >= self.target_sets
        )
        return result

    def control(
        self, action: str, timestamp_ms: Optional[int] = None
    ) -> dict[str, Any]:
        if self._closed:
            raise RuntimeError("StraightKneeStrikeSession is closed.")
        ack = self.analyzer.control(action, timestamp_ms)
        return ack

    def close(self):
        if not self._closed:
            self._closed = True
            self.engine.close()
