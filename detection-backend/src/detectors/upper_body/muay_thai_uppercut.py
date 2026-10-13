"""
Muay Thai uppercut counter (advanced rules, v2).

Design
------
An uppercut is the opposite of a jab geometrically. A jab travels *away*
from the body; an uppercut travels *up* the body's centre line with the
elbow staying bent (about 90 degrees): the fist drops a little to load,
the legs and hips drive, the fist rises to chin height, and then returns to
guard.

What changed in v2 (accuracy)
-----------------------------
    * PERSONAL GUARD HEIGHT. Instead of fixed "hand must be N below the
      shoulder" numbers, each arm learns where *your* guard is (a slow
      average of the wrist height while the hand rests beside your cheek).
      Every threshold is measured from that baseline, so it works for any
      body size, camera height, or stance angle.
    * LOW-FPS TOLERANT. A webcam over a websocket often delivers only
      8-15 frames per second. The state machine decides on position and
      direction, not on exact frame counts, completes a rep when the hand
      reverses or stalls at the top, and measures tempo only on the rise.
    * NOISE TOLERANT. Wrist height is lightly smoothed, brief tracking
      dropouts mid-punch are tolerated (long ones cancel the punch), and
      big time gaps reset an in-progress punch rather than faking a rep.
    * FEWER FALSE FLAGS. Unreliable 2D checks (shoulder rotation) were
      removed; leg drive only triggers when the body is completely stiff.
    * PLAIN LANGUAGE. Guide, live prompts and tips are short and say what
      to do, with a 3-step on-screen sequence: 1 guard, 2 drop, 3 punch up.
    * DEBUG PAYLOAD. Each frame includes `debug` with the numbers the
      counter is using, so a wrong count can be diagnosed and tuned.

Counting (per arm, independent, lead or rear):

          guard -> loaded -> peak -> counted -> guard

      guard : fist rests beside the cheek; baseline height is learned here.
      loaded: fist dropped clearly below the baseline (elbow still bent).
      peak  : fist came back up to chin/guard height (or higher).
      counted: the fist reversed or paused at the top = the rise finished.

    A punch is NOT counted when the elbow opens nearly straight (that is a
    jab/push), when the fist drops all the way to the hip, when the whole
    thing is too slow, or when the hand did not start from guard.

Counting only runs behind a `ready` flag (stable standing stance), exactly
like the jab analyzer.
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
# Tunable constants
# -------------------------------------------------------------------------

MIN_LANDMARK_VISIBILITY = 0.4
CORE_LANDMARKS = (LEFT_SHOULDER, RIGHT_SHOULDER, LEFT_HIP, RIGHT_HIP)

# "Wrist drop" = (wrist.y - shoulder.y) / torso_length. Image y grows
# downward, so a NEGATIVE drop means the wrist is ABOVE the shoulder line.
# All punch thresholds below are measured RELATIVE to the arm's own guard
# baseline (learned while the hand rests beside the cheek).

GUARD_ABS_MAX_DROP = 0.30  # a resting hand lower than this isn't "in guard"
GUARD_ANGLE_MAX = 150.0  # elbow still bent while resting in guard
GUARD_SETTLE_SPEED = 0.6  # torso-lengths/sec: slower than this = resting
GUARD_BASELINE_FRAMES = 4  # settled guard frames needed before counting
GUARD_BASELINE_ALPHA = 0.2  # how fast the baseline follows slow drifts
GUARD_MEMORY_SEC = 2.0  # the hand must have been in guard this recently

LOAD_DEPTH = 0.22  # fist must drop this far (torso lengths) below guard
LOAD_MAX_ANGLE = 140.0  # elbow stays bent while loading
MAX_LOAD_DEPTH = 0.95  # lower than this = hand dropped to the hip, not a load
MAX_LOAD_HOLD_SEC = 1.5  # staying low this long without rising = cancelled

PEAK_TOLERANCE = 0.10  # fist back within this of guard height = "at chin"
PEAK_REVERSAL = 0.05  # hand drops this far from its top = rise finished
PEAK_STALL_SEC = 0.20  # hand paused this long at the top = rise finished
PEAK_MAX_WAIT_SEC = 0.5  # never wait longer than this at the top
PEAK_TOP_EPS = 0.02  # the top only moves if the fist rises this much higher

# An uppercut keeps the elbow bent. Past this the arm is straightening
# (jab / push) and the rep is rejected rather than counted.
STRAIGHT_ARM_ANGLE = 158.0

# Whole-punch window (load start -> rise finished).
MIN_RISE_SEC = 0.04  # faster than one frame gap is just noise
MAX_PUNCH_SEC = 2.5

# Tracking robustness.
MAX_FRAME_GAP_SEC = 0.6  # a gap bigger than this cancels an active punch
MAX_LOST_ARM_SEC = 0.6  # arm not visible this long mid-punch = cancelled

# Standing-stance detection (same gating logic as the jab analyzer).
TORSO_INCLINE_STANDING_MIN_DEG = 55.0
STABLE_STANCE_FRAMES = 5
GRACE_FRAMES = 8

FRAME_EDGE_MARGIN = 0.03
BBOX_TOO_CLOSE = 0.97
BBOX_TOO_FAR = 0.12

# -------------------------------------------------------------------------
# Coaching thresholds. Tips for these never change the count. Only the
# CRITICAL_FLAWS below also change the good / needs_improvement label.
# -------------------------------------------------------------------------
COACH_MAX_ELBOW_ANGLE = 140.0  # most-open elbow allowed for a clean uppercut
COACH_CHIN_TOLERANCE = 0.03  # fist finishes this close to (or above) guard height
COACH_START_MAX_ABOVE = 0.12  # fist should start within this of guard height
COACH_MAX_LATERAL_RATIO = 1.3  # sideways travel / shoulder width (hook warning)
COACH_REAR_HAND_MAX_DROP = 0.35  # other hand must stay above this height
COACH_MIN_BODY_MOVE = 0.03  # hips move at least this much (torso lengths)
COACH_MIN_INCLINE_DEG = 70.0  # torso should stay near upright
COACH_MAX_DROP_DEPTH = 0.75  # dropping the fist further than this is wasteful

CRITICAL_FLAWS = {
    "arm_too_straight",
    "wide_arc",
    "rear_hand_dropped",
    "slow_punch",
    "very_slow_punch",
}

# -------------------------------------------------------------------------
# Guide shown to the user (plain language on purpose).
# -------------------------------------------------------------------------
UPPERCUT_GUIDE: dict[str, Any] = {
    "title": "Muay Thai Uppercut (punch upward)",
    "summary": (
        "The uppercut is a punch that goes UP, not forward. You drop your fist "
        "a little, push up with your legs, and bring the fist up to your chin "
        "height, like hitting the underside of someone's chin. Then you bring "
        "it back beside your cheek. This camera drill checks your movement. "
        "It does not measure punch power."
    ),
    "quick_steps": [
        {"step": 1, "title": "Guard", "instruction": "Fists beside your cheeks. Elbows close to your ribs."},
        {"step": 2, "title": "Drop", "instruction": "Bend your knees a little. Drop ONE fist down to chest height. Keep the elbow bent like the letter L."},
        {"step": 3, "title": "Punch up", "instruction": "Push up with your legs. Bring the fist straight up to your chin. Keep it close to your body."},
        {"step": 4, "title": "Back", "instruction": "Bring the fist back beside your cheek. Then do the next one."},
    ],
    "camera_setup": [
        "Put the camera at chest height, 2-3 steps (about 2-3 m) away.",
        "Face the camera, or turn a little (not more than a quarter turn). The punch goes up and down, so the camera sees it best from the front.",
        "Your head, both shoulders, both elbows, both wrists and both hips must be on screen. Leave a little space around you.",
        "Use good light and a plain wall behind you. Wear clothes that fit, not very loose sleeves.",
        "Stand still for about 1 second at the start. The counter learns where your guard is during that time.",
    ],
    "how_to": [
        {"step": 1, "title": "Stance", "instruction": "Feet a little wider than your shoulders. Knees soft. Stand tall, do not lean back or forward."},
        {"step": 2, "title": "Guard", "instruction": "Make fists and hold them beside your cheeks. Hold this for one second so the counter can learn your guard height."},
        {"step": 3, "title": "Drop", "instruction": "Bend your knees a little. Drop the punching fist down to about chest height. Keep the elbow bent and close to your side. Keep the other fist at your cheek."},
        {"step": 4, "title": "Punch up", "instruction": "Straighten your legs and turn your hip. Let the fist travel straight UP in front of your body until it is at chin height. The elbow stays bent. Do not push the fist forward and do not swing it out wide."},
        {"step": 5, "title": "Back to guard", "instruction": "Bring the fist back beside your cheek straight away. Stay tall. Reset, then repeat."},
    ],
    "how_counting_works": [
        "One uppercut is counted when your fist goes down, then comes back up to chin height, and the rise stops or turns back.",
        "Left and right hands are counted separately. Throw as many with each hand as you like.",
        "The fist must start in guard. If your hands are low, the counter waits until you bring them up.",
        "The fist must drop about a quarter of your body length (roughly from your chin to your chest) and then come back up.",
        "If the elbow opens almost straight, it was a straight punch, so it is not counted.",
        "Tempo is measured on the way UP: about 0.1-0.5 seconds is sharp. Slower means 'needs improvement'.",
        "A rep is 'good' when the tempo is sharp, the elbow stays bent, the punch path is tight, and your other hand stays up. The other tips (legs, posture, fist height) are advice and do not change the count.",
    ],
    "if_it_does_not_count": [
        "Hold both fists beside your cheeks for one second first. The counter needs this to start.",
        "Make the drop bigger: bring the fist down to your chest, not just a little.",
        "Bring the fist all the way back up to chin height.",
        "Do not push the fist forward. It must go UP.",
        "Check that your wrist, elbow and shoulder are visible on screen. Move back one step if needed.",
        "Make sure you are standing in the middle of the picture with good light.",
    ],
    "common_mistakes": [
        "Using only the arm. The legs and hips should do the work.",
        "Pushing the fist forward like a jab, or swinging the elbow wide like a hook.",
        "Dropping the fist all the way to your hip. A small drop is enough.",
        "Letting your other hand drop away from your cheek.",
        "Leaning back or bending forward.",
        "Leaving the fist up. Bring it back to guard after every punch.",
    ],
    "practice_tips": [
        "Start slow: 5-10 uppercuts per hand. Say it in your head: 'drop, up, back'.",
        "Practise in front of a mirror and watch that your elbow stays bent and close to your body.",
        "Breathe out as you punch up. Keep your shoulder relaxed.",
        "Do 3 sets of 10-20 per hand with rest between sets. Work on one tip at a time. Stop if anything hurts.",
    ],
}

FLAW_INFO: dict[str, dict[str, str]] = {
    "arm_too_straight": {
        "message": "Your arm straightened. It looked like a straight punch.",
        "fix": "Keep your elbow bent like the letter L. Send the fist UP, not forward.",
        "drill": "10 slow uppercuts in a mirror. Keep the elbow bent the whole time.",
    },
    "low_rise": {
        "message": "Your fist did not come all the way up to chin height.",
        "fix": "Finish with the fist at chin height. Push up through your legs.",
        "drill": "10 slow uppercuts. Stop at the top for one second and check the fist is at your chin.",
    },
    "wide_arc": {
        "message": "Your punch swung out to the side.",
        "fix": "Keep your elbow close to your ribs. Bring the fist straight up the middle of your body.",
        "drill": "10 uppercuts with your elbow brushing your ribs on the way up.",
    },
    "no_leg_drive": {
        "message": "Your legs did not help the punch.",
        "fix": "Bend your knees a little when you drop the fist. Then push up through your legs as the fist comes up.",
        "drill": "10 slow reps: bend, push up with your legs, and only then let the fist rise.",
    },
    "torso_leaning": {
        "message": "You leaned your body during the punch.",
        "fix": "Stay tall. Let your legs and hips make the movement, not your upper body.",
        "drill": "10 uppercuts next to a mirror. Keep your head above your hips.",
    },
    "rear_hand_dropped": {
        "message": "Your other hand dropped.",
        "fix": "Keep the other fist beside your cheek the whole time. It protects your chin.",
        "drill": "10 slow uppercuts. Check in a mirror that the other fist stays at your cheek.",
    },
    "hand_not_returned": {
        "message": "Your fist did not come back to guard height.",
        "fix": "After the punch, bring the fist back beside your cheek.",
        "drill": "10 uppercuts per hand. Touch your cheek with the fist after each one.",
    },
    "low_start_guard": {
        "message": "Your fist started too low.",
        "fix": "Start every punch with the fist beside your cheek, then drop it a little.",
        "drill": "In a mirror, put your fist at your cheek before each of 10 uppercuts.",
    },
    "slow_punch": {
        "message": "Your uppercut was a bit slow.",
        "fix": "Push up in one quick movement with your legs. Do not lift the arm slowly.",
        "drill": "10 uppercuts at a comfortable speed. One smooth 'drop and drive'. Rest and repeat.",
    },
    "very_slow_punch": {
        "message": "Your uppercut was very slow. It looked like lifting the arm.",
        "fix": "Use one smooth movement from your legs. Do not raise the arm slowly.",
        "drill": "5 uppercuts at half speed, then 5 a little faster with the same path.",
    },
    "fist_too_low": {
        "message": "You dropped your fist too far down.",
        "fix": "Drop it only to chest height. A small drop is enough and keeps the punch quick.",
        "drill": "10 uppercuts. Drop the fist only to chest height, then punch up.",
    },
    "rushed_punch": {
        "message": "Your uppercut was very fast. The fist may not have reached chin height.",
        "fix": "Slow down a little so the fist clearly reaches your chin before it comes back.",
        "drill": "10 medium-speed uppercuts. Count 'drop, up, back'.",
    },
}

REJECT_MESSAGES = {
    "straight_arm": "That was a straight punch. Keep your elbow bent and send the fist UP.",
    "too_slow": "Too slow to count. Push up quickly with your legs.",
    "too_fast": "Too fast for the camera to read. Slow down a little.",
    "dropped_too_low": "Your fist dropped too low. Drop it only to chest height.",
    "stalled_low": "Your fist stayed low. Bring it back up to your chin.",
    "lost_arm": "I lost sight of your arm. Keep it on screen.",
}

STEP_LABELS = {
    "guard": (1, "Step 1: Guard. Fists beside your cheeks."),
    "loaded": (2, "Step 2: Now punch UP to your chin."),
    "peak": (3, "Step 3: Bring the fist back to your cheek."),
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
    """Angle at vertex `b`, between rays b->a and b->c, in degrees."""
    ang = math.degrees(
        math.atan2(c.y - b.y, c.x - b.x) - math.atan2(a.y - b.y, a.x - b.x)
    )
    ang = abs(ang)
    if ang > 180:
        ang = 360 - ang
    return ang


def _dist(a, b) -> float:
    return math.hypot(a.x - b.x, a.y - b.y)


def _looks_like_a_person(landmarks) -> bool:
    visible_core = sum(
        1
        for i in CORE_LANDMARKS
        if landmarks[i].visibility is not None and landmarks[i].visibility > 0.6
    )
    return visible_core >= 3


def _torso_incline_deg(mid_shoulder, mid_hip) -> Optional[float]:
    dx = mid_hip.x - mid_shoulder.x
    dy = mid_hip.y - mid_shoulder.y
    if dx == 0 and dy == 0:
        return None
    return math.degrees(math.atan2(abs(dy), max(abs(dx), 1e-9)))


def _framing_feedback(points: list[_Point]) -> Optional[str]:
    for p in points:
        if (
            p.x < FRAME_EDGE_MARGIN
            or p.x > 1 - FRAME_EDGE_MARGIN
            or p.y < FRAME_EDGE_MARGIN
            or p.y > 1 - FRAME_EDGE_MARGIN
        ):
            return "You're partly out of frame — step back so your upper body is fully visible."

    if len(points) < 4:
        return None

    xs = [p.x for p in points]
    ys = [p.y for p in points]
    width = max(xs) - min(xs)
    height = max(ys) - min(ys)

    if width > BBOX_TOO_CLOSE or height > BBOX_TOO_CLOSE:
        return "You're too close to the camera — back up a step."
    if width < BBOX_TOO_FAR and height < BBOX_TOO_FAR:
        return "You're too far from the camera — move closer for accurate tracking."

    return None


def _classify_tempo(rise_sec: Optional[float]) -> Optional[str]:
    """Tempo of the rise (lowest point -> fist at chin height)."""
    if rise_sec is None:
        return None
    if rise_sec >= 0.9:
        return "too_slow"
    if rise_sec >= 0.5:
        return "slow"
    if rise_sec >= 0.08:
        return "sharp"
    return "too_fast"


def _hand_drop(wrist, shoulder, torso_length: float) -> Optional[float]:
    """How far the wrist is below the shoulder line, as a fraction of torso length."""
    if not _visible((wrist, shoulder)):
        return None
    return (wrist.y - shoulder.y) / max(torso_length, 1e-6)


def _coaching(phase: str, instruction: str, tip: Optional[str] = None) -> dict[str, Any]:
    return {"phase": phase, "instruction": instruction, "tip": tip}


def _analyze_punch(
    hand: str, r: dict[str, Any], tempo: Optional[str]
) -> tuple[dict[str, Any], list[dict[str, str]], bool]:
    """Per-punch breakdown.

    Returns (analysis, flaws, has_critical_flaw). Never changes counting.
    Flaws are ordered with critical ones first so the first tip shown to the
    user is always the most important one.
    """
    max_angle = r.get("max_angle")
    baseline = r.get("baseline")
    peak_drop = r.get("peak_drop")
    start_drop = r.get("start_drop")
    end_drop = r.get("end_drop")
    lateral = r.get("lateral_max")
    rear_drop = r.get("rear_drop_max")
    body_move = r.get("body_move")
    min_incline = r.get("min_incline")

    def above(v, tol):  # v is at or above (baseline + tol)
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

    codes.sort(key=lambda c: 0 if c in CRITICAL_FLAWS else 1)  # stable sort

    flaws = [
        {"code": c, "message": FLAW_INFO[c]["message"], "fix": FLAW_INFO[c]["fix"]}
        for c in codes
    ]

    def _r(v, n=2):
        return None if v is None else round(v, n)

    analysis = {
        "hand": hand,
        "tempo": tempo,
        "duration": _r(r.get("duration"), 3),
        "rise_duration": _r(r.get("rise_duration"), 3),
        "peak_elbow_angle": _r(max_angle, 1),
        "min_elbow_angle": _r(r.get("min_angle"), 1),
        "drop_depth": _r(r.get("drop_depth")),
        "lateral_ratio": _r(lateral),
        "body_move": _r(body_move, 3),
        "checks": checks,
    }
    has_critical = any(c in CRITICAL_FLAWS for c in codes)
    return analysis, flaws, has_critical


class _ArmTracker:
    """Independent guard -> loaded -> peak -> counted state machine for one arm."""

    def __init__(self, label: str):
        self.label = label  # "left" or "right"
        self.stage = "guard"  # guard | loaded | peak
        self.count = 0
        self.smoothed_angle: Optional[float] = None
        self.smoothed_drop: Optional[float] = None

        self.baseline: Optional[float] = None  # learned guard height (drop units)
        self._settled_frames = 0
        self._guard_t: Optional[float] = None  # last time the hand rested in guard
        self._last_t: Optional[float] = None
        self._last_seen_t: Optional[float] = None
        self._last_drop: Optional[float] = None
        self.last_reject: Optional[str] = None

        self.last_punch_duration: Optional[float] = None
        self.last_punch_speed: Optional[float] = None
        self.last_punch_classification: Optional[str] = None

        self._hip_base: Optional[float] = None
        self._reset_punch()

    # -- per-punch bookkeeping ------------------------------------------
    def _reset_punch(self) -> None:
        self.punch_start_time: Optional[float] = None
        self._start_drop: Optional[float] = None
        self._base_at_start: Optional[float] = None
        self._low_drop = -9.0
        self._low_time: Optional[float] = None
        self._rise_end_time: Optional[float] = None
        self._best_drop = 9.0  # highest the fist got (smallest drop)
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

    def _record(
        self,
        t: float,
        drop: float,
        angle: float,
        lateral: float,
        hip_y: float,
        incline: Optional[float],
        other_drop: Optional[float],
    ) -> None:
        self._max_angle = max(self._max_angle, angle)
        self._min_angle = min(self._min_angle, angle)
        self._lateral_max = max(self._lateral_max, lateral)
        if other_drop is not None:
            self._rear_drop_max = (
                other_drop
                if self._rear_drop_max is None
                else max(self._rear_drop_max, other_drop)
            )
        if incline is not None:
            self._min_incline = (
                incline if self._min_incline is None else min(self._min_incline, incline)
            )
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

        # --- arm not visible: tolerate short dropouts, cancel long ones ---
        if not _visible((shoulder, elbow, wrist)):
            if (
                self.stage != "guard"
                and self._last_seen_t is not None
                and t - self._last_seen_t > MAX_LOST_ARM_SEC
            ):
                self._cancel("lost_arm", result)
            return result

        # --- big time gap (stalled stream): don't fake a rep across it ---
        if self.stage != "guard" and self._last_t is not None and t - self._last_t > MAX_FRAME_GAP_SEC:
            self._cancel("too_slow", result)

        dt = (t - self._last_t) if self._last_t is not None else None
        self._last_t = t
        self._last_seen_t = t

        raw_angle = _angle_deg(shoulder, elbow, wrist)
        raw_drop = (wrist.y - shoulder.y) / max(torso_length, 1e-6)
        if self.smoothed_angle is None or self.smoothed_drop is None:
            self.smoothed_angle = raw_angle
            self.smoothed_drop = raw_drop
        else:
            self.smoothed_angle = 0.6 * raw_angle + 0.4 * self.smoothed_angle
            self.smoothed_drop = 0.65 * raw_drop + 0.35 * self.smoothed_drop

        angle = self.smoothed_angle
        drop = self.smoothed_drop
        result["wrist_drop"] = drop
        result["baseline"] = self.baseline

        speed = (
            abs(drop - self._last_drop) / dt if (dt and dt > 1e-3 and self._last_drop is not None) else 0.0
        )
        self._last_drop = drop

        if not ready:
            # Stance isn't confirmed — cancel any punch in progress, but keep
            # smoothing so there's no jump when counting resumes.
            if self.stage != "guard":
                self._cancel(None)
            return result

        sw = max(shoulder_width, 1e-6)
        lateral = max(abs(wrist.x - shoulder.x), abs(elbow.x - shoulder.x)) / sw

        # ------------------------------ guard ------------------------------
        if self.stage == "guard":
            in_guard = (
                drop <= GUARD_ABS_MAX_DROP
                and angle <= GUARD_ANGLE_MAX
                and (self.baseline is None or drop <= self.baseline + LOAD_DEPTH * 0.8)
            )
            if in_guard and speed <= GUARD_SETTLE_SPEED:
                self._settled_frames += 1
                self._guard_t = t
                self._hip_base = (
                    hip_y if self._hip_base is None else 0.85 * self._hip_base + 0.15 * hip_y
                )
                if self._settled_frames >= GUARD_BASELINE_FRAMES:
                    if self.baseline is None:
                        self.baseline = drop
                    else:
                        self.baseline = (
                            (1 - GUARD_BASELINE_ALPHA) * self.baseline
                            + GUARD_BASELINE_ALPHA * drop
                        )
                return result

            if (
                self.baseline is not None
                and drop >= self.baseline + LOAD_DEPTH
                and angle <= LOAD_MAX_ANGLE
                and self._guard_t is not None
                and (t - self._guard_t) <= GUARD_MEMORY_SEC
            ):
                self._reset_punch()
                self.stage = "loaded"
                self.punch_start_time = t
                self._base_at_start = self.baseline
                # How high the fist was held right before it dropped.
                self._start_drop = self.baseline
                self._hip_start = self._hip_base
                self._low_drop = drop
                self._low_time = t
                self._record(t, drop, angle, lateral, hip_y, incline, other_drop)
            elif drop > GUARD_ABS_MAX_DROP:
                self._settled_frames = 0
            return result

        # ---------------------- loaded or peak (in a punch) ----------------------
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
            # fist is back at (or above) chin / guard height -> the rise is done
            if drop <= base + PEAK_TOLERANCE:
                self.stage = "peak"
                self._rise_end_time = t
                self._best_drop = drop
                self._best_time = t
            return result

        # stage == "peak": the fist is at chin height. The rep counts when the
        # fist reverses or pauses (the rise has finished).
        if drop < self._best_drop:
            # Only a real improvement restarts the "paused at the top" timer,
            # so tiny tracking noise at the top can't keep a rep open forever.
            if drop < self._best_drop - PEAK_TOP_EPS or self._best_time is None:
                self._best_time = t
            self._best_drop = drop
        reversed_ = drop >= self._best_drop + PEAK_REVERSAL
        stalled = self._best_time is not None and (t - self._best_time) >= PEAK_STALL_SEC
        if self._rise_end_time is not None and (t - self._rise_end_time) >= PEAK_MAX_WAIT_SEC:
            stalled = True
        if not (reversed_ or stalled):
            return result

        rise_sec = (
            (self._rise_end_time - self._low_time)
            if self._rise_end_time is not None and self._low_time is not None
            else None
        )
        duration = (self._best_time - self.punch_start_time) if self.punch_start_time is not None else elapsed
        drop_depth = self._low_drop - base

        if rise_sec is not None and rise_sec < MIN_RISE_SEC:
            # Fist went from low to high inside one frame gap: if the frame
            # gap itself is tiny that's tracking noise, otherwise the stream
            # was just slow and we can't judge tempo - count it as too_fast.
            if dt is not None and dt <= MIN_RISE_SEC:
                self._cancel("too_fast", result)
                return result

        tl = max(torso_length, 1e-6)
        hip_move = (
            (self._hip_low - self._hip_min) / tl
            if self._hip_low is not None and self._hip_min is not None
            else None
        )
        hip_dip = (
            (self._hip_low - self._hip_start) / tl
            if self._hip_low is not None and self._hip_start is not None
            else None
        )
        body_move = max(v for v in (hip_move, hip_dip) if v is not None) if (hip_move is not None or hip_dip is not None) else None

        classification = _classify_tempo(rise_sec)

        self.count += 1
        self.last_punch_duration = duration
        self.last_punch_speed = (drop_depth / rise_sec) if rise_sec else None
        self.last_punch_classification = classification
        self.last_reject = None

        result.update(
            {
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
            }
        )
        self.stage = "guard"
        self._reset_punch()
        self._settled_frames = 0
        self._guard_t = t  # the fist is at guard height again
        return result


class UppercutAnalyzer:
    """Stateful Muay Thai uppercut counter — tracks both arms independently."""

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
        self.ready = False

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
            "stance_ok": False,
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
            "good_reps": self.good_reps,  # universal key
            "flawed_reps": self.flawed_reps,  # universal key
            "rep_completed": False,  # universal key
            "rep_form_quality": None,  # universal key
            "session_complete": self._is_complete(),
            "punch_completed": False,
            "punch_hand": None,
            "punch_duration": None,
            "punch_avg_speed": None,
            "punch_classification": None,
            "punch_rejected_reason": None,
            "punch_step": 1,  # 1 guard, 2 drop done -> punch up, 3 at chin -> return
            "punch_step_label": STEP_LABELS["guard"][1],
            "guard_ready": {"left": False, "right": False},
            "feedback": None,
            "low_visibility": False,
            "elapsed_time": round(elapsed, 2),
            # ---- coaching data (same keys as the jab analyzer) ----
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
            response["feedback"] = "No person detected — step into frame."
            response["coaching"] = _coaching(
                "setup",
                response["feedback"],
                "Stand 2-3 m from the camera so your head, shoulders and hips are visible.",
            )
            return response

        response["pose_detected"] = True

        l_shoulder, r_shoulder = landmarks[LEFT_SHOULDER], landmarks[RIGHT_SHOULDER]
        l_elbow, r_elbow = landmarks[LEFT_ELBOW], landmarks[RIGHT_ELBOW]
        l_wrist, r_wrist = landmarks[LEFT_WRIST], landmarks[RIGHT_WRIST]
        l_hip, r_hip = landmarks[LEFT_HIP], landmarks[RIGHT_HIP]

        torso_visible = _visible((l_shoulder, r_shoulder, l_hip, r_hip))
        if not torso_visible:
            response["low_visibility"] = True
            response["feedback"] = (
                "Can't see your torso clearly — make sure your shoulders "
                "and hips are both in frame."
            )
            response["coaching"] = _coaching(
                "setup",
                response["feedback"],
                "Step back a little and make sure the camera sees you from head to hips.",
            )
            return response

        mid_shoulder = _midpoint(l_shoulder, r_shoulder)
        mid_hip = _midpoint(l_hip, r_hip)
        torso_length = max(_dist(mid_shoulder, mid_hip), 1e-6)
        shoulder_width = max(_dist(l_shoulder, r_shoulder), 1e-6)

        torso_incline = _torso_incline_deg(mid_shoulder, mid_hip)
        is_standing = (
            torso_incline is not None
            and torso_incline >= TORSO_INCLINE_STANDING_MIN_DEG
        )

        bbox_candidates = [
            p
            for p in (
                l_shoulder,
                r_shoulder,
                l_elbow,
                r_elbow,
                l_wrist,
                r_wrist,
                l_hip,
                r_hip,
            )
            if _visible((p,))
        ]
        bbox_points = [_Point(p.x, p.y) for p in bbox_candidates]
        framing_message = _framing_feedback(bbox_points)
        response["framing_ok"] = framing_message is None
        response["framing_message"] = framing_message

        if is_standing:
            self._stance_streak += 1
            self._bad_streak = 0
        else:
            self._stance_streak = 0
            self._bad_streak += 1

        if self._stance_streak >= STABLE_STANCE_FRAMES:
            self.ready = True
        elif self._bad_streak >= GRACE_FRAMES:
            self.ready = False

        response["ready"] = self.ready
        response["stance_ok"] = self.ready
        if not is_standing:
            response["stance_message"] = (
                "Stand up tall in your boxing stance, knees soft, so your "
                "shoulders, elbows and wrists are all visible."
            )
        elif not self.ready:
            response["stance_message"] = "Hold your stance steady to start counting…"

        l_drop_now = _hand_drop(l_wrist, l_shoulder, torso_length)
        r_drop_now = _hand_drop(r_wrist, r_shoulder, torso_length)

        # ---- run both arm state machines; each sees the OTHER hand's height ----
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
                response["punch_avg_speed"] = (
                    r["drop_depth"] / r["rise_duration"] if r["rise_duration"] else None
                )
                response["punch_classification"] = r["classification"]
                response["punch_rejected_reason"] = None

                analysis, flaws, has_critical = _analyze_punch(
                    hand, r, r["classification"]
                )
                response["rep_analysis"] = analysis
                response["rep_flaws"] = flaws
                for f in flaws:
                    self.flaw_counts[f["code"]] = self.flaw_counts.get(f["code"], 0) + 1

                # Good vs flawed = tempo + the critical form checks.
                if has_critical:
                    self.flawed_reps += 1
                    response["rep_form_quality"] = "needs_improvement"
                    first = next(f for f in flaws if f["code"] in CRITICAL_FLAWS)
                    feedback = f"{hand.capitalize()} uppercut counted. {first['message']} {first['fix']}"
                else:
                    self.good_reps += 1
                    response["rep_form_quality"] = "good"
                    feedback = f"Good {hand} uppercut. Now bring the fist back to your cheek."

        response["left_count"] = self.left.count
        response["right_count"] = self.right.count
        response["rep_count"] = self.left.count + self.right.count
        response["good_reps"] = self.good_reps
        response["flawed_reps"] = self.flawed_reps
        response["session_complete"] = self._is_complete()

        # ---- live step (1 guard / 2 punch up / 3 bring back) ----
        stages = (self.left.stage, self.right.stage)
        if "peak" in stages:
            live = "peak"
        elif "loaded" in stages:
            live = "loaded"
        else:
            live = "guard"
        response["punch_step"], response["punch_step_label"] = STEP_LABELS[live]

        if feedback is None and not self.ready:
            feedback = response["stance_message"] or (
                "Get into a boxing stance — hands up, facing the camera."
            )

        l_drop = l_drop_now
        r_drop = r_drop_now
        hands_low = (
            self.ready
            and live == "guard"
            and max(l_drop or 0.0, r_drop or 0.0) > GUARD_ABS_MAX_DROP
        )
        need_guard = self.ready and live == "guard" and not (
            self.left.baseline is not None or self.right.baseline is not None
        )
        if feedback is None:
            if hands_low:
                feedback = "Bring your fists up beside your cheeks."
            elif need_guard:
                feedback = "Hold both fists beside your cheeks for one second."
            else:
                feedback = "Good guard. Drop one fist to your chest, then punch up."

        response["feedback"] = feedback

        # ---- live coaching ----
        l_vis = _visible((l_shoulder, l_elbow, l_wrist))
        r_vis = _visible((r_shoulder, r_elbow, r_wrist))
        response["arm_visibility"] = {"left": l_vis, "right": r_vis}
        response["flaw_counts"] = dict(self.flaw_counts)

        if self.flaw_counts:
            top = max(self.flaw_counts, key=self.flaw_counts.get)
            response["practice_focus"] = {
                "code": top,
                "count": self.flaw_counts[top],
                "message": FLAW_INFO[top]["message"],
                "drill": FLAW_INFO[top]["drill"],
            }

        if not self.ready:
            response["coaching"] = _coaching(
                "setup",
                response["stance_message"]
                or "Get into a boxing stance — hands up, facing the camera.",
                "Feet a little wider than shoulders, fists at your cheeks, knees slightly bent.",
            )
        elif not (l_vis and r_vis):
            side = "left" if not l_vis else "right"
            response["coaching"] = _coaching(
                "show_arm",
                f"I can't see your {side} arm. Keep your shoulder, elbow and wrist on screen.",
                "Face the camera or take one step back.",
            )
        elif live == "peak":
            response["coaching"] = _coaching(
                "peak",
                "Bring the fist back beside your cheek.",
                "Stay tall. Then do the next one.",
            )
        elif live == "loaded":
            response["coaching"] = _coaching(
                "loaded",
                "Now punch UP: push with your legs, fist to your chin.",
                "Keep the elbow bent and close to your body.",
            )
        elif response["rep_flaws"]:
            first = response["rep_flaws"][0]
            response["coaching"] = _coaching("review", first["message"], first["fix"])
        elif response["punch_rejected_reason"]:
            response["coaching"] = _coaching(
                "review",
                REJECT_MESSAGES.get(response["punch_rejected_reason"], "Reset to guard."),
                "Go back to guard and try again.",
            )
        elif response["punch_completed"]:
            response["coaching"] = _coaching(
                "review",
                "Good uppercut. Fist back to your cheek.",
                "Drop, up, back.",
            )
        elif hands_low:
            response["coaching"] = _coaching(
                "guard_low",
                "Bring your fists up beside your cheeks.",
                "Elbows close to your ribs.",
            )
        elif need_guard:
            response["coaching"] = _coaching(
                "calibrate",
                "Hold both fists beside your cheeks for one second.",
                "The counter learns your guard height from this.",
            )
        else:
            response["coaching"] = _coaching(
                "guard",
                "Step 1: Guard. Bend your knees a little and drop one fist to your chest.",
                "Then punch UP to your chin and bring it back.",
            )

        # ---- debug numbers (use these to see why something did / didn't count) ----
        def _rd(v, n=3):
            return None if v is None else round(v, n)

        response["debug"] = {
            "left": {
                "stage": self.left.stage,
                "wrist_drop": _rd(self.left.smoothed_drop),
                "guard_baseline": _rd(self.left.baseline),
                "elbow_angle": _rd(self.left.smoothed_angle, 1),
                "last_reject": self.left.last_reject,
            },
            "right": {
                "stage": self.right.stage,
                "wrist_drop": _rd(self.right.smoothed_drop),
                "guard_baseline": _rd(self.right.baseline),
                "elbow_angle": _rd(self.right.smoothed_angle, 1),
                "last_reject": self.right.last_reject,
            },
            "load_needs_drop_below": {
                "left": _rd(None if self.left.baseline is None else self.left.baseline + LOAD_DEPTH),
                "right": _rd(None if self.right.baseline is None else self.right.baseline + LOAD_DEPTH),
            },
            "torso_incline": _rd(torso_incline, 1),
        }

        return response


class UppercutSession:
    """Full uppercut session: one shared pose model + one analyzer.

    Mirrors `JabSession` — `target_reps` / `target_sets` / `set_number`
    are the coach-assigned plan, supplied by the websocket route from
    query params. `session_complete` / `exercise_complete` are computed
    here, never on the frontend.
    """

    def __init__(
        self,
        target_reps: Optional[int] = None,
        target_sets: int = 1,
        set_number: int = 1,
    ):
        self.engine = PoseEngine()
        self.analyzer = UppercutAnalyzer(target_reps)
        self.target_sets = max(1, target_sets)
        self.set_number = max(1, min(set_number, self.target_sets))

    def detect(self, frame, timestamp_ms: int) -> dict[str, Any]:
        landmarks = self.engine.detect(frame, timestamp_ms)
        result = self.analyzer.update(landmarks, timestamp_ms)
        result["landmarks"] = (
            PoseEngine.landmarks_to_json(landmarks) if landmarks else []
        )

        result["set_number"] = self.set_number
        result["target_sets"] = self.target_sets
        result["exercise_complete"] = bool(
            result["session_complete"] and self.set_number >= self.target_sets
        )
        return result

    def close(self):
        self.engine.close()