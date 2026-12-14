"""Bilateral lateral raise analysis with an optional MediaPipe world-landmark input."""

import math
from collections import deque
from dataclasses import dataclass, field
from statistics import median
from typing import Any, Optional

from src.engines.poseEngine import (
    LEFT_ANKLE, LEFT_ELBOW, LEFT_HIP, LEFT_KNEE, LEFT_SHOULDER, LEFT_WRIST, NOSE,
    RIGHT_ANKLE, RIGHT_ELBOW, RIGHT_HIP, RIGHT_KNEE, RIGHT_SHOULDER, RIGHT_WRIST,
    PoseEngine,
)

Vector = tuple[float, float, float]
LEFT = (LEFT_SHOULDER, LEFT_ELBOW, LEFT_WRIST)
RIGHT = (RIGHT_SHOULDER, RIGHT_ELBOW, RIGHT_WRIST)
TORSO = (LEFT_SHOULDER, RIGHT_SHOULDER, LEFT_HIP, RIGHT_HIP)
REQUIRED = (*LEFT, *RIGHT, LEFT_HIP, RIGHT_HIP)
LEGS = ((LEFT_HIP, LEFT_KNEE, LEFT_ANKLE), (RIGHT_HIP, RIGHT_KNEE, RIGHT_ANKLE))
LOWER_BODY = (LEFT_KNEE, LEFT_ANKLE, RIGHT_KNEE, RIGHT_ANKLE)
IMAGE_UP = (0., -1., 0.)


@dataclass(frozen=True)
class LateralRaiseConfig:
    """Initial tuning values. Angles are in degrees and durations in seconds."""

    min_confidence: float = 0.55
    frame_margin: float = 0.025
    min_torso_height: float = 0.10
    max_torso_height: float = 0.62
    min_projected_shoulder_ratio: float = 0.42  # Shoulder width / torso length.
    min_projected_upper_arm_ratio: float = 0.60  # Fraction of the neutral arm-to-torso ratio.
    max_camera_roll: float = 19.0
    max_camera_yaw: float = 40.0
    max_neutral_torso_lean: float = 28.0
    min_standing_knee_angle: float = 140.0
    min_thigh_down_component: float = 0.68
    stance_knee_change: float = 24.0
    stance_ankle_shift: float = 0.22  # In initial projected torso lengths.
    stance_coverage: float = 0.8  # Fraction of observed working range.
    calibration_seconds: float = 0.20  # Consistent neutral observations over this interval.
    calibration_angle_span: float = 8.0
    calibration_position_span: float = 0.025  # Fraction of frame height.
    baseline_shift: float = 0.14  # Fraction of frame height.
    rest_angle: float = 24.0
    start_angle: float = 31.0
    onset_delta: float = 7.0  # Departure from calibrated rest before confirming a rep.
    min_peak: float = 79.0
    high_angle: float = 105.0
    work_angle: float = 48.0
    direction_hysteresis: float = 8.0
    min_peak_seconds: float = 0.075
    bottom_seconds: float = 0.09
    max_frame_gap: float = 0.24
    max_aspect_change: float = 0.03  # Ignore small encoder rounding differences.
    max_frame_hip_shift: float = 0.45  # Torso lengths between adjacent samples.
    min_arm_plane_jump: float = 55.0  # Degrees between elevated observations.
    max_arm_plane_rate: float = 430.0  # Degrees per second for that jump.
    smoothing_seconds: float = 0.065
    max_attempt_seconds: float = 30.0  # Abandon long pauses, including incomplete lowering.
    fault_seconds: float = 0.12
    wrong_plane_seconds: float = 0.20
    plane_tolerance: float = 42.0
    wrong_plane_angle: float = 60.0
    min_lateral_component: float = 0.50  # Outward / upper-arm length at elevation.
    elbow_min: float = 127.0
    elbow_change: float = 36.0
    torso_deviation: float = 14.0
    torso_rotation: float = 24.0
    hip_shift: float = 0.22  # Projected torso lengths from the neutral starting point.
    arm_gap: float = 19.0
    shrug_ratio: float = 0.15  # Nose-to-shoulder gap change / torso length.
    fast_raise: float = 0.55
    fast_lower: float = 0.50
    max_motion_speed: float = 260.0  # Degrees per second after smoothing.
    max_motion_acceleration: float = 1800.0  # Degrees per second squared after smoothing.
    feedback_hold: float = 0.35


def sub(a: Vector, b: Vector) -> Vector:
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def dot(a: Vector, b: Vector) -> float:
    return a[0]*b[0] + a[1]*b[1] + a[2]*b[2]


def scale(v: Vector, ratio: float) -> Vector:
    return (v[0]*ratio, v[1]*ratio, v[2]*ratio)


def midpoint(a: Vector, b: Vector) -> Vector:
    return ((a[0]+b[0])/2, (a[1]+b[1])/2, (a[2]+b[2])/2)


def cross(a: Vector, b: Vector) -> Vector:
    return (a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0])


def norm(v: Vector) -> float:
    return math.hypot(*v)


def unit(v: Vector) -> Optional[Vector]:
    length = norm(v)
    return scale(v, 1/length) if length > 1e-6 else None


def angle(a: Vector, b: Vector) -> float:
    return math.degrees(math.atan2(norm(cross(a, b)), dot(a, b)))


def confidence(point) -> float:
    has_field = getattr(point, "HasField", None)
    values = [
        value for name in ("visibility", "presence")
        if (value := getattr(point, name, None)) is not None
        and (has_field is None or has_field(name))
    ]
    return min(values) if values and all(math.isfinite(v) and 0 <= v <= 1 for v in values) else 0.


def read_point(landmarks, index: int, dimensions: int, aspect: float):
    if landmarks is None or index >= len(landmarks):
        return None, 0.0
    point = landmarks[index]
    xyz = (getattr(point, "x", None), getattr(point, "y", None),
           getattr(point, "z", None) if dimensions == 3 else 0.)
    if any(value is None or not math.isfinite(value) for value in xyz):
        return None, 0.0
    return (xyz[0] * aspect, xyz[1], xyz[2]), confidence(point)


def signed_angle(a: float, b: float) -> float:
    return math.degrees(math.atan2(a, b))


@dataclass(frozen=True)
class Arm:
    elevation: float
    abduction: float
    flexion: Optional[float]
    plane: Optional[float]
    outward: float
    elbow: float
    projected_upper_length: float


@dataclass(frozen=True)
class Stance:
    knees: tuple[float, float]
    thigh_down: tuple[float, float]
    ankles: tuple[Vector, Vector]


def measure_stance(points, image) -> Optional[Stance]:
    if any(points.get(i) is None or image.get(i) is None for i in LOWER_BODY):
        return None
    knees, thighs = [], []
    for hip, knee, ankle in LEGS:
        thigh = unit(sub(points[knee], points[hip]))
        shin = unit(sub(points[ankle], points[knee]))
        if thigh is None or shin is None:
            return None
        knees.append(angle(scale(thigh, -1), shin))
        thighs.append(-dot(thigh, IMAGE_UP))
    return Stance(tuple(knees), tuple(thighs), (image[LEFT_ANKLE], image[RIGHT_ANKLE]))


@dataclass(frozen=True)
class Measurement:
    left: Arm
    right: Arm
    up: Vector
    across: Vector
    hip: Vector
    torso: float
    shrug: Optional[float]
    mode: str
    stance: Optional[Stance]

    @property
    def bilateral(self) -> float:
        return min(self.left.elevation, self.right.elevation)

    @property
    def highest(self) -> float:
        return max(self.left.elevation, self.right.elevation)


def measure(points, image, mode, mirrored=False) -> Optional[Measurement]:
    shoulders = midpoint(points[LEFT_SHOULDER], points[RIGHT_SHOULDER])
    hips = midpoint(points[LEFT_HIP], points[RIGHT_HIP])
    up = unit(sub(shoulders, hips))
    shoulder_axis = sub(points[LEFT_SHOULDER], points[RIGHT_SHOULDER])
    if up is None:
        return None
    across = unit(sub(shoulder_axis, scale(up, dot(shoulder_axis, up))))
    if across is None:
        return None
    forward = scale(cross(up, across), 1.0 if mirrored else -1.0)
    arms = []
    for (shoulder, elbow, wrist), sign in ((LEFT, 1), (RIGHT, -1)):
        upper = unit(sub(points[elbow], points[shoulder]))
        fore = unit(sub(points[wrist], points[elbow]))
        if upper is None or fore is None:
            return None
        outward = sign * dot(upper, across)
        depth = dot(upper, forward)
        down = -dot(upper, up)
        elevation = angle(upper, scale(up, -1))
        arms.append(Arm(
            elevation, signed_angle(outward, down),
            signed_angle(depth, down) if mode == "world_3d" else None,
            signed_angle(depth, outward) if mode == "world_3d" else None,
            outward, angle(scale(upper, -1), fore),
            norm(sub(image[elbow], image[shoulder])),
        ))
    image_hip = midpoint(image[LEFT_HIP], image[RIGHT_HIP])
    image_shoulder = midpoint(image[LEFT_SHOULDER], image[RIGHT_SHOULDER])
    torso = norm(sub(image_shoulder, image_hip))
    nose = image.get(NOSE)
    shrug = None
    if nose is not None and torso > 1e-6:
        image_up = scale(sub(image_shoulder, image_hip), 1/torso)
        shrug = dot(sub(nose, image_shoulder), image_up) / torso
    return Measurement(*arms, up, across, image_hip, torso, shrug, mode,
                       measure_stance(points, image))


@dataclass
class Evidence:
    streak: float = 0.0
    total: float = 0.0
    peak: float = 0.0
    run_peak: float = 0.
    active: bool = False

    def observe(self, severity: float, dt: float, persistence: float) -> None:
        if severity <= 0:
            self.streak = self.run_peak = 0.
            self.active = False
            return
        if not self.active:
            self.active = True
            self.run_peak = severity
            return
        previous = self.streak
        self.streak += dt
        self.run_peak = max(self.run_peak, severity)
        if self.streak >= persistence:
            self.total += dt if previous >= persistence else self.streak
            self.peak = max(self.peak, self.run_peak)


@dataclass
class Attempt:
    start: float
    rest: Optional[float]
    hip: Vector
    torso: float
    mode: str
    peak: float = 0.
    bilateral_peak: float = 0.
    peak_at: Optional[float] = None
    top_since: Optional[float] = None
    reached_top: bool = False
    lower_at: Optional[float] = None
    lowest_since_descent: Optional[float] = None
    bottom_at: Optional[float] = None
    peak_speed: float = 0.
    peak_acceleration: float = 0.
    work_time: float = 0.
    timing_interval: float = 0.
    stance_time: float = 0.
    elbow_min: float = 180.
    elbow_max: float = 0.
    faults: dict[str, Evidence] = field(default_factory=dict)


# Weight caps group correlated observations. Extra candidate rules do not
# independently reduce a score for the same underlying movement deviation.
FAULTS = {
    "raised_above_shoulder": ("range", 25, "Stop around shoulder height."),
    "poor_posture": ("posture", 15, "Keep your torso steady."),
    "unstable_stance": ("posture", 15, "Keep your feet planted and avoid dipping your knees."),
    "shrugging": ("posture", 15, "Keep your shoulders relaxed."),
    "elbows_too_bent": ("elbow", 10, "Keep a slight bend in your elbows."),
    "changing_elbow_angle": ("elbow", 10, "Keep your elbow bend consistent."),
    "asymmetric_raise": ("symmetry", 10, "Raise both arms evenly."),
    "off_plane": ("plane", 20, "Lift your arms out to the sides."),
    "fast_raising": ("control", 15, "Raise your arms with control."),
    "fast_lowering": ("control", 15, "Lower your arms with control."),
    "abrupt_movement": ("control", 15, "Keep the movement smooth."),
}


class LateralRaiseAnalyzer:
    def __init__(self, target_reps: Optional[int] = None, *,
                 config: Optional[LateralRaiseConfig] = None):
        self.config = config or LateralRaiseConfig()
        self.target_reps = target_reps
        self.rep_count = self.good_reps = self.flawed_reps = self.rejected_reps = 0
        self.partial_rep_count = 0
        self.outcome_counts = dict.fromkeys(
            ("GOOD", "FLAWED", "PARTIAL", "WRONG_EXERCISE", "INVALID_TRACKING", "INTERRUPTED"), 0
        )
        self.stage = "down"
        self.phase = "WAITING_FOR_POSE"
        self.calibrated = False
        self.form_scores = deque(maxlen=10)
        self.completed_at = deque(maxlen=6)
        self.last_timestamp_ms = self.started_ms = None
        self.last_pose_time = self.neutral_since = self.last_bottom = None
        self.last_measurement = self.onset = None
        self.calibration = deque(maxlen=120)
        self.baseline = None
        self.base_shrug = None
        self.attempt = None
        self.filtered = None
        self.velocity = self.last_acceleration = 0.
        self.feedback = None
        self.feedback_at = 0.
        self.last_pose_detected = False
        self.frame_aspect = None

    def _is_complete(self) -> bool:
        return self.target_reps is not None and self.rep_count >= self.target_reps

    def _summary(self):
        rpm = None
        if len(self.completed_at) >= 2:
            rpm = 60 * (len(self.completed_at)-1) / (self.completed_at[-1]-self.completed_at[0])
        return dict(
            stage=self.stage, phase=self.phase, rep_count=self.rep_count,
            good_reps=self.good_reps, flawed_reps=self.flawed_reps,
            rejected_reps=self.rejected_reps, partial_rep_count=self.partial_rep_count,
            target_reps=self.target_reps, session_complete=self._is_complete(),
            calibrated=self.calibrated, ready=self.phase in ("READY", "RAISING", "PEAK", "LOWERING"),
            avg_form_score=round(sum(self.form_scores)/len(self.form_scores), 1) if self.form_scores else None,
            reps_per_minute=round(rpm, 1) if rpm is not None else None,
            pace_classification=None if rpm is None else "slow" if rpm < 15 else "fast" if rpm > 55 else "steady",
            outcome_counts=self.outcome_counts.copy(),
        )

    def _response(self) -> dict[str, Any]:
        elapsed = (self.last_timestamp_ms - self.started_ms)/1000 if self.started_ms is not None else 0.
        return dict(
            pose_detected=False, left_abduction_angle=None, right_abduction_angle=None,
            angle=None, lift=None, smoothed_lift=None, rep_completed=False,
            rep_duration=None, rep_classification=None, rep_form_quality=None,
            posture_ok=True, posture_issues=[], posture_messages=[], framing_ok=True,
            framing_message=None, form_score=None, feedback=None, low_visibility=False,
            elapsed_time=round(elapsed, 2), attempt_outcome=None, attempt_metrics=None,
            tracking_confidence=None, left_arm_confidence=None, right_arm_confidence=None,
            torso_confidence=None, tracking_issue=None, measurement_mode=None,
            left_elbow_angle=None, right_elbow_angle=None, left_flexion_angle=None,
            right_flexion_angle=None, left_movement_plane=None, right_movement_plane=None,
            angle_velocity=None, angle_acceleration=None, smoothed_angle=None,
            lower_body_visible=False, lower_body_assessed=False,
            rep_lower_body_assessed=None, left_knee_angle=None, right_knee_angle=None,
            **self._summary(),
        )

    def _end(self, outcome, response):
        attempt = self.attempt
        self.outcome_counts[outcome] += 1
        response["attempt_outcome"] = outcome
        if outcome == "PARTIAL":
            self.partial_rep_count += 1
        elif outcome not in ("GOOD", "FLAWED"):
            self.rejected_reps += 1
        self.attempt = None
        self.stage = "down"
        return attempt

    def _tracking_problem(self, response, reason, message):
        if self.attempt is not None:
            self._end("INVALID_TRACKING", response)
        self.phase = "TRACKING_LOST" if self.calibrated else (
            "WAITING_FOR_POSE" if reason == "no_pose" else "VALIDATING_POSITION"
        )
        self.filtered = self.neutral_since = self.last_pose_time = self.last_bottom = None
        self.last_measurement = self.onset = None
        self.calibration.clear()
        self.velocity = self.last_acceleration = 0.
        self.feedback = None
        response.update(feedback=message, tracking_issue=reason)
        response.update(self._summary())
        return response

    def _sample(self, landmarks, world, aspect, mirrored, response):
        c = self.config
        image = {}
        scores = {}
        for i in (*REQUIRED, *LOWER_BODY, NOSE):
            image[i], scores[i] = read_point(landmarks, i, 2, aspect)
        left, right = (min(scores[i] for i in arm) for arm in (LEFT, RIGHT))
        torso = min(scores[i] for i in TORSO)
        response.update(
            tracking_confidence=round(min(left, right, torso), 3),
            left_arm_confidence=round(left, 3), right_arm_confidence=round(right, 3),
            torso_confidence=round(torso, 3),
            pose_detected=sum(scores[i] >= c.min_confidence for i in TORSO) >= 3,
        )
        if not response["pose_detected"]:
            return None, "no_pose", "Step into frame with both arms visible."
        if min(left, right, torso) < c.min_confidence:
            response["low_visibility"] = True
            return None, "low_visibility", "Keep both arms, shoulders and hips visible."
        if scores[NOSE] < c.min_confidence:
            image[NOSE] = None
        for i in LOWER_BODY:
            point = image[i]
            if (point is None or scores[i] < c.min_confidence
                    or not (c.frame_margin <= point[0]/aspect <= 1-c.frame_margin
                            and c.frame_margin <= point[1] <= 1-c.frame_margin)):
                image[i] = None
        response["lower_body_visible"] = all(image[i] is not None for i in LOWER_BODY)
        shoulder = midpoint(image[LEFT_SHOULDER], image[RIGHT_SHOULDER])
        hip = midpoint(image[LEFT_HIP], image[RIGHT_HIP])
        span = norm(sub(shoulder, hip))
        if any(not (c.frame_margin <= image[i][0]/aspect <= 1-c.frame_margin and
                    c.frame_margin <= image[i][1] <= 1-c.frame_margin) for i in REQUIRED):
            return None, "framing", "Step back and keep both arms and hips inside the frame."
        if span < c.min_torso_height:
            return None, "framing", "Move closer so your joints are visible."
        if span > c.max_torso_height:
            return None, "framing", "Step back so your arms fit in frame."
        axis = sub(image[LEFT_SHOULDER], image[RIGHT_SHOULDER])
        if abs(axis[0]) / span < c.min_projected_shoulder_ratio:
            return None, "view", "Face the camera with both shoulders visible."
        if self.baseline is None and abs(signed_angle(axis[1], abs(axis[0]))) > c.max_camera_roll:
            return None, "view", "Level the camera before starting."
        if world is not None:
            candidate = {}
            for i in REQUIRED:
                point, quality = read_point(world, i, 3, 1.)
                if point is None or quality < c.min_confidence:
                    break
                candidate[i] = point
            if len(candidate) == len(REQUIRED):
                axis_3d = sub(candidate[LEFT_SHOULDER], candidate[RIGHT_SHOULDER])
                if abs(signed_angle(axis_3d[2], abs(axis_3d[0]))) > c.max_camera_yaw:
                    return None, "view", "Face the camera with both shoulders visible."
                for i in LOWER_BODY:
                    point, quality = read_point(world, i, 3, 1.)
                    if quality >= c.min_confidence:
                        candidate[i] = point
                sample = measure(candidate, image, "world_3d", mirrored)
                if sample is not None:
                    return sample, None, None
        sample = measure(image, image, "projected_2d")
        return (sample, None, None) if sample else (
            None, "geometry", "Hold still so the camera can track your joints."
        )

    def _arm_plane_jumped(self, before, after, dt):
        c = self.config
        if before is None or dt <= 0:
            return False
        threshold = max(c.min_arm_plane_jump, c.max_arm_plane_rate * dt)
        for old, new in ((before.left, after.left), (before.right, after.right)):
            if (min(old.elevation, new.elevation) >= c.work_angle
                    and old.plane is not None and new.plane is not None
                    and abs(math.remainder(new.plane - old.plane, 360)) > threshold):
                return True
        return False

    def _neutral_posture_ok(self, m):
        c = self.config
        if angle(m.up, IMAGE_UP) > c.max_neutral_torso_lean:
            return False
        return m.stance is None or (
            min(m.stance.knees) >= c.min_standing_knee_angle
            and min(m.stance.thigh_down) >= c.min_thigh_down_component
        )

    def _calibrate(self, t, m, dt):
        c = self.config
        if self.calibrated and m.highest <= c.rest_angle:
            stance_became_visible = self.baseline.stance is None and m.stance is not None
            if (self.baseline.mode != m.mode or stance_became_visible
                    or norm(sub(self.baseline.hip, m.hip)) > c.baseline_shift):
                self.calibrated = False
                self.neutral_since = self.onset = None
                self.calibration.clear()
        if self.calibrated:
            return
        self.phase = "CALIBRATING"
        if m.highest > c.rest_angle or not self._neutral_posture_ok(m):
            self.calibration.clear()
            return
        if self.calibration:
            first = self.calibration[0][1]
            if abs(first.highest-m.highest) > c.calibration_angle_span or (
                norm(sub(first.hip, m.hip)) > c.calibration_position_span
            ) or first.mode != m.mode or (first.stance is None) != (m.stance is None) or dt == 0:
                self.calibration.clear()
        self.calibration.append((t, m))
        if len(self.calibration) < 2 or t - self.calibration[0][0] < c.calibration_seconds:
            return
        middle = sorted((sample for _, sample in self.calibration), key=lambda sample: sample.highest)
        self.baseline = middle[len(middle)//2]
        gaps = [sample.shrug for sample in middle if sample.shrug is not None]
        self.base_shrug = median(gaps) if gaps else None
        self.calibrated = True
        self.phase = "READY"
        self.neutral_since = self.last_bottom = t
        self.onset = None
        self.calibration.clear()

    def _projected_arm_shortened(self, measurement):
        baseline = self.baseline
        c = self.config
        return any(
            arm.elevation >= c.work_angle
            and arm.projected_upper_length * baseline.torso
            < reference.projected_upper_length * measurement.torso * c.min_projected_upper_arm_ratio
            for arm, reference in ((measurement.left, baseline.left), (measurement.right, baseline.right))
        )

    def _evidence(self, a, m, dt, raise_speed, acceleration):
        c = self.config
        active = m.highest >= c.work_angle
        a.work_time += dt if active else 0.
        a.elbow_min = min(a.elbow_min, m.left.elbow, m.right.elbow) if active else a.elbow_min
        a.elbow_max = max(a.elbow_max, m.left.elbow, m.right.elbow) if active else a.elbow_max
        elevated = [arm for arm in (m.left, m.right) if arm.elevation >= c.work_angle]
        off_plane = max((abs(arm.plane) for arm in elevated if arm.plane is not None), default=0.)
        torso_deviation = angle(self.baseline.up, m.up)
        rotation = angle(self.baseline.across, m.across) if m.mode == "world_3d" else 0.
        hip_shift = norm(sub(a.hip, m.hip)) / max(a.torso, 1e-6)
        shrug = self.base_shrug-m.shrug if self.base_shrug is not None and m.shrug is not None else 0.
        arm_gap = abs(m.left.elevation-m.right.elevation)
        neutral_gap = abs(self.baseline.left.elevation-self.baseline.right.elevation)
        bend = min((arm.elbow for arm in elevated), default=180.)
        stance_severity = 0.
        baseline_stance = self.baseline.stance
        if active and baseline_stance is not None and m.stance is not None:
            a.stance_time += dt
            bend_change = max(old-new for old, new in zip(baseline_stance.knees, m.stance.knees))
            foot_shift = max(norm(sub(old, new)) for old, new in
                             zip(baseline_stance.ankles, m.stance.ankles)) / max(a.torso, 1e-6)
            stance_severity = max((bend_change-c.stance_knee_change)/32,
                                  (foot_shift-c.stance_ankle_shift)/0.32)
        values = {
            "unstable_stance": stance_severity,
            "raised_above_shoulder": (m.highest-c.high_angle)/22,
            "poor_posture": max((torso_deviation-c.torso_deviation)/20,
                                (rotation-c.torso_rotation)/35, (hip_shift-c.hip_shift)/0.35),
            "shrugging": (shrug-c.shrug_ratio)/0.3,
            "elbows_too_bent": (c.elbow_min-bend)/60,
            "changing_elbow_angle": (a.elbow_max-a.elbow_min-c.elbow_change)/65,
            "asymmetric_raise": (arm_gap-neutral_gap-c.arm_gap)/45,
            "off_plane": (off_plane-c.plane_tolerance)/45,
            "abrupt_movement": max((abs(raise_speed)-c.max_motion_speed)/180,
                                   (abs(acceleration)-c.max_motion_acceleration)/2200),
        }
        for key, value in values.items():
            a.faults.setdefault(key, Evidence()).observe(value if active else 0., dt, c.fault_seconds)
        pathway = [arm for arm in elevated if arm.elevation <= 135]
        unrealistic_plane = any(
            arm.outward < c.min_lateral_component
            or (arm.plane is not None and abs(arm.plane) > c.wrong_plane_angle)
            for arm in pathway
        )
        for key, condition in (("wrong_plane", unrealistic_plane), ("row_or_press", bend < 100)):
            a.faults.setdefault(key, Evidence()).observe(
                float(active and condition), dt, c.wrong_plane_seconds
            )

    def _finish(self, t, response):
        c = self.config
        a = self.attempt
        bottom = a.bottom_at
        raised = a.peak_at-a.start
        lowered = bottom-a.lower_at if a.lower_at is not None else None
        hold = max(0., a.lower_at-a.peak_at) if a.lower_at is not None else None
        response["rep_lower_body_assessed"] = a.work_time > 0 and a.stance_time >= c.stance_coverage*a.work_time
        response["attempt_metrics"] = dict(
            start_s=round(a.start, 3), end_s=round(bottom, 3),
            range_of_motion_deg=round(a.peak, 1), bilateral_peak_deg=round(a.bilateral_peak, 1),
            raise_seconds=round(raised, 3), peak_hold_seconds=round(hold, 3) if hold is not None else None,
            lower_seconds=round(lowered, 3) if lowered is not None else None,
            rest_seconds=round(a.rest, 3) if a.rest is not None else None,
            peak_speed_deg_s=round(a.peak_speed, 1),
            peak_acceleration_deg_s2=round(a.peak_acceleration, 1),
        )
        motion_reference = max(c.wrong_plane_seconds, a.work_time * 0.45)
        if any(a.faults.get(key, Evidence()).total >= motion_reference
               for key in ("wrong_plane", "row_or_press")):
            self._end("WRONG_EXERCISE", response)
            return "Lift your arms outward with a slight bend in your elbows."
        if not a.reached_top:
            self._end("PARTIAL", response)
            return "Raise both arms slightly higher before lowering."
        penalties = {}
        issues = {}
        for key, (group, weight, message) in FAULTS.items():
            fault = a.faults.get(key)
            if fault is not None and fault.total:
                impact = min(1., 0.25 + fault.peak * 0.45 + fault.total / max(a.work_time, 0.1) * 0.35)
                issues[key] = message
                penalties[group] = max(penalties.get(group, 0.), weight*impact)
        for duration, minimum, key in ((raised, c.fast_raise, "fast_raising"),
                                       (lowered, c.fast_lower, "fast_lowering")):
            # Threshold crossings are sampled, so a duration within one
            # camera frame of the limit is ambiguous.
            if duration is not None and duration + a.timing_interval < minimum:
                issues[key] = FAULTS[key][2]
                penalties["control"] = max(penalties.get("control", 0.), 15*(1-duration/minimum))
        score = round(max(0., 100-sum(penalties.values())))
        self._end("FLAWED" if issues else "GOOD", response)
        self.rep_count += 1
        self.flawed_reps += bool(issues)
        self.good_reps += not issues
        self.completed_at.append(t)
        # A projected view cannot cover the movement-plane portion of the score.
        full_score = score if a.mode == "world_3d" else None
        if full_score is not None:
            self.form_scores.append(full_score)
        duration = bottom-a.start
        tempo = "fast" if duration < 1.3 else "good" if duration <= 5 else "slow" if duration <= 9 else "too_slow"
        response.update(
            rep_completed=True, rep_duration=round(duration, 2), rep_classification=tempo,
            rep_form_quality="needs_improvement" if issues else "good", form_score=full_score,
            posture_ok=not issues, posture_issues=list(issues), posture_messages=list(issues.values()),
        )
        return next(iter(issues.values()), "Rep counted.")

    def _advance(self, t, dt, m, response):
        c = self.config
        left, right, velocity, acceleration = self._filter(m, dt)
        high, both = max(left, right), min(left, right)
        resting = m.highest <= c.rest_angle and high <= c.rest_angle
        if resting and self.neutral_since is None:
            self.neutral_since = t
        elif not resting and self.phase != "READY":
            self.neutral_since = None
        if self.attempt is None:
            if resting and not self._neutral_posture_ok(m):
                self.phase, self.neutral_since, self.onset = "VALIDATING_POSITION", None, None
                return "Stand upright with your feet planted before starting."
            if self.phase != "READY" and resting and t-self.neutral_since >= c.bottom_seconds:
                self.phase = "READY"
                self.last_bottom = t
            if self.phase == "READY" and self.neutral_since is not None:
                onset_angle = min(c.start_angle, self.baseline.highest+c.onset_delta)
                if high < onset_angle:
                    self.onset = None
                elif velocity > 0 and self.onset is None:
                    self.onset = t
            if self.onset is not None and high >= c.start_angle and velocity > 0:
                rest = self.onset-self.last_bottom if self.last_bottom is not None else None
                self.attempt = Attempt(self.onset, rest, self.baseline.hip, m.torso, m.mode)
                self.phase, self.stage = "RAISING", "up"
                self.neutral_since = self.onset = None
            else:
                return "Raise both arms out to shoulder height." if self.phase == "READY" else (
                    "Lower both arms to the starting position."
                )
        a = self.attempt
        if t-a.start >= c.max_attempt_seconds:
            self._end("INTERRUPTED", response)
            self.phase, self.neutral_since = "VALIDATING_POSITION", None
            return "Return to the starting position after the pause."
        if high > a.peak:
            a.peak = high
            if not a.reached_top:
                a.peak_at = t
        a.bilateral_peak = max(a.bilateral_peak, both)
        a.peak_speed = max(a.peak_speed, abs(velocity))
        a.peak_acceleration = max(a.peak_acceleration, abs(acceleration))
        if m.mode == "projected_2d":
            evidence = a.faults.setdefault("foreshortened_arm", Evidence())
            evidence.observe(float(self._projected_arm_shortened(m)), dt, c.fault_seconds)
            if evidence.streak >= c.fault_seconds:
                return self._tracking_problem(
                    response, "foreshortened_arm", "Face the camera and raise your arms out to the sides."
                )
        self._evidence(a, m, dt, velocity, acceleration)
        a.timing_interval = max(a.timing_interval, dt)
        if not a.reached_top and a.lower_at is None:
            if m.bilateral >= c.min_peak:
                if a.top_since is None:
                    a.top_since = t
                elif t - a.top_since >= c.min_peak_seconds:
                    a.peak_at = a.top_since
                    a.reached_top = True
                    self.phase = "PEAK"
            else:
                a.top_since = None
        if a.peak-high >= c.direction_hysteresis and velocity < 0 and a.lower_at is None:
            a.lower_at = t
            a.lowest_since_descent = high
            self.phase = "LOWERING"
        if self.phase == "LOWERING":
            a.lowest_since_descent = min(high, a.lowest_since_descent)
        if (self.phase == "LOWERING" and high >= c.work_angle
                and high - a.lowest_since_descent >= c.direction_hysteresis):
            self._end("PARTIAL", response)
            self.phase, self.neutral_since = "VALIDATING_POSITION", None
            return "Lower both arms fully before starting the next rep."
        if resting:
            if a.bottom_at is None:
                a.bottom_at = t
            if t-a.bottom_at >= c.bottom_seconds:
                message = self._finish(t, response)
                self.last_bottom = a.bottom_at
                self.phase = "SESSION_COMPLETE" if self._is_complete() else "READY"
                return message
        else:
            a.bottom_at = None
        for key, message in (("wrong_plane", "Lift your arms out to the sides."),
                             ("row_or_press", "Keep a slight bend in your elbows.")):
            if a.faults[key].streak >= c.wrong_plane_seconds:
                return message
        for key, (_, _, message) in FAULTS.items():
            fault = a.faults.get(key)
            if fault is not None and fault.streak >= c.fault_seconds:
                return message
        return {
            "RAISING": "Raise both arms out to shoulder height.",
            "PEAK": "Lower both arms with control.",
            "LOWERING": "Return to the starting position.",
        }[self.phase]

    def _filter(self, m, dt):
        alpha = -math.expm1(-dt / self.config.smoothing_seconds) if dt else 1.
        raw = (m.left.elevation, m.right.elevation)
        previous = self.filtered or raw
        self.filtered = tuple(old+alpha*(value-old) for old, value in zip(previous, raw))
        velocity = (max(self.filtered)-max(previous))/dt if dt else 0.
        acceleration = (velocity-self.velocity)/dt if dt else 0.
        self.velocity = velocity
        self.last_acceleration = acceleration
        return (*self.filtered, velocity, acceleration)

    def accepts_timestamp(self, timestamp_ms) -> bool:
        return (
            isinstance(timestamp_ms, (int, float)) and math.isfinite(timestamp_ms)
            and timestamp_ms >= 0
            and (self.last_timestamp_ms is None or timestamp_ms > self.last_timestamp_ms)
        )

    def update(self, landmarks, timestamp_ms: int, *, world_landmarks=None,
               frame_size=None, mirrored: bool = False, held: bool = False) -> dict[str, Any]:
        response = self._response()
        if not self.accepts_timestamp(timestamp_ms):
            response.update(feedback=self.feedback, tracking_issue="stale_timestamp",
                            pose_detected=self.last_pose_detected)
            return response
        if self.started_ms is None:
            self.started_ms = timestamp_ms
        self.last_timestamp_ms = timestamp_ms
        response["elapsed_time"] = round((timestamp_ms-self.started_ms)/1000, 2)
        if self._is_complete():
            self.phase = "SESSION_COMPLETE"
            response.update(self._summary(), feedback="Target repetitions complete.",
                            pose_detected=self.last_pose_detected)
            return response
        if held:
            self.last_pose_detected = False
            response["low_visibility"] = True
            return self._tracking_problem(response, "held_frame", "Tracking lost. Keep both arms visible and lower them to restart.")
        if hasattr(landmarks, "pose_landmarks"):
            result = landmarks
            if len(result.pose_landmarks) > 1:
                return self._tracking_problem(response, "multiple_people", "Keep one person in frame.")
            landmarks = result.pose_landmarks[0] if result.pose_landmarks else None
            worlds = getattr(result, "pose_world_landmarks", None)
            world_landmarks = worlds[0] if worlds and world_landmarks is None else world_landmarks
        aspect = 1.
        if frame_size is not None:
            width, height = frame_size
            if not (math.isfinite(width) and math.isfinite(height) and width > 0 and height > 0):
                return self._tracking_problem(response, "frame_size", "Waiting for a valid camera frame.")
            aspect = width/height
            previous_aspect, self.frame_aspect = self.frame_aspect, aspect
            if (previous_aspect is not None and
                    abs(aspect / previous_aspect - 1) > self.config.max_aspect_change):
                self.baseline = None
                self.calibrated = False
                return self._tracking_problem(
                    response, "camera_change", "Camera framing changed. Lower both arms to restart."
                )
        m, reason, message = self._sample(landmarks, world_landmarks, aspect, mirrored, response)
        self.last_pose_detected = response["pose_detected"]
        if m is None:
            if reason in ("framing", "view"):
                response.update(framing_ok=False, framing_message=message)
            return self._tracking_problem(response, reason, message)
        t = timestamp_ms / 1000
        dt = t-self.last_pose_time if self.last_pose_time is not None else 0.
        if dt > self.config.max_frame_gap:
            return self._tracking_problem(response, "frame_gap", "Tracking lost. Lower both arms to restart.")
        if self.attempt is not None and m.mode != self.attempt.mode:
            return self._tracking_problem(response, "geometry_change", "Tracking changed. Lower both arms to restart.")
        if self.last_measurement is not None and (
            norm(sub(m.hip, self.last_measurement.hip)) >
            self.config.max_frame_hip_shift * self.last_measurement.torso
        ):
            return self._tracking_problem(response, "landmark_jump", "Hold still, then lower both arms to restart.")
        if self.attempt is not None and self._arm_plane_jumped(self.last_measurement, m, dt):
            return self._tracking_problem(
                response, "arm_tracking_jump", "Arm tracking became unreliable. Lower both arms to restart."
            )
        self.last_pose_time = t
        self.last_measurement = m
        if self.attempt is None:
            self._calibrate(t, m, dt)
        if not self.calibrated:
            message = "Lower both arms to your sides." if m.highest > self.config.rest_angle else (
                "Stand still with both arms at your sides."
            )
            if m.highest <= self.config.rest_angle and not self._neutral_posture_ok(m):
                message = "Stand upright with your feet planted before starting."
            self._filter(m, dt)
        elif m.mode != self.baseline.mode:
            return self._tracking_problem(response, "geometry_change", "Lower both arms to recalibrate.")
        else:
            message = self._advance(t, dt, m, response)
            if response["tracking_issue"] is not None:
                return response
        if (self.feedback is None or response["attempt_outcome"] is not None
                or t-self.feedback_at >= self.config.feedback_hold) and message != self.feedback:
            self.feedback, self.feedback_at = message, t
        raw = (m.left.elevation + m.right.elevation)/2
        smoothed = sum(self.filtered)/2

        def lift(value):
            span = self.config.min_peak-self.config.rest_angle
            return round(100 * min(1., max(0., (value-self.config.rest_angle)/span)), 1)

        def rounded(value):
            return round(value, 1) if value is not None else None

        response.update(
            self._summary(), measurement_mode=m.mode, feedback=self.feedback,
            left_abduction_angle=rounded(m.left.abduction),
            right_abduction_angle=rounded(m.right.abduction), angle=rounded(raw),
            smoothed_angle=rounded(smoothed), lift=lift(raw), smoothed_lift=lift(smoothed),
            left_elbow_angle=rounded(m.left.elbow), right_elbow_angle=rounded(m.right.elbow),
            left_flexion_angle=rounded(m.left.flexion), right_flexion_angle=rounded(m.right.flexion),
            left_movement_plane=rounded(m.left.plane), right_movement_plane=rounded(m.right.plane),
            angle_velocity=rounded(self.velocity),
            angle_acceleration=rounded(self.last_acceleration),
            lower_body_assessed=(self.calibrated and self.baseline.stance is not None
                                 and m.stance is not None),
            left_knee_angle=rounded(m.stance.knees[0]) if m.stance is not None else None,
            right_knee_angle=rounded(m.stance.knees[1]) if m.stance is not None else None,
        )
        return response


class _WorldLandmarkCapture:
    """Expose the world output from the shared engine's single VIDEO inference."""

    def __init__(self, landmarker):
        self.landmarker = landmarker
        self.world = None

    def detect_for_video(self, image, timestamp_ms):
        result = self.landmarker.detect_for_video(image, timestamp_ms)
        self.world = result.pose_world_landmarks[0] if result.pose_world_landmarks else None
        return result

    def close(self):
        self.landmarker.close()


class LateralRaiseSession:
    def __init__(self, target_reps: Optional[int] = None, target_sets: int = 1,
                 set_number: int = 1, *, config: Optional[LateralRaiseConfig] = None,
                 mirrored: bool = False):
        self.engine = PoseEngine()
        self.capture = _WorldLandmarkCapture(self.engine.landmarker)
        self.engine.landmarker = self.capture
        self.analyzer = LateralRaiseAnalyzer(target_reps, config=config)
        self.target_sets = max(1, target_sets)
        self.set_number = max(1, min(set_number, self.target_sets))
        self.mirrored = mirrored

    def detect(self, frame, timestamp_ms: int) -> dict[str, Any]:
        landmarks = world = None
        held = False
        if frame is not None and self.analyzer.accepts_timestamp(timestamp_ms):
            self.capture.world = None
            landmarks = self.engine.detect(frame, timestamp_ms)
            held = self.engine.last_frame_was_held
            if landmarks is not None and not held:
                world = self.capture.world
        shape = getattr(frame, "shape", None)
        size = (shape[1], shape[0]) if shape is not None and len(shape) >= 2 else None
        response = self.analyzer.update(
            landmarks, timestamp_ms, world_landmarks=world, frame_size=size,
            mirrored=self.mirrored, held=held,
        )
        response.update(
            landmarks=PoseEngine.landmarks_to_json(landmarks) if landmarks and not held else [],
            set_number=self.set_number, target_sets=self.target_sets,
            exercise_complete=bool(response["session_complete"] and self.set_number >= self.target_sets),
        )
        return response

    def close(self):
        self.engine.close()
