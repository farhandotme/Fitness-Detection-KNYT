"""
Muay Thai jab counter.

Design
------
A jab is fundamentally different from a push-up or a squat: it isn't a slow
grind through a range of motion, it's a *fast* guard -> extension -> guard
snap, thrown from a standing stance, and (unlike push-ups) either arm can
throw it independently at any moment. So this analyzer:

    * Tracks the left and right arm completely independently (two small
      `_ArmTracker` state machines), instead of averaging L/R like the
      push-up analyzer does — you can jab with either hand, or both.
    * Uses elbow angle (shoulder-elbow-wrist) as the primary signal, same
      convention as the push-up/bicep-curl analyzers, but with much looser
      timing windows: a real jab snaps out and back in well under a
      second, so the duration gates here are far tighter than a push-up's.
    * Requires the punch to actually *start from a guard* — wrist near
      head/shoulder height right before the arm fires — not just "elbow
      was bent". This is a beginner-coaching exercise, so a beginner
      throwing haymakers from their hips shouldn't get free reps; they
      should get told to keep their hands up.
    * Requires a minimum forward reach (wrist moving away from the
      shoulder, normalized by shoulder width) in addition to the elbow
      angle, so a stationary elbow twitch can't register as a punch.

Like the push-up analyzer, counting is gated behind a `ready` flag that
only turns on once a stable standing stance is confirmed for several
consecutive frames (and turns off only after several consecutive bad
frames), so single-frame tracking glitches can't flicker it on and off.
"""

import math
import time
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

# Elbow angle (shoulder-elbow-wrist) thresholds driving each arm's state
# machine. Looser than a push-up's 155/95 split — a jab doesn't need to
# lock out completely straight to count, just clearly extend.
GUARD_ANGLE = 110.0  # elbow bent this much or less = "guard" (cocked)
EXTEND_ANGLE = 150.0  # elbow opened this much or more = "extended" (punch out)
MIN_ANGLE_DELTA = 30.0  # total angle travel required for a punch to "count"

# A real jab is fast. These bounds are per-punch (guard -> extend -> guard),
# not per-half — much tighter than a push-up's 0.35s-8s window.
MIN_PUNCH_DURATION = 0.10  # seconds — faster = probably a tracking glitch
MAX_PUNCH_DURATION = 1.6  # seconds — slower = a slow arm raise, not a jab

# Forward reach requirement: how far the wrist has to travel away from the
# shoulder (normalized by shoulder width) to count as an actual extension,
# not just elbow noise. ~0.7x shoulder width is a light, beginner-friendly
# bar for "the hand went somewhere".
MIN_REACH_RATIO = 0.55

# Guard-height requirement: wrist must be at or above this height (in
# normalized image coords, smaller y = higher on screen) relative to the
# shoulder, measured at the *start* of the punch attempt, to count as
# "hands up" rather than a punch thrown from down at the hip.
GUARD_MAX_WRIST_DROP = 0.30  # fraction of torso length below shoulder line

# -------------------------------------------------------------------------
# Standing-stance detection (mirrors the push-up analyzer's floor check,
# but the polarity we actually gate on here is simply "upright").
# -------------------------------------------------------------------------
TORSO_INCLINE_STANDING_MIN_DEG = 55.0
STABLE_STANCE_FRAMES = 5
GRACE_FRAMES = 8

FRAME_EDGE_MARGIN = 0.03
BBOX_TOO_CLOSE = 0.97
BBOX_TOO_FAR = 0.12

# -------------------------------------------------------------------------
# Coaching-only thresholds. ADVISORY: they never affect counting or the
# good/flawed classification — they only generate user-facing tips.
# -------------------------------------------------------------------------
COACH_FULL_EXTENSION_ANGLE = 160.0  # peak elbow angle for a "fully extended" jab
COACH_START_HAND_MAX_DROP = 0.15  # punching hand should start this close to shoulder height
COACH_RETURN_HAND_MAX_DROP = 0.20  # hand should come back up to this height
COACH_REAR_HAND_MAX_DROP = GUARD_MAX_WRIST_DROP  # other hand must stay up

JAB_GUIDE: dict[str, Any] = {
    "title": "Muay Thai Jab (straight punch)",
    "summary": (
        "A quick, straight lead-hand punch used to manage distance and set up "
        "another action. Start from guard, send the fist straight out, then "
        "bring it straight back to guard. Practising the jab builds coordination "
        "between your guard, punch, and recovery; this camera drill measures "
        "visible movement, not impact power or fight effectiveness."
    ),
    "camera_setup": [
        "Place a steady camera at chest height, about 2-3 m away, and frame your head through hips with a little space around your body.",
        "Keep both shoulders, elbows, wrists, and hips visible; if an arm is hidden or blurred, pause and adjust before continuing.",
        "Stand in a comfortable three-quarter stance (about 30-45°) so both arms remain visible. Punch across the camera view, not straight toward the lens; a punch toward the lens can look short in the image.",
        "Use even lighting and a plain background. Fitted sleeves help the camera see your elbows and wrists.",
    ],
    "how_to": [
        {"step": 1, "title": "Stance", "instruction": "Set your feet about shoulder-width apart, soften your knees, and stay comfortably balanced. Keep your torso upright rather than leaning back or folding forward."},
        {"step": 2, "title": "Guard", "instruction": "Hold both fists beside your cheeks with your elbows relaxed near your ribs. Start and finish each jab here; this makes the return and your reset easy to practise."},
        {"step": 3, "title": "Punch", "instruction": "Send your lead fist straight out around shoulder height. Let the shoulder turn slightly to support the punch, extend comfortably, and do not forcefully lock the elbow."},
        {"step": 4, "title": "Snap back", "instruction": "Bring the fist straight back to your cheek as promptly as it went out. Treat the return as part of the jab, not an extra step, and do not leave the arm hanging."},
        {"step": 5, "title": "Keep the other hand up", "instruction": "Keep the non-punching fist beside your cheek while the lead hand moves. This protects your face and helps you reset in guard."},
    ],
    "how_counting_works": [
        "A rep counts when the visible arm moves guard → extended → back to guard; the return completes the rep.",
        "Both arms are tracked separately, although a standard jab is thrown with the lead hand. Use the opposite side for deliberate practice if you want to train both.",
        "The punching hand needs to begin near guard height, around your chin/shoulder, rather than down by your hip.",
        "The existing tempo label is based on the measured full-punch duration: about 0.18-0.5 seconds is classed as 'sharp'. The current good/flawed totals are tempo-based, not a complete technique grade.",
        "A slower rep is labelled as needing improvement. Separate form cues can still point out a hand-height, extension, or guard issue even when the tempo label is good.",
        "The current counter ignores full-punch movements faster than 0.1 seconds or slower than 1.6 seconds. Very fast movements that are still counted may receive a form cue to slow down enough to show the punch clearly.",
    ],
    "common_mistakes": [
        "Dropping the punching hand before the jab; begin near your cheek so you can practise returning to guard.",
        "Stopping the arm early or forcefully locking the elbow; reach comfortably, then snap back.",
        "Leaving the arm extended after the punch instead of returning promptly to guard.",
        "Letting the non-punching hand drift away from your cheek.",
        "Pushing the jab slowly with a tense shoulder instead of practising a relaxed, crisp out-and-back motion.",
    ],
    "practice_tips": [
        "Start with 5-10 slow shadow jabs per side to check your shape; build speed only while you can keep the same relaxed form.",
        "Think 'out and back' as one smooth action. Reset at guard before each new punch.",
        "Breathe out briefly as the fist goes out, and keep the shoulder relaxed.",
        "Practise 3 sets of 10-20 controlled jabs per hand with rest between sets. Choose one coaching cue to focus on in the next set, and stop if you feel pain.",
    ],
}

# Message + fix + practice drill for every tip the analyzer can give.
FLAW_INFO: dict[str, dict[str, str]] = {
    "not_full_extension": {
        "message": "Your arm didn't fully straighten.",
        "fix": "Reach comfortably toward an imaginary target, then snap back. A clear straight reach helps the jab travel directly; do not forcefully lock the elbow.",
        "drill": "Do 10 slow shadow jabs per hand: reach comfortably, pause briefly to notice the straight line, then return to guard.",
    },
    "low_start_guard": {
        "message": "Your punching hand started too low.",
        "fix": "Start with the fist beside your cheek, not down by your chest or hip. Starting from guard keeps your face protected and makes the return easier to practise.",
        "drill": "In front of a mirror, reset your fist beside your cheek before every jab for 10 reps per hand.",
    },
    "hand_not_returned": {
        "message": "Your hand didn't come all the way back to your chin.",
        "fix": "Bring the fist straight back beside your cheek after every punch. A quick return restores your guard and prepares you for the next action.",
        "drill": "Do 10 jabs per hand and lightly touch your cheek with the glove or fist after each return.",
    },
    "rear_hand_dropped": {
        "message": "Your other hand dropped while you punched.",
        "fix": "Keep the non-punching fist beside your cheek as the other hand moves; it helps protect your face while your jab is away from guard.",
        "drill": "Practise 10 slow jabs while checking in a mirror that the non-punching fist stays beside your cheek.",
    },
    "slow_punch": {
        "message": "Your jab was a bit slow.",
        "fix": "Practise a relaxed, brisk 'out-and-back' motion rather than pushing slowly. Keep the shoulder loose; speed should not come from straining.",
        "drill": "Do 10 comfortable-speed jabs, focusing on a prompt return to guard, then rest and repeat.",
    },
    "very_slow_punch": {
        "message": "Your jab was very slow — it looked like an arm raise.",
        "fix": "Relax your shoulder and practise one smooth, quick punch-and-return instead of lifting the arm slowly. Build speed without adding force.",
        "drill": "Do 5 relaxed shadow jabs at about half speed, then 5 a little quicker while keeping the same straight path.",
    },
    "rushed_punch": {
        "message": "Your jab was rushed — the arm may not have fully extended.",
        "fix": "Slow down just enough to show a comfortable straight reach before returning. A controlled path is easier to practise than a rushed movement.",
        "drill": "Do 10 medium-speed jabs, quietly counting 'out, back' and returning to guard after each one.",
    },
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


def _classify_tempo(duration: Optional[float]) -> Optional[str]:
    """Jab-specific tempo bands — much faster than the push-up ones."""
    if duration is None:
        return None
    if duration >= 0.9:
        return "too_slow"
    if duration >= 0.5:
        return "slow"
    if duration >= 0.18:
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
    hand: str, r: dict[str, Any], tempo: Optional[str], rear_drop: Optional[float]
) -> tuple[dict[str, Any], list[dict[str, str]]]:
    """Advisory per-punch breakdown. Never changes counting or rep quality."""
    max_angle = r.get("max_angle")
    start_drop = r.get("start_drop")
    end_drop = r.get("end_drop")

    checks = {
        "full_extension": None if max_angle is None else max_angle >= COACH_FULL_EXTENSION_ANGLE,
        "hands_up_at_start": None if start_drop is None else start_drop <= COACH_START_HAND_MAX_DROP,
        "returned_to_guard": None if end_drop is None else end_drop <= COACH_RETURN_HAND_MAX_DROP,
        "rear_hand_up": None if rear_drop is None else rear_drop <= COACH_REAR_HAND_MAX_DROP,
        "tempo_ok": None if tempo is None else tempo == "sharp",
    }

    codes: list[str] = []
    if tempo == "too_slow":
        codes.append("very_slow_punch")
    elif tempo == "slow":
        codes.append("slow_punch")
    elif tempo == "too_fast" and checks["full_extension"] is not True:
        codes.append("rushed_punch")
    if checks["full_extension"] is False:
        codes.append("not_full_extension")
    if checks["returned_to_guard"] is False:
        codes.append("hand_not_returned")
    if checks["rear_hand_up"] is False:
        codes.append("rear_hand_dropped")
    if checks["hands_up_at_start"] is False:
        codes.append("low_start_guard")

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
        "peak_extension_angle": _r(max_angle, 1),
        "reach_ratio": _r(r.get("reach_ratio")),
        "checks": checks,
    }
    return analysis, flaws


class _ArmTracker:
    """Independent guard -> extend -> guard state machine for one arm."""

    def __init__(self, label: str):
        self.label = label  # "left" or "right"
        self.stage = "guard"
        self.count = 0
        self.smoothed_angle: Optional[float] = None
        self.last_angle: Optional[float] = None
        self.punch_start_time: Optional[float] = None
        self._punch_started_from_guard = False
        self._max_reach_ratio = 0.0
        self.last_punch_duration: Optional[float] = None
        self.last_punch_speed: Optional[float] = None
        self.last_punch_classification: Optional[str] = None
        self.last_extension_angle: Optional[float] = None
        # coaching-only trackers (do not feed into counting)
        self._start_drop: Optional[float] = None
        self._max_angle = 0.0

    def update(
        self,
        t: float,
        shoulder,
        elbow,
        wrist,
        torso_length: float,
        shoulder_width: float,
        ready: bool,
    ) -> dict[str, Any]:
        result: dict[str, Any] = {
            "punch_completed": False,
            "duration": None,
            "classification": None,
            "reach_ratio": None,
            "max_angle": None,
            "start_drop": None,
            "end_drop": None,
        }

        if not _visible((shoulder, elbow, wrist)):
            return result

        raw_angle = _angle_deg(shoulder, elbow, wrist)
        if self.smoothed_angle is None:
            self.smoothed_angle = raw_angle
        else:
            self.smoothed_angle = 0.6 * raw_angle + 0.4 * self.smoothed_angle

        reach_ratio = _dist(shoulder, wrist) / max(shoulder_width, 1e-6)
        result["reach_ratio"] = reach_ratio

        if not ready:
            # Stance isn't confirmed — don't progress the state machine,
            # but keep smoothing the angle so there's no jump on resume.
            self.last_angle = self.smoothed_angle
            return result

        wrist_drop = (wrist.y - shoulder.y) / max(torso_length, 1e-6)

        if self.stage == "guard":
            if self.smoothed_angle >= EXTEND_ANGLE and reach_ratio >= MIN_REACH_RATIO:
                # Only a genuine "started from guard" attempt (hands were
                # up recently) gets to count when it snaps back.
                self._punch_started_from_guard = wrist_drop <= GUARD_MAX_WRIST_DROP
                self.stage = "extended"
                self.punch_start_time = t
                self._max_reach_ratio = reach_ratio
                self._start_drop = wrist_drop
                self._max_angle = self.smoothed_angle
            elif self.smoothed_angle < GUARD_ANGLE:
                # Still resting in guard — remember whether hands are up,
                # so the *next* extension attempt can check it retroactively
                # isn't needed since we check at the transition instant above.
                pass
        elif self.stage == "extended":
            self._max_reach_ratio = max(self._max_reach_ratio, reach_ratio)
            self._max_angle = max(self._max_angle, self.smoothed_angle)
            if self.smoothed_angle <= GUARD_ANGLE:
                duration = (
                    (t - self.punch_start_time)
                    if self.punch_start_time is not None
                    else None
                )
                angle_delta = EXTEND_ANGLE - GUARD_ANGLE  # guaranteed by thresholds
                valid = (
                    duration is not None
                    and MIN_PUNCH_DURATION <= duration <= MAX_PUNCH_DURATION
                    and self._max_reach_ratio >= MIN_REACH_RATIO
                    and angle_delta >= MIN_ANGLE_DELTA
                    and self._punch_started_from_guard
                )
                if valid:
                    self.count += 1
                    classification = _classify_tempo(duration)
                    self.last_punch_duration = duration
                    self.last_punch_speed = (
                        self._max_reach_ratio / duration if duration else None
                    )
                    self.last_punch_classification = classification
                    self.last_extension_angle = self.smoothed_angle
                    result["punch_completed"] = True
                    result["duration"] = duration
                    result["classification"] = classification
                    result["reach_ratio"] = self._max_reach_ratio
                    result["max_angle"] = self._max_angle
                    result["start_drop"] = self._start_drop
                    result["end_drop"] = wrist_drop
                self.stage = "guard"
                self.punch_start_time = None
                self._punch_started_from_guard = False
                self._max_reach_ratio = 0.0
                self._start_drop = None
                self._max_angle = 0.0

        self.last_angle = self.smoothed_angle
        return result


class JabAnalyzer:
    """Stateful Muay Thai jab counter — tracks both arms independently."""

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
        return JAB_GUIDE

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
            "left_stage": self.left.stage,
            "right_stage": self.right.stage,
            "left_count": self.left.count,
            "right_count": self.right.count,
            "rep_count": total_reps,
            "target_reps": self.target_reps,
            "good_reps": self.good_reps,  # NEW: Universal key
            "flawed_reps": self.flawed_reps,  # NEW: Universal key
            "rep_completed": False,  # NEW: Universal key
            "rep_form_quality": None,  # NEW: Universal key
            "session_complete": self._is_complete(),
            "punch_completed": False,
            "punch_hand": None,
            "punch_duration": None,
            "punch_avg_speed": None,
            "punch_classification": None,
            "feedback": None,
            "low_visibility": False,
            "elapsed_time": round(elapsed, 2),
            # ---- NEW: coaching data (additive, existing keys untouched) ----
            "exercise_guide": None,  # full how-to, sent once on the first frame
            "coaching": None,  # live instruction for the user right now
            "arm_visibility": {"left": False, "right": False},
            "rep_analysis": None,  # breakdown of the punch that just finished
            "rep_flaws": [],  # what to fix on the punch that just finished
            "flaw_counts": dict(self.flaw_counts),  # running tally for the session
            "practice_focus": None,  # most frequent issue + a drill for it
        }

        if not self._guide_sent:
            response["exercise_guide"] = JAB_GUIDE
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
                "Stand up into a boxing stance, facing the camera, so your "
                "shoulders, elbows and wrists are all visible."
            )
        elif not self.ready:
            response["stance_message"] = "Hold your stance steady to start counting…"

        # ---- run both arm state machines ----
        left_result = self.left.update(
            t, l_shoulder, l_elbow, l_wrist, torso_length, shoulder_width, self.ready
        )
        right_result = self.right.update(
            t, r_shoulder, r_elbow, r_wrist, torso_length, shoulder_width, self.ready
        )

        response["left_elbow_angle"] = self.left.smoothed_angle
        response["right_elbow_angle"] = self.right.smoothed_angle
        response["left_stage"] = self.left.stage
        response["right_stage"] = self.right.stage

        feedback = framing_message

        for hand, r in (("left", left_result), ("right", right_result)):
            if r["punch_completed"]:
                response["punch_completed"] = True
                response["rep_completed"] = True  # NEW: Trigger standard frontend rep
                response["punch_hand"] = hand
                response["punch_duration"] = r["duration"]
                response["punch_avg_speed"] = (
                    r["reach_ratio"] / r["duration"] if r["duration"] else None
                )
                response["punch_classification"] = r["classification"]

                tempo = r["classification"] or "n/a"

                # NEW: Categorize into good vs flawed reps
                if tempo == "sharp":
                    self.good_reps += 1
                    response["rep_form_quality"] = "good"
                    feedback = f"Sharp {hand} jab — nice snap back to guard."
                elif tempo in ("slow", "too_slow"):
                    self.flawed_reps += 1
                    response["rep_form_quality"] = "needs_improvement"
                    if tempo == "slow":
                        feedback = (
                            f"{hand.capitalize()} jab counted, but snap it back faster."
                        )
                    else:
                        feedback = f"{hand.capitalize()} jab counted — try to retract quicker next time."
                else:
                    self.good_reps += 1
                    response["rep_form_quality"] = "good"
                    feedback = f"{hand.capitalize()} jab counted."

                # NEW (advisory only): explain what was good / what to fix.
                other_w, other_s = (
                    (r_wrist, r_shoulder) if hand == "left" else (l_wrist, l_shoulder)
                )
                analysis, flaws = _analyze_punch(
                    hand, r, r["classification"], _hand_drop(other_w, other_s, torso_length)
                )
                response["rep_analysis"] = analysis
                response["rep_flaws"] = flaws
                for f in flaws:
                    self.flaw_counts[f["code"]] = self.flaw_counts.get(f["code"], 0) + 1

        # Update the final rep counts after checking both arms
        response["left_count"] = self.left.count
        response["right_count"] = self.right.count
        response["rep_count"] = self.left.count + self.right.count
        response["good_reps"] = self.good_reps
        response["flawed_reps"] = self.flawed_reps
        response["session_complete"] = self._is_complete()

        if feedback is None and not self.ready:
            feedback = response["stance_message"] or (
                "Get into a boxing stance — hands up, facing the camera."
            )
        if feedback is None:
            # Give a nudge about guard height if a hand is drifting low.
            l_drop = (
                (l_wrist.y - l_shoulder.y) / torso_length
                if _visible((l_wrist, l_shoulder))
                else 0
            )
            r_drop = (
                (r_wrist.y - r_shoulder.y) / torso_length
                if _visible((r_wrist, r_shoulder))
                else 0
            )
            if max(l_drop, r_drop) > GUARD_MAX_WRIST_DROP and self.ready:
                feedback = "Keep your hands up near your chin between jabs."
            else:
                feedback = "Good guard — throw a jab when ready."

        response["feedback"] = feedback

        # ---- NEW: live coaching (additive only) ----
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

        l_drop = _hand_drop(l_wrist, l_shoulder, torso_length)
        r_drop = _hand_drop(r_wrist, r_shoulder, torso_length)
        hands_low = max(l_drop or 0.0, r_drop or 0.0) > GUARD_MAX_WRIST_DROP

        if not self.ready:
            response["coaching"] = _coaching(
                "setup",
                response["stance_message"]
                or "Get into a boxing stance — hands up, facing the camera.",
                "Feet shoulder-width apart, fists at your chin, elbows tucked in.",
            )
        elif not (l_vis and r_vis):
            side = "left" if not l_vis else "right"
            response["coaching"] = _coaching(
                "show_arm",
                f"I can't see your {side} arm clearly — keep your shoulder, elbow and wrist in view.",
                "Turn slightly toward the camera or step back a little.",
            )
        elif self.left.stage == "extended" or self.right.stage == "extended":
            response["coaching"] = _coaching(
                "extended",
                "Snap your hand straight back to your chin!",
                "Return the punch as fast as you threw it.",
            )
        elif response["rep_flaws"]:
            first = response["rep_flaws"][0]
            response["coaching"] = _coaching("review", first["message"], first["fix"])
        elif response["punch_completed"]:
            response["coaching"] = _coaching(
                "review",
                "Clean jab! Reset to guard and throw the next one.",
                "Keep it sharp: out and back, hands up.",
            )
        elif hands_low:
            response["coaching"] = _coaching(
                "guard_low",
                "Bring your hands up to your chin.",
                "Fists beside your jaw, elbows tucked in.",
            )
        else:
            response["coaching"] = _coaching(
                "guard",
                "Good guard — throw a straight jab.",
                "Fist from chin → straight out → back to chin.",
            )

        return response


class JabSession:
    """Full jab session: one shared pose model + one analyzer.

    Mirrors `PushupSession` — `target_reps` / `target_sets` / `set_number`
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
        self.analyzer = JabAnalyzer(target_reps)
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