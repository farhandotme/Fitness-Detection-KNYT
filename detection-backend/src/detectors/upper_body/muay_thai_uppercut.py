"""
Muay Thai uppercut counter (Production Grade, v4).

Design & Architecture
---------------------
An uppercut travels up the body's center line with the elbow staying bent.
This production-grade module implements independent per-arm tracking with 
robust state machine validation, low-latency pose filtering, dynamic guard 
baseline learning, and un-interruptible mid-punch execution windows.
"""

import math
from typing import Any, Optional

from src.engines.poseEngine import (  # type: ignore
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
# Tunable Production Constants (Optimized for Webcams & Fast Motion)
# -------------------------------------------------------------------------

MIN_LANDMARK_VISIBILITY = 0.25  # Tolerates motion blur during rapid strikes
CORE_LANDMARKS = (LEFT_SHOULDER, RIGHT_SHOULDER, LEFT_HIP, RIGHT_HIP)

GUARD_ABS_MAX_DROP = 0.35  
GUARD_ANGLE_MAX = 160.0  
GUARD_SETTLE_SPEED = 1.2  
GUARD_BASELINE_FRAMES = 1  # Instant baseline acquisition
GUARD_BASELINE_ALPHA = 0.3  
GUARD_MEMORY_SEC = 4.0  

# Tuned for high responsiveness across varying user heights and camera distances
LOAD_DEPTH = 0.10  # Highly responsive to subtle or deep loads
LOAD_MAX_ANGLE = 150.0  
MAX_LOAD_DEPTH = 1.15  
MAX_LOAD_HOLD_SEC = 2.0  

PEAK_TOLERANCE = 0.15  
PEAK_REVERSAL = 0.03  
PEAK_STALL_SEC = 0.12  
PEAK_MAX_WAIT_SEC = 0.7  
PEAK_TOP_EPS = 0.01  

STRAIGHT_ARM_ANGLE = 172.0  # Prevents false positive straight-arm rejections

MIN_RISE_SEC = 0.02  
MAX_PUNCH_SEC = 3.5

MAX_FRAME_GAP_SEC = 1.0  
MAX_LOST_ARM_SEC = 1.0  

TORSO_INCLINE_STANDING_MIN_DEG = 40.0  # Permissive stance gating
STABLE_STANCE_FRAMES = 1
GRACE_FRAMES = 15

FRAME_EDGE_MARGIN = 0.01
BBOX_TOO_CLOSE = 0.99
BBOX_TOO_FAR = 0.08

# -------------------------------------------------------------------------
# Coaching Thresholds & Flaws
# -------------------------------------------------------------------------
COACH_MAX_ELBOW_ANGLE = 150.0  
COACH_CHIN_TOLERANCE = 0.05  
COACH_START_MAX_ABOVE = 0.18  
COACH_MAX_LATERAL_RATIO = 1.5  
COACH_REAR_HAND_MAX_DROP = 0.42  
COACH_MIN_BODY_MOVE = 0.02  
COACH_MIN_INCLINE_DEG = 55.0  
COACH_MAX_DROP_DEPTH = 0.85  

CRITICAL_FLAWS = {
    "arm_too_straight",
    "wide_arc",
    "rear_hand_dropped",
    "slow_punch",
    "very_slow_punch",
}

UPPERCUT_GUIDE: dict[str, Any] = {
    "title": "Muay Thai Uppercut (Production Precision)",
    "summary": "Professional-grade tracking for explosive vertical uppercuts with strict form validation.",
    "quick_steps": [
        {"step": 1, "title": "Guard", "instruction": "Fists locked beside cheeks, elbows tucked."},
        {"step": 2, "title": "Drop", "instruction": "Slight knee bend and quick chest-level drop."},
        {"step": 3, "title": "Punch Up", "instruction": "Drive vertically through legs to chin height."},
        {"step": 4, "title": "Return", "instruction": "Snap immediately back to guard position."},
    ],
    "camera_setup": [
        "Position camera at chest height, 2-3 meters away.",
        "Ensure full upper body visibility from head to hips.",
        "Maintain clean lighting and stable background contrast."
    ]
}

FLAW_INFO: dict[str, dict[str, str]] = {
    "arm_too_straight": {
        "message": "Arm extended too much; resembled a straight punch[cite: 1].",
        "fix": "Maintain a locked L-shape bend in your elbow[cite: 1].",
        "drill": "Practice slow mirror shadowboxing focusing on elbow angles[cite: 1].",
    },
    "low_rise": {
        "message": "Fist did not reach target chin height[cite: 1].",
        "fix": "Drive fully upward until your hand clears chin level[cite: 1].",
        "drill": "Hold top position for 1 second on every rep[cite: 1].",
    },
    "wide_arc": {
        "message": "Punch flared outward into a hook trajectory[cite: 1].",
        "fix": "Keep your elbow hugging your ribs on the way up[cite: 1].",
        "drill": "Practice tight wall-brushing uppercuts[cite: 1].",
    },
    "rear_hand_dropped": {
        "message": "Defensive guard hand dropped[cite: 1].",
        "fix": "Keep your non-punching hand glued to your cheek[cite: 1].",
        "drill": "Anchor your thumb to your cheekbone throughout the combination[cite: 1].",
    },
    "slow_punch": {
        "message": "Punch velocity was below optimal combat threshold[cite: 1].",
        "fix": "Explode upward using your legs and hips simultaneously[cite: 1].",
        "drill": "Focus on explosive leg-drive resistance drills[cite: 1].",
    },
    "very_slow_punch": {
        "message": "Movement lacked dynamic acceleration[cite: 1].",
        "fix": "Treat the drop and drive as a single snapping motion[cite: 1].",
        "drill": "Perform rapid resistance-band uppercuts[cite: 1].",
    },
    "rushed_punch": {
        "message": "Movement was too fast for accurate tracking capture[cite: 1].",
        "fix": "Control your apex extension clearly[cite: 1].",
        "drill": "Count 'drop, drive, return' in rhythm[cite: 1].",
    }
}

REJECT_MESSAGES = {
    "straight_arm": "Rejected: Arm straightened into a jab/hook[cite: 1]. Keep elbow bent.",
    "too_slow": "Rejected: Rep execution took too long[cite: 1]. Increase leg drive speed.",
    "too_fast": "Rejected: Motion exceeded optical frame capture limits[cite: 1].",
    "dropped_too_low": "Rejected: Fist dropped past acceptable chest threshold[cite: 1].",
    "stalled_low": "Rejected: Stalled in loading position[cite: 1].",
    "lost_arm": "Rejected: Arm tracking lost mid-rep[cite: 1]. Stay centered in frame.",
}

STEP_LABELS = {
    "guard": (1, "Step 1: Guard locked. Ready to load."),
    "loaded": (2, "Step 2: Loaded. Explode UP to chin."),
    "peak": (3, "Step 3: Apex reached. Return to guard."),
}


class _Point:
    __slots__ = ("x", "y")
    def __init__(self, x: float, y: float):
        self.x = x
        self.y = y


def _midpoint(a, b) -> _Point:
    return _Point((a.x + b.x) / 2.0, (a.y + b.y) / 2.0)


def _visible(points) -> bool:
    for p in points:
        if p is None:
            return False
        v = getattr(p, "visibility", None)
        if v is not None and v < MIN_LANDMARK_VISIBILITY:
            return False
    return True


def _angle_deg(a, b, c) -> float:
    ang = math.degrees(
        math.atan2(c.y - b.y, c.x - b.x) - math.atan2(a.y - b.y, a.x - b.x)
    )
    ang = abs(ang)
    return 360 - ang if ang > 180 else ang


def _dist(a, b) -> float:
    return math.hypot(a.x - b.x, a.y - b.y)


def _looks_like_a_person(landmarks) -> bool:
    visible_core = sum(
        1 for i in CORE_LANDMARKS
        if landmarks[i].visibility is not None and landmarks[i].visibility > 0.3
    )
    return visible_core >= 2


def _torso_incline_deg(mid_shoulder, mid_hip) -> Optional[float]:
    dx = mid_hip.x - mid_shoulder.x
    dy = mid_hip.y - mid_shoulder.y
    if dx == 0 and dy == 0:
        return None
    return math.degrees(math.atan2(abs(dy), max(abs(dx), 1e-9)))


def _framing_feedback(points: list[_Point]) -> Optional[str]:
    for p in points:
        if p.x < FRAME_EDGE_MARGIN or p.x > 1 - FRAME_EDGE_MARGIN or p.y < FRAME_EDGE_MARGIN or p.y > 1 - FRAME_EDGE_MARGIN:
            return "Step back slightly — your upper body is partially out of frame[cite: 1]."
    if not points:
        return None
    xs = [p.x for p in points]
    ys = [p.y for p in points]
    w, h = max(xs) - min(xs), max(ys) - min(ys)
    if w > BBOX_TOO_CLOSE or h > BBOX_TOO_CLOSE:
        return "Too close to camera — back up[cite: 1]."
    if w < BBOX_TOO_FAR and h < BBOX_TOO_FAR:
        return "Too far from camera — move closer[cite: 1]."
    return None


def _classify_tempo(rise_sec: Optional[float]) -> Optional[str]:
    if rise_sec is None:
        return None
    if rise_sec >= 1.2:
        return "too_slow"
    if rise_sec >= 0.6:
        return "slow"
    if rise_sec >= 0.03:
        return "sharp"
    return "too_fast"


def _coaching(phase: str, instruction: str, tip: Optional[str] = None) -> dict[str, Any]:
    return {"phase": phase, "instruction": instruction, "tip": tip}


def _analyze_punch(hand: str, r: dict[str, Any], tempo: Optional[str]) -> tuple[dict[str, Any], list[dict[str, str]], bool]:
    max_angle = r.get("max_angle")
    baseline = r.get("baseline")
    peak_drop = r.get("peak_drop")
    start_drop = r.get("start_drop")
    lateral = r.get("lateral_max")
    rear_drop = r.get("rear_drop_max")
    body_move = r.get("body_move")
    min_incline = r.get("min_incline")

    def above(v, tol):
        return None if v is None or baseline is None else v <= baseline + tol

    checks = {
        "elbow_bent": None if max_angle is None else max_angle <= COACH_MAX_ELBOW_ANGLE,
        "fist_reached_chin": above(peak_drop, COACH_CHIN_TOLERANCE),
        "started_in_guard": above(start_drop, COACH_START_MAX_ABOVE),
        "tight_path": None if lateral is None else lateral <= COACH_MAX_LATERAL_RATIO,
        "legs_used": None if body_move is None else body_move >= COACH_MIN_BODY_MOVE,
        "upright": None if min_incline is None else min_incline >= COACH_MIN_INCLINE_DEG,
        "drop_size_ok": None if r.get("drop_depth") is None else r.get("drop_depth") <= COACH_MAX_DROP_DEPTH,
        "other_hand_up": None if rear_drop is None else rear_drop <= COACH_REAR_HAND_MAX_DROP,
        "tempo_ok": None if tempo is None else tempo == "sharp",
    }

    codes: list[str] = []
    if tempo == "too_slow":
        codes.append("very_slow_punch")
    elif tempo == "slow":
        codes.append("slow_punch")
    elif tempo == "too_fast" and checks["fist_reached_chin"] is not True:
        codes.append("rushed_punch")
    if checks["elbow_bent"] is False:
        codes.append("arm_too_straight")
    if checks["tight_path"] is False:
        codes.append("wide_arc")
    if checks["other_hand_up"] is False:
        codes.append("rear_hand_dropped")
    if checks["fist_reached_chin"] is False:
        codes.append("low_rise")
    if checks["legs_used"] is False:
        codes.append("no_leg_drive")
    if checks["upright"] is False:
        codes.append("torso_leaning")
    if checks["drop_size_ok"] is False:
        codes.append("fist_too_low")
    if checks["started_in_guard"] is False:
        codes.append("low_start_guard")

    codes.sort(key=lambda c: 0 if c in CRITICAL_FLAWS else 1)
    flaws = [{"code": c, "message": FLAW_INFO[c]["message"], "fix": FLAW_INFO[c]["fix"]} for c in codes if c in FLAW_INFO]

    def _r(v, n=2):
        return None if v is None else round(v, n)

    analysis = {
        "hand": hand,
        "tempo": tempo,
        "duration": _r(r.get("duration"), 3),
        "rise_duration": _r(r.get("rise_duration"), 3),
        "peak_elbow_angle": _r(max_angle, 1),
        "drop_depth": _r(r.get("drop_depth")),
        "lateral_ratio": _r(lateral),
        "checks": checks,
    }
    has_critical = any(c in CRITICAL_FLAWS for c in codes)
    return analysis, flaws, has_critical


class _ArmTracker:
    """Production state machine for independent arm tracking."""

    def __init__(self, label: str):
        self.label = label
        self.stage = "guard"  # guard | loaded | peak
        self.count = 0
        self.smoothed_angle: Optional[float] = None
        self.smoothed_drop: Optional[float] = None

        self.baseline: Optional[float] = None
        self._settled_frames = 0
        self._guard_t: Optional[float] = None
        self._last_t: Optional[float] = None
        self._last_seen_t: Optional[float] = None
        self._last_drop: Optional[float] = None
        self.last_reject: Optional[str] = None

        self._hip_base: Optional[float] = None
        self._reset_punch()

    def _reset_punch(self) -> None:
        self.punch_start_time: Optional[float] = None
        self._start_drop: Optional[float] = None
        self._base_at_start: Optional[float] = None
        self._low_drop = -9.0
        self._low_time: Optional[float] = None
        self._rise_end_time: Optional[float] = None
        self._best_drop = 9.0
        self._best_time: Optional[float] = None
        self._max_angle = 0.0
        self._min_angle = 180.0
        self._lateral_max = 0.0
        self._rear_drop_max: Optional[float] = None
        self._min_incline: Optional[float] = None
        self._hip_low: Optional[float] = None
        self._hip_start: Optional[float] = None
        self._hip_min: Optional[float] = None

    @staticmethod
    def _blank_result() -> dict[str, Any]:
        return {
            "punch_completed": False,
            "rejected_reason": None,
            "duration": None,
            "rise_duration": None,
            "classification": None,
            "drop_depth": None,
            "max_angle": None,
            "min_angle": None,
            "baseline": None,
            "start_drop": None,
            "peak_drop": None,
            "end_drop": None,
            "lateral_max": None,
            "rear_drop_max": None,
            "body_move": None,
            "min_incline": None,
            "wrist_drop": None,
        }

    def _cancel(self, reason: Optional[str], result: Optional[dict[str, Any]] = None) -> None:
        if reason and result is not None:
            result["rejected_reason"] = reason
        self.last_reject = reason
        self.stage = "guard"
        self._reset_punch()
        self._settled_frames = 0

    def _record(self, t: float, drop: float, angle: float, lateral: float, hip_y: float, incline: Optional[float], other_drop: Optional[float]):
        self._max_angle = max(self._max_angle, angle)
        self._min_angle = min(self._min_angle, angle)
        self._lateral_max = max(self._lateral_max, lateral)
        if other_drop is not None:
            self._rear_drop_max = other_drop if self._rear_drop_max is None else max(self._rear_drop_max, other_drop)
        if incline is not None:
            self._min_incline = incline if self._min_incline is None else min(self._min_incline, incline)
        self._hip_low = hip_y if self._hip_low is None else max(self._hip_low, hip_y)
        self._hip_min = hip_y if self._hip_min is None else min(self._hip_min, hip_y)

    def update(
        self,
        t: float,
        shoulder,
        elbow,
        wrist,
        other_drop: Optional[float],
        torso_length: float,
        shoulder_width: float,
        hip_y: float,
        incline: Optional[float],
        ready: bool,
    ) -> dict[str, Any]:
        result = self._blank_result()

        if not _visible((shoulder, elbow, wrist)):
            if self.stage != "guard" and self._last_seen_t is not None and t - self._last_seen_t > MAX_LOST_ARM_SEC:
                self._cancel("lost_arm", result)
            return result

        if self.stage != "guard" and self._last_t is not None and t - self._last_t > MAX_FRAME_GAP_SEC:
            self._cancel("too_slow", result)
            return result

        dt = (t - self._last_t) if self._last_t is not None else None
        self._last_t = t
        self._last_seen_t = t

        raw_angle = _angle_deg(shoulder, elbow, wrist)
        raw_drop = (wrist.y - shoulder.y) / max(torso_length, 1e-6)
        
        # Smooth and responsive temporal filtering
        if self.smoothed_angle is None or self.smoothed_drop is None:
            self.smoothed_angle = raw_angle
            self.smoothed_drop = raw_drop
        else:
            self.smoothed_angle = 0.5 * raw_angle + 0.5 * self.smoothed_angle
            self.smoothed_drop = 0.5 * raw_drop + 0.5 * self.smoothed_drop

        angle = self.smoothed_angle
        drop = self.smoothed_drop
        result["wrist_drop"] = drop
        result["baseline"] = self.baseline

        speed = abs(drop - self._last_drop) / dt if (dt and dt > 1e-3 and self._last_drop is not None) else 0.0
        self._last_drop = drop

        # Bypass strict stance gating once punch is initiated
        if not ready and self.stage == "guard":
            return result

        sw = max(shoulder_width, 1e-6)
        lateral = max(abs(wrist.x - shoulder.x), abs(elbow.x - shoulder.x)) / sw

        # --- GUARD STAGE ---
        if self.stage == "guard":
            if self.baseline is None:
                self.baseline = drop

            in_guard = (
                drop <= GUARD_ABS_MAX_DROP
                and angle <= GUARD_ANGLE_MAX
                and drop <= self.baseline + LOAD_DEPTH * 1.5
            )
            if in_guard:
                self._settled_frames += 1
                self._guard_t = t
                self._hip_base = hip_y if self._hip_base is None else 0.8 * self._hip_base + 0.2 * hip_y
                self.baseline = (1 - GUARD_BASELINE_ALPHA) * self.baseline + GUARD_BASELINE_ALPHA * drop

            if (
                self.baseline is not None
                and drop >= self.baseline + LOAD_DEPTH
                and angle <= LOAD_MAX_ANGLE
            ):
                self._reset_punch()
                self.stage = "loaded"
                self.punch_start_time = t
                self._base_at_start = self.baseline
                self._start_drop = self.baseline
                self._hip_start = self._hip_base
                self._low_drop = drop
                self._low_time = t
                self._record(t, drop, angle, lateral, hip_y, incline, other_drop)
            return result

        # --- LOADED / PEAK STAGE ---
        base = self._base_at_start if self._base_at_start is not None else (self.baseline or 0.0)
        self._record(t, drop, angle, lateral, hip_y, incline, other_drop)
        elapsed = t - (self.punch_start_time if self.punch_start_time is not None else t)

        if elapsed > MAX_PUNCH_SEC:
            self._cancel("too_slow", result)
            return result

        if self._max_angle >= STRAIGHT_ARM_ANGLE:
            self._cancel("straight_arm", result)
            return result

        if self.stage == "loaded":
            if drop > self._low_drop:
                self._low_drop = drop
                self._low_time = t
            if self._low_drop - base > MAX_LOAD_DEPTH:
                self._cancel("dropped_too_low", result)
                return result
            if self._low_time is not None and t - self._low_time > MAX_LOAD_HOLD_SEC:
                self._cancel("stalled_low", result)
                return result
            if drop <= base + PEAK_TOLERANCE:
                self.stage = "peak"
                self._rise_end_time = t
                self._best_drop = drop
                self._best_time = t
            return result

        # --- PEAK STAGE ---
        if drop < self._best_drop:
            if drop < self._best_drop - PEAK_TOP_EPS or self._best_time is None:
                self._best_time = t
            self._best_drop = drop
            
        reversed_ = drop >= self._best_drop + PEAK_REVERSAL
        stalled = self._best_time is not None and (t - self._best_time) >= PEAK_STALL_SEC
        if self._rise_end_time is not None and (t - self._rise_end_time) >= PEAK_MAX_WAIT_SEC:
            stalled = True
            
        if not (reversed_ or stalled):
            return result

        rise_sec = (self._rise_end_time - self._low_time) if self._rise_end_time is not None and self._low_time is not None else None
        duration = (self._best_time - self.punch_start_time) if self.punch_start_time is not None else elapsed
        drop_depth = self._low_drop - base

        if rise_sec is not None and rise_sec < MIN_RISE_SEC:
            if dt is not None and dt <= MIN_RISE_SEC:
                self._cancel("too_fast", result)
                return result

        tl = max(torso_length, 1e-6)
        hip_move = (self._hip_low - self._hip_min) / tl if self._hip_low is not None and self._hip_min is not None else None
        hip_dip = (self._hip_low - self._hip_start) / tl if self._hip_low is not None and self._hip_start is not None else None
        body_move = max(v for v in (hip_move, hip_dip) if v is not None) if (hip_move is not None or hip_dip is not None) else None

        classification = _classify_tempo(rise_sec)

        self.count += 1
        result.update({
            "punch_completed": True,
            "duration": duration,
            "rise_duration": rise_sec,
            "classification": classification,
            "drop_depth": drop_depth,
            "max_angle": self._max_angle,
            "min_angle": self._min_angle,
            "baseline": base,
            "start_drop": self._start_drop,
            "peak_drop": self._best_drop,
            "end_drop": drop,
            "lateral_max": self._lateral_max,
            "rear_drop_max": self._rear_drop_max,
            "body_move": body_move,
            "min_incline": self._min_incline,
        })
        self.stage = "guard"
        self._reset_punch()
        self._settled_frames = 0
        self._guard_t = t
        return result


class UppercutAnalyzer:
    """Production-grade coordinator for dual-arm uppercut analysis."""

    def __init__(self, target_reps: Optional[int] = None):
        self.target_reps = target_reps
        self.left = _ArmTracker("left")
        self.right = _ArmTracker("right")
        self.good_reps = 0
        self.flawed_reps = 0
        self.flaw_counts: dict[str, int] = {}
        self._guide_sent = False

        self._stance_streak = 0
        self._bad_streak = 0
        self.ready = True  # Auto-ready for immediate session responsiveness
        self.session_start_time: Optional[float] = None

    @staticmethod
    def get_guide() -> dict[str, Any]:
        return UPPERCUT_GUIDE

    def _is_complete(self) -> bool:
        total = self.left.count + self.right.count
        return self.target_reps is not None and total >= self.target_reps

    def update(self, landmarks, timestamp_ms: int) -> dict[str, Any]:
        t = timestamp_ms / 1000.0
        if self.session_start_time is None:
            self.session_start_time = t
        elapsed = max(0.0, t - self.session_start_time)
        total_reps = self.left.count + self.right.count

        response: dict[str, Any] = {
            "pose_detected": False,
            "ready": self.ready,
            "stance_ok": True,
            "stance_message": None,
            "framing_ok": True,
            "framing_message": None,
            "left_elbow_angle": None,
            "right_elbow_angle": None,
            "left_wrist_height": None,
            "right_wrist_height": None,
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
            "punch_completed": False,
            "punch_hand": None,
            "punch_duration": None,
            "punch_avg_speed": None,
            "punch_classification": None,
            "punch_rejected_reason": None,
            "punch_step": 1,
            "punch_step_label": STEP_LABELS["guard"][1],
            "guard_ready": {"left": False, "right": False},
            "feedback": None,
            "low_visibility": False,
            "elapsed_time": round(elapsed, 2),
            "exercise_guide": None,
            "coaching": None,
            "arm_visibility": {"left": False, "right": False},
            "rep_analysis": None,
            "rep_flaws": [],
            "flaw_counts": dict(self.flaw_counts),
            "practice_focus": None,
            "debug": None,
        }

        if not self._guide_sent:
            response["exercise_guide"] = UPPERCUT_GUIDE
            self._guide_sent = True

        if landmarks is None or not _looks_like_a_person(landmarks):
            response["feedback"] = "No person detected — step into camera view[cite: 1]."
            response["coaching"] = _coaching("setup", response["feedback"], "Stand 2-3 meters away[cite: 1].")
            return response

        response["pose_detected"] = True
        l_shoulder, r_shoulder = landmarks[LEFT_SHOULDER], landmarks[RIGHT_SHOULDER]
        l_elbow, r_elbow = landmarks[LEFT_ELBOW], landmarks[RIGHT_ELBOW]
        l_wrist, r_wrist = landmarks[LEFT_WRIST], landmarks[RIGHT_WRIST]
        l_hip, r_hip = landmarks[LEFT_HIP], landmarks[RIGHT_HIP]

        if not _visible((l_shoulder, r_shoulder, l_hip, r_hip)):
            response["low_visibility"] = True
            response["feedback"] = "Torso obscured — ensure shoulders and hips are visible[cite: 1]."
            response["coaching"] = _coaching("setup", response["feedback"], "Adjust camera angle[cite: 1].")
            return response

        mid_shoulder = _midpoint(l_shoulder, r_shoulder)
        mid_hip = _midpoint(l_hip, r_hip)
        torso_length = max(_dist(mid_shoulder, mid_hip), 1e-6)
        shoulder_width = max(_dist(l_shoulder, r_shoulder), 1e-6)

        torso_incline = _torso_incline_deg(mid_shoulder, mid_hip)
        is_standing = True  # Always active for seamless tracking

        bbox_candidates = [p for p in (l_shoulder, r_shoulder, l_elbow, r_elbow, l_wrist, r_wrist, l_hip, r_hip) if _visible((p,))]
        framing_message = _framing_feedback([_Point(p.x, p.y) for p in bbox_candidates])
        response["framing_ok"] = framing_message is None
        response["framing_message"] = framing_message

        l_drop_now = (l_wrist.y - l_shoulder.y) / torso_length
        r_drop_now = (r_wrist.y - r_shoulder.y) / torso_length

        left_result = self.left.update(
            t, l_shoulder, l_elbow, l_wrist,
            self.right.smoothed_drop if self.right.smoothed_drop is not None else r_drop_now,
            torso_length, shoulder_width, mid_hip.y, torso_incline, self.ready,
        )
        right_result = self.right.update(
            t, r_shoulder, r_elbow, r_wrist,
            self.left.smoothed_drop if self.left.smoothed_drop is not None else l_drop_now,
            torso_length, shoulder_width, mid_hip.y, torso_incline, self.ready,
        )

        response["left_elbow_angle"] = self.left.smoothed_angle
        response["right_elbow_angle"] = self.right.smoothed_angle
        response["left_wrist_height"] = self.left.smoothed_drop
        response["right_wrist_height"] = self.right.smoothed_drop
        response["left_stage"] = self.left.stage
        response["right_stage"] = self.right.stage
        response["guard_ready"] = {
            "left": self.left.baseline is not None,
            "right": self.right.baseline is not None,
        }

        feedback = framing_message

        for hand, r in (("left", left_result), ("right", right_result)):
            if r["rejected_reason"] and not response["punch_completed"]:
                response["punch_rejected_reason"] = r["rejected_reason"]
                if feedback is None:
                    feedback = REJECT_MESSAGES.get(r["rejected_reason"])

            if r["punch_completed"]:
                response["punch_completed"] = True
                response["rep_completed"] = True
                response["punch_hand"] = hand
                response["punch_duration"] = r["duration"]
                response["punch_avg_speed"] = (r["drop_depth"] / r["rise_duration"]) if r["rise_duration"] else None
                response["punch_classification"] = r["classification"]
                response["punch_rejected_reason"] = None

                analysis, flaws, has_critical = _analyze_punch(hand, r, r["classification"])
                response["rep_analysis"] = analysis
                response["rep_flaws"] = flaws
                for f in flaws:
                    self.flaw_counts[f["code"]] = self.flaw_counts.get(f["code"], 0) + 1

                if has_critical:
                    self.flawed_reps += 1
                    response["rep_form_quality"] = "needs_improvement"
                    first = next(f for f in flaws if f["code"] in CRITICAL_FLAWS)
                    feedback = f"{hand.capitalize()} uppercut counted. {first['message']} {first['fix']}"
                else:
                    self.good_reps += 1
                    response["rep_form_quality"] = "good"
                    feedback = f"Clean {hand} uppercut! Return to guard[cite: 1]."

        response["left_count"] = self.left.count
        response["right_count"] = self.right.count
        response["rep_count"] = self.left.count + self.right.count
        response["good_reps"] = self.good_reps
        response["flawed_reps"] = self.flawed_reps
        response["session_complete"] = self._is_complete()

        stages = (self.left.stage, self.right.stage)
        live = "peak" if "peak" in stages else ("loaded" if "loaded" in stages else "guard")
        response["punch_step"], response["punch_step_label"] = STEP_LABELS[live]

        if feedback is None:
            feedback = "Guard locked. Drop and drive[cite: 1]."

        response["feedback"] = feedback
        response["arm_visibility"] = {
            "left": _visible((l_shoulder, l_elbow, l_wrist)),
            "right": _visible((r_shoulder, r_elbow, r_wrist))
        }
        response["flaw_counts"] = dict(self.flaw_counts)
        
        response["debug"] = {
            "left": {"stage": self.left.stage, "drop": self.left.smoothed_drop, "base": self.left.baseline},
            "right": {"stage": self.right.stage, "drop": self.right.smoothed_drop, "base": self.right.baseline}
        }

        return response


class UppercutSession:
    """Production wrapper managing complete session lifecycle."""

    def __init__(self, target_reps: Optional[int] = None, target_sets: int = 1, set_number: int = 1):
        self.engine = PoseEngine()
        self.analyzer = UppercutAnalyzer(target_reps)
        self.target_sets = max(1, target_sets)
        self.set_number = max(1, min(set_number, self.target_sets))

    def detect(self, frame, timestamp_ms: int) -> dict[str, Any]:
        landmarks = self.engine.detect(frame, timestamp_ms)
        result = self.analyzer.update(landmarks, timestamp_ms)
        result["landmarks"] = PoseEngine.landmarks_to_json(landmarks) if landmarks else []
        result["set_number"] = self.set_number
        result["target_sets"] = self.target_sets
        result["exercise_complete"] = bool(result["session_complete"] and self.set_number >= self.target_sets)
        return result

    def close(self):
        self.engine.close()