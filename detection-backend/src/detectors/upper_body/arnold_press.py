"""Bilateral Arnold press, for seated and standing users facing one camera.

The distinguishing signal is a tucked rack, outward sweep, overhead press
and return through an open position. Pose landmarks cannot verify the grip
or palm orientation. Keep all state and model output private to one socket.
"""

import math
from dataclasses import dataclass

from src.engines.poseEngine import PoseEngine

# MediaPipe left/right pairs. Hips establish torso scale, including when seated.
SHOULDERS, ELBOWS, WRISTS, HIPS = (11, 12), (13, 14), (15, 16), (23, 24)
REQUIRED = SHOULDERS + ELBOWS + WRISTS + HIPS
MAX_GAP_MS = 350
MAX_REP_MS = 12000
RACK_CUE = "Bring both elbows forward with palms facing you and wrists near your shoulders."
CUES = {
    "frame_unavailable": "Camera frame unavailable. Return to the starting position.",
    "no_pose": "Face the camera with your hips and both arms visible.",
    "low_visibility": "Keep both elbows, wrists, shoulders and hips visible.",
    "cropped": "Step back so your hips and raised wrists stay in view.",
    "view": "Face the camera and keep it level.",
    "lean": "Keep your torso upright and steady.",
    "asymmetry": "Press and lower both arms together.",
    "tracking_gap": "Tracking interrupted. Return to the starting position.",
    "unreliable": "Tracking is unclear. Face the camera and return to the start.",
    "rotation": "Start with palms facing you and rotate outward during the press.",
    "opening": "Start with elbows in front, then open them outward as you press.",
    "extension": "Press both hands overhead before lowering.",
    "return": "Lower fully and bring both elbows back in front.",
    "tempo": "Use a smooth, controlled press and return.",
    "stance": "Keep your legs steady and avoid using your knees to drive the press.",
    "sway": "Keep your torso steady throughout the press.",
}


def _point(p, world=False):
    values = (p.x, p.y, p.z) if world else (p.x, p.y)
    for key in ("visibility", "presence"):
        score = getattr(p, key, None)
        if score is not None and (not math.isfinite(score) or score < 0.55):
            return None
    return values if all(map(math.isfinite, values)) else None


def _angle(a, b, c):
    ab, bc, ac = math.dist(a, b), math.dist(b, c), math.dist(a, c)
    if min(ab, bc) < 1e-5:
        raise ValueError("degenerate arm")
    cosine = (ab * ab + bc * bc - ac * ac) / (2 * ab * bc)
    return math.degrees(math.acos(max(-1.0, min(1.0, cosine))))


def _mid(a, b):
    return tuple((v + w) / 2 for v, w in zip(a, b))


@dataclass(frozen=True)
class _Pose:
    mode: str
    center: tuple
    scale: float
    lean: float
    pitch: float
    span: float
    angles: tuple
    elbows: tuple  # signed vertical heights in torso lengths
    wrists: tuple
    outward: tuple  # individual elbow displacement from each shoulder
    elbow_gap: float
    wrist_gap: float
    image_gap: float
    stance: tuple | None
    hand_direction: str | None

    @property
    def standing_baseline(self):
        # With a bench or overlapping legs, knee drive is not observable.
        return bool(
            self.stance
            and min(y for _, y in self.stance[:2]) > 0.48 * self.scale
            and math.dist(*self.stance[2:]) > 0.12 * self.scale
        )

    @property
    def rack(self):
        return (
            self.span >= 0.34
            and max(self.angles) <= 115
            and max(self.elbows) <= -0.09
            and min(self.elbows) >= -0.78
            and min(self.wrists) >= -0.20
            and max(self.wrists) <= 0.32
            and all(w - e > 0.19 for w, e in zip(self.wrists, self.elbows))
            and 0.10 <= self.elbow_gap <= 1.39
            and 0.05 <= self.wrist_gap <= (1.18 if self.elbow_gap <= 1.20 else 1.08)
            and max(self.outward) <= 0.36
            and self.image_gap <= 1.72
        )

    @property
    def overhead(self):
        return min(self.wrists) >= 0.65 and min(self.elbows) >= 0.28

    @property
    def top(self):
        return (
            self.overhead
            and min(self.angles) >= 144
            and all(w - e > 0.20 for w, e in zip(self.wrists, self.elbows))
            and 0.16 <= self.wrist_gap <= 1.95
        )

    def opened_from(self, start):
        # A wider gap alone can be created by one flared arm or a shrinking
        # projected shoulder span. Require actual movement on both sides.
        # A foreshortened near arm can move very little in world X. Only
        # tolerate the smaller delta when both projections show the sweep.
        corroborated = (
            self.mode == "world_3d" and start.span < 0.60 and self.image_gap >= start.image_gap + 0.38
        )
        widening = 0.14 if corroborated else 0.23
        return (
            min(self.wrists) >= 0.13
            and max(self.wrists) <= 0.84
            and min(self.elbows) >= -0.34
            and not self.top
            and self.elbow_gap >= max(1.39, start.elbow_gap + widening)
            and self.wrist_gap >= max(1.03, start.wrist_gap + 0.24)
            and min(self.outward) >= (0.105 if corroborated else 0.14)
            and all(x - y >= 0.015 for x, y in zip(self.outward, start.outward))
        )

    def returned_to(self, start):
        return (
            self.rack
            and self.elbow_gap <= start.elbow_gap + 0.35
            and self.wrist_gap <= start.wrist_gap + 0.38
            and all(x <= max(0.10, y + 0.19) for x, y in zip(self.wrists, start.wrists))
        )


def _hand_direction(points, sign, aspect, scale):
    """Only use clear bilateral index/pinky ordering as a contradiction check.

    Handles and foreshortening often hide the fingers. Unknown hand direction
    is neither proof of rotation nor independent evidence of a completed rep.
    """
    if len(points) < 21:
        return None
    offsets = []
    for pinky, index, side in ((17, 19, sign), (18, 20, -sign)):
        for i in (pinky, index):
            if (
                not _point(points[i])
                or (getattr(points[i], "visibility", 0) or 0) < 0.80
                or not (0 < points[i].x < 1 and 0 < points[i].y < 1)
            ):
                return None
        offsets.append((points[index].x - points[pinky].x) * side * aspect / scale)
    if min(offsets) > 0.035:
        return "in"
    if max(offsets) < -0.035:
        return "out"
    return None


def _stance(points, aspect, hip, scale):
    """Optional leg observations relative to the hips, in image-height units."""
    if len(points) < 29:
        return None
    legs = []
    for i in range(25, 29):
        point = _point(points[i])
        if point is None or not all(0.005 < v < 0.995 for v in point):
            return None
        legs.append((point[0] * aspect - hip[0], point[1] - hip[1]))
    # Ankles and shins must be distinguishable from the hip and knee.
    if any(legs[j + 2][1] - legs[j][1] < 0.24 * scale for j in (0, 1)):
        return None
    return tuple(legs)


def _measure(points, world, aspect):
    if not points:
        return None, "no_pose"
    if not math.isfinite(aspect) or aspect <= 0:
        return None, "unreliable"
    p = {i: _point(points[i]) for i in REQUIRED}
    if None in p.values():
        return None, "low_visibility"
    if any(not (0.005 < x < 0.995 and 0.005 < y < 0.995) for x, y in p.values()):
        return None, "cropped"
    # Image height is the common unit. Avoid angles in stretched normalized XY.
    q = {i: (x * aspect, y) for i, (x, y) in p.items()}
    chest, hip = _mid(q[11], q[12]), _mid(q[23], q[24])
    scale = math.dist(chest, hip)
    width = abs(q[11][0] - q[12][0])
    if scale < 0.115 or not 0.18 * scale < width < 1.40 * scale or hip[1] <= chest[1]:
        return None, "view"
    if abs(q[11][1] - q[12][1]) > scale * 0.25:
        return None, "view"
    lean = (chest[0] - hip[0]) / scale
    if abs(lean) > 0.32:
        return None, "lean"
    for s, e, w in zip(SHOULDERS, ELBOWS, WRISTS):
        if not (
            (0.012 if world else 0.07) < math.dist(q[s], q[e]) / scale < 0.94
            and 0.10 < math.dist(q[e], q[w]) / scale < 0.90
        ):
            return None, "unreliable"
    sign = 1 if q[11][0] > q[12][0] else -1
    image_gap = sign * (q[13][0] - q[14][0]) / width

    def heights(pair):
        return tuple((q[s][1] - q[j][1]) / scale for s, j in zip(SHOULDERS, pair))

    elbows, wrists = heights(ELBOWS), heights(WRISTS)
    pitch = 0.0
    if world:
        xyz = {i: _point(world[i], True) for i in REQUIRED}
        if None in xyz.values():
            return None, "low_visibility"
        # Project each arm onto the person's shoulder axis, including depth.
        # This separates outward motion from simply reaching toward the camera.
        dx, dz = xyz[11][0] - xyz[12][0], xyz[11][2] - xyz[12][2]
        span2 = dx * dx + dz * dz
        body = math.dist(_mid(xyz[11], xyz[12]), _mid(xyz[23], xyz[24]))
        if (
            body < 0.05
            or not 0.29 * body < math.sqrt(span2) < 1.45 * body
            or dx * sign < 0.18 * math.sqrt(span2)
        ):
            return None, "view"
        pitch = (_mid(xyz[11], xyz[12])[2] - _mid(xyz[23], xyz[24])[2]) / body
        if abs(pitch) > 0.52:
            return None, "lean"
        for s, e, w in zip(SHOULDERS, ELBOWS, WRISTS):
            if not (
                0.22 < math.dist(xyz[s], xyz[e]) / body < 1.02
                and 0.18 < math.dist(xyz[e], xyz[w]) / body < 0.97
            ):
                return None, "unreliable"

        def lateral(i):
            return (xyz[i][0] * dx + xyz[i][2] * dz) / span2

        mode = "world_3d"
    else:
        if width < 0.42 * scale:
            return None, "view"

        def lateral(i):
            return q[i][0] * sign / width

        mode = "projected_2d"

    angles = []
    for s, e, w in zip(SHOULDERS, ELBOWS, WRISTS):
        angle = _angle(q[s], q[e], q[w])
        if world:
            spatial = _angle(xyz[s], xyz[e], xyz[w])
            # A press aligned with the camera can look straight in projection.
            # The 3D estimate must independently support extension.
            angle = min(spatial + 9, 0.55 * spatial + 0.45 * angle)
        angles.append(angle)
    outward = (lateral(13) - lateral(11), lateral(12) - lateral(14))
    return _Pose(
        mode,
        hip,
        scale,
        lean,
        pitch,
        width / scale,
        tuple(angles),
        elbows,
        wrists,
        outward,
        lateral(13) - lateral(14),
        lateral(15) - lateral(16),
        image_gap,
        _stance(points, aspect, hip, scale),
        _hand_direction(points, sign, aspect, scale),
    ), None


class ArnoldPressAnalyzer:
    def __init__(self, target_reps: int | None = None):
        self.target_reps = target_reps
        self.rep_count = self.good_reps = self.flawed_reps = self.rejected_reps = 0
        self.started = self.last_time = self.last_valid = self.previous = None
        self.aspect = None
        self._reset()

    def _reset(self):
        self.phase = "seek_rack"
        self.start = self.rack_since = self.departure = self.peak = None
        self.opening = self.closing = 0
        self.top_since = self.return_since = self.imbalance_since = None
        self.issues = set()
        self.stance_since = self.inward_since = None
        self.observed = self.legs_observed = 0

    def _reject(self, reason, result):
        if self.departure is not None:
            self.rejected_reps += 1
            result.update(attempt_outcome="REJECTED", posture_issues=sorted(self.issues | {reason}))
        result["feedback"] = CUES[reason]
        self._reset()

    @property
    def complete(self):
        return self.target_reps is not None and self.rep_count >= self.target_reps

    def _finish(self, result):
        elapsed = (self.return_since - self.departure) / 1000
        if elapsed < 0.70 or elapsed > MAX_REP_MS / 1000:
            self._reject("tempo", result)
            return
        tempo = "too_slow" if elapsed >= 3.5 else "slow" if elapsed >= 2 else "good"
        self.rep_count += 1
        if self.issues:
            self.flawed_reps += 1
        else:
            self.good_reps += 1
        travel = sum(a - b for a, b in zip(self.peak.angles, self.start.angles))
        result.update(
            rep_completed=True,
            rep_classification=tempo,
            rep_form_quality="needs_improvement" if self.issues else "good",
            attempt_outcome="FORM" if self.issues else "GOOD",
            rep_lower_body_assessed=self.legs_observed >= 0.8 * self.observed,
            rep_duration=round(elapsed, 3),
            rep_avg_speed=round(travel / elapsed, 1),
            posture_issues=sorted(self.issues),
            feedback=CUES[min(self.issues)] if self.issues else "Good Arnold press.",
        )
        self._reset()

    def _advance(self, pose, t, result):
        if pose.rack and pose.hand_direction == "out" and self.phase in ("seek_rack", "rack"):
            self._reset()
            result["feedback"] = CUES["rotation"]
            return
        if self.phase == "seek_rack":
            if not pose.rack:
                self.rack_since = None
                result["feedback"] = CUES["view"] if pose.span < 0.34 else RACK_CUE
                return
            if self.rack_since is None:
                self.rack_since = t
            if t - self.rack_since < 80:
                result["feedback"] = "Hold the starting position briefly."
                return
            self.start = pose
            self.phase = "rack"

        start = self.start
        if self.phase == "rack":
            if pose.rack:
                # Refine only while tucking further. Never chase the widening
                # elbows or rising hands as the user starts pressing.
                if (
                    pose.elbow_gap + pose.wrist_gap < start.elbow_gap + start.wrist_gap
                    and max(pose.wrists) <= 0.26
                    and max(pose.elbows) <= -0.20
                ):
                    self.start = pose
                result["feedback"] = "Open your elbows and press both hands overhead."
                return
            self.departure = self.last_valid
            self.phase = "pressing"

        if t - self.departure > MAX_REP_MS:
            self._reject("tempo", result)
            return
        if min(pose.wrists) < -0.35 or min(pose.elbows) < -0.86:
            self._reject("return", result)
            return
        if not result["arms_in_sync"]:
            if self.imbalance_since is None:
                self.imbalance_since = t
            if t - self.imbalance_since >= 140:
                self.issues.add("asymmetry")
            if t - self.imbalance_since >= 320:
                self._reject("asymmetry", result)
                return
        else:
            self.imbalance_since = None

        self.observed += 1
        if start.standing_baseline and pose.stance:
            self.legs_observed += 1
            movement = max(math.dist(a, b) for a, b in zip(start.stance, pose.stance)) / start.scale
            if movement > 0.20:
                if self.stance_since is None:
                    self.stance_since = t
                if t - self.stance_since >= 130:
                    self.issues.add("stance")
                    if movement > 0.35:
                        self._reject("stance", result)
                        return
            else:
                self.stance_since = None
        else:
            self.stance_since = None

        drift = abs(pose.lean - start.lean)
        pitch_change = abs(pose.pitch - start.pitch)
        shift = math.dist(pose.center, start.center) / start.scale
        if drift > 0.32 or shift > 0.38 or pitch_change > 0.55:
            self._reject("sway", result)
            return
        if drift > 0.18 or shift > 0.22 or pitch_change > 0.40:
            self.issues.add("sway")

        if pose.top and pose.hand_direction == "in":
            if self.inward_since is None:
                self.inward_since = t
            if t - self.inward_since >= 100:
                self._reject("rotation", result)
                return
        else:
            self.inward_since = None

        if self.phase == "pressing":
            if pose.opened_from(start):
                self.opening += 1
            if pose.top and all(w - v >= 0.45 for w, v in zip(pose.wrists, start.wrists)):
                if self.top_since is None:
                    self.top_since = t
                if t - self.top_since >= 50:
                    if self.opening < 2:
                        self._reject("opening", result)
                        return
                    if self.top_since - self.departure < 240:
                        self._reject("tempo", result)
                        return
                    self.phase = "overhead"
                    self.peak = pose
            else:
                self.top_since = None
            if pose.rack:
                if self.opening or t - self.departure > 350:
                    self._reject("extension", result)
                else:
                    # The rack boundary can flicker before the actual sweep.
                    self._reset()
                    self._seed_return(start, t)
                self.rack_since = t
                return
            result["feedback"] = CUES["extension"] if self.opening else CUES["opening"]

        if self.phase == "overhead":
            result["feedback"] = CUES["return"]
            if pose.top:
                if sum(pose.angles) > sum(self.peak.angles):
                    self.peak = pose
            elif sum(pose.wrists) < sum(self.peak.wrists) - 0.24:
                self.phase = "lowering"

        if self.phase == "lowering":
            result["feedback"] = CUES["return"]
            if pose.top:
                # A second press without re-tucking cannot complete the first.
                if self.closing >= 2:
                    self._reject("return", result)
                    return
                self.phase = "overhead"
                self.return_since = None
                return
            if (
                pose.elbow_gap >= max(1.35, start.elbow_gap + 0.13)
                and pose.wrist_gap >= start.wrist_gap + 0.18
                and min(pose.wrists) >= 0.10
                and max(pose.wrists) < 0.76
                and min(pose.outward) > 0.02
            ):
                self.closing += 1
            if not pose.returned_to(start) or pose.hand_direction == "out":
                self.return_since = None
                return
            if self.return_since is None:
                self.return_since = t
            if t - self.return_since >= 60:
                if self.closing < 1 or self.return_since - self.top_since < 240:
                    self._reject("return", result)
                else:
                    self._finish(result)
                self._seed_return(pose, t)

        if self.issues:
            result["feedback"] = CUES[min(self.issues)]

    def _seed_return(self, pose, t):
        if not self.complete:
            self.phase = "rack"
            self.start = pose
            self.rack_since = t

    def update(
        self, landmarks, timestamp_ms: int, *, world=None, aspect=1.0, held=False, unavailable=False
    ):
        t = timestamp_ms
        if self.started is None:
            self.started = t
        result = {
            "rep_completed": False,
            "rep_classification": None,
            "rep_duration": None,
            "rep_avg_speed": None,
            "rep_form_quality": None,
            "attempt_outcome": None,
            "posture_issues": [],
            "rep_lower_body_assessed": False,
            "feedback": None,
            "target_reps": self.target_reps,
            "elapsed_time": round(max(0, t - self.started) / 1000, 2),
        }
        stale = self.last_time is not None and t <= self.last_time
        gap = self.last_valid is not None and t - self.last_valid > MAX_GAP_MS
        if not stale:
            self.last_time = t
        if stale or held or unavailable:
            pose, issue = None, "frame_unavailable" if unavailable else "tracking_gap"
        else:
            try:
                pose, issue = _measure(landmarks, world, aspect)
            except (AttributeError, IndexError, KeyError, TypeError, ValueError, OverflowError):
                pose, issue = None, "unreliable"

        prev = self.previous
        if (
            pose
            and prev
            and (
                pose.mode != prev.mode
                or abs(aspect / self.aspect - 1) > 0.04
                or not 0.70 < pose.scale / prev.scale < 1.4
                or math.dist(pose.center, prev.center) > prev.scale * 0.45
            )
        ):
            gap = True
        elif pose and prev and math.dist(pose.center, prev.center) > prev.scale * 0.25:
            # A single abrupt displacement must be confirmed by the next
            # observation. Do not move the reference point on an outlier.
            pose, issue = None, "view"
        if gap:
            self._reject("tracking_gap", result)
            self.previous = self.last_valid = None
        if issue:
            # Ignore a single uncertain view during motion. Never use it as
            # evidence of a rack, a peak or a return. Loss of an arm cancels.
            if issue != "view" or self.last_valid is None or t - self.last_valid > 210:
                self._reject(issue, result)
                self.previous = self.last_valid = None
            self.rack_since = None
            self.return_since = None
            if not self.peak:
                self.top_since = None
            result["feedback"] = CUES[issue]

        angles = tuple(round(v, 1) for v in pose.angles) if pose else (None, None)
        sync = bool(
            pose
            and abs(pose.wrists[0] - pose.wrists[1]) <= 0.25
            and abs(pose.elbows[0] - pose.elbows[1]) <= 0.27
        )
        result.update(
            pose_detected=bool(landmarks) and not held and not unavailable,
            tracking_issue=issue,
            measurement_mode=pose.mode if pose else None,
            low_visibility=issue in ("low_visibility", "no_pose", "tracking_gap"),
            position_ok=bool(pose),
            position_message=CUES.get(issue),
            framing_ok=issue not in ("cropped", "no_pose", "frame_unavailable"),
            framing_message=CUES.get(issue) if issue in ("cropped", "no_pose") else None,
            left_elbow_angle=angles[0],
            right_elbow_angle=angles[1],
            angle=round(sum(angles) / 2, 1) if pose else None,
            elbow_gap_ratio=round(pose.elbow_gap, 3) if pose else None,
            wrist_gap_ratio=round(pose.wrist_gap, 3) if pose else None,
            arms_in_sync=sync,
            wrist_overhead_ok=bool(pose and pose.overhead),
            top_reached=bool(pose and pose.top),
            bottom_reached=bool(pose and pose.rack),
        )
        result["hand_direction_hint"] = pose.hand_direction if pose else None
        result["lower_body_visible"] = bool(pose and pose.stance)
        result["lower_body_assessed"] = bool(
            pose and pose.stance and self.start and self.start.standing_baseline
        )
        if pose and not self.complete:
            self._advance(pose, t, result)
            self.previous, self.last_valid, self.aspect = pose, t, aspect
        if not result["posture_issues"]:
            result["posture_issues"] = sorted(self.issues)
        alignment = issue or next(iter(result["posture_issues"]), None)
        result.update(
            alignment_ok=not alignment and sync,
            alignment_issue=CUES.get(alignment) if alignment else (None if sync else CUES["asymmetry"]),
        )
        if self.complete:
            result["feedback"] = "Set complete."
        result.update(
            stage="up" if self.peak else "down",
            ready=bool(pose and self.start),
            phase="complete" if self.complete else self.phase,
            torso_stable_ok=issue != "lean" and "sway" not in result["posture_issues"],
            rack_confirmed=bool(self.start and pose),
            rep_count=self.rep_count,
            good_reps=self.good_reps,
            flawed_reps=self.flawed_reps,
            rejected_reps=self.rejected_reps,
            session_complete=self.complete,
        )
        return result


class _Capture:
    """Retain the world data from the same inference without changing PoseEngine."""

    def __init__(self, model):
        self.model = model
        self.world = None

    def detect_for_video(self, image, timestamp_ms):
        result = self.model.detect_for_video(image, timestamp_ms)
        poses = getattr(result, "pose_world_landmarks", None)
        self.world = poses[0] if poses else None
        return result

    def close(self):
        self.model.close()


class ArnoldPressSession:
    def __init__(self, target_reps: int | None = None, target_sets: int = 1, set_number: int = 1):
        self.engine = PoseEngine()
        self.capture = _Capture(self.engine.landmarker)
        self.engine.landmarker = self.capture
        self.analyzer = ArnoldPressAnalyzer(target_reps)
        self.target_sets = max(1, target_sets)
        self.set_number = max(1, min(set_number, self.target_sets))

    def detect(self, frame, timestamp_ms: int):
        missing = frame is None or not getattr(frame, "size", 0)
        self.capture.world = None
        points = None if missing else self.engine.detect(frame, timestamp_ms)
        held = self.engine.last_frame_was_held
        result = self.analyzer.update(
            points,
            timestamp_ms,
            world=self.capture.world,
            aspect=1.0 if missing else frame.shape[1] / frame.shape[0],
            held=held,
            unavailable=missing,
        )
        overlay = PoseEngine.landmarks_to_json(points) if points and not held else []
        if any(v is not None and not math.isfinite(v) for p in overlay for v in p.values()):
            overlay = []
        result.update(
            landmarks=overlay,
            set_number=self.set_number,
            target_sets=self.target_sets,
            exercise_complete=result["session_complete"] and self.set_number >= self.target_sets,
        )
        return result

    def close(self):
        self.engine.close()
