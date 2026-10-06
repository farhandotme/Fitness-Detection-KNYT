"""YOLO-based gym-equipment detection used by exercise analyzers.

The detector intentionally returns *fresh* detections only.  It never reuses
an old YOLO box as a current detection because stale boxes are unsafe for hard
equipment gates such as Bicep Curl: a rep must not count after the dumbbell has
actually been removed.

For Bicep Curl the caller can provide wrist focus points.  When a dumbbell is
not confidently associated in the full frame, the detector performs an
additional wrist-centred crop inference.  This improves recall for small,
blurred, or partially occluded dumbbells without changing the trained model.
"""

from __future__ import annotations

import logging
import os
import threading
from typing import Any, Iterable

from src.equipment.registry import get_registry

logger = logging.getLogger(__name__)


class _ModelStore:
    """Process-wide model cache with a per-model inference lock.

    Ultralytics model objects are shared to avoid loading the same 20 MB+ model
    for every websocket.  Inference is serialized per equipment model so two
    websocket sessions cannot race the same predictor object.
    """

    _lock = threading.Lock()
    _models: dict[str, Any] = {}
    _errors: dict[str, str | None] = {}
    _paths: dict[str, str] = {}
    _inference_locks: dict[str, threading.Lock] = {}

    @classmethod
    def get(cls, equipment: str):
        if equipment in cls._models or equipment in cls._errors:
            return cls._models.get(equipment)
        with cls._lock:
            if equipment in cls._models or equipment in cls._errors:
                return cls._models.get(equipment)

            registry = get_registry()
            try:
                path = registry.model_path(equipment)
                cls._paths[equipment] = str(path)
                if not path.is_file():
                    cls._errors[equipment] = f"Model file not found: {path}"
                    return None

                from ultralytics import YOLO

                cls._models[equipment] = YOLO(str(path))
                cls._errors[equipment] = None
                cls._inference_locks[equipment] = threading.Lock()
                logger.info(
                    "Equipment model loaded: %s -> %s | classes=%s",
                    equipment,
                    path,
                    cls.class_names(equipment),
                )
            except ModuleNotFoundError as exc:
                if getattr(exc, "name", None) == "ultralytics":
                    cls._errors[equipment] = (
                        "Ultralytics is not installed in the active Python environment. "
                        "Install project dependencies before starting FastAPI."
                    )
                else:
                    cls._errors[equipment] = f"Missing Python dependency: {exc}"
            except Exception as exc:
                cls._errors[equipment] = (
                    f"Failed to load {equipment} model: {type(exc).__name__}: {exc}"
                )
                logger.exception(cls._errors[equipment])
            return cls._models.get(equipment)

    @classmethod
    def class_names(cls, equipment: str) -> dict[int, str]:
        model = cls._models.get(equipment)
        if model is None:
            return {}
        names = getattr(model, "names", {})
        if isinstance(names, dict):
            return {int(k): str(v) for k, v in names.items()}
        if isinstance(names, (list, tuple)):
            return {i: str(v) for i, v in enumerate(names)}
        return {}

    @classmethod
    def error(cls, equipment: str) -> str | None:
        return cls._errors.get(equipment)

    @classmethod
    def path(cls, equipment: str) -> str | None:
        return cls._paths.get(equipment)

    @classmethod
    def inference_lock(cls, equipment: str) -> threading.Lock:
        # get() creates the lock for loaded models; this is only a defensive
        # fallback for unusual test/mocking environments.
        with cls._lock:
            return cls._inference_locks.setdefault(equipment, threading.Lock())


class EquipmentDetector:
    """Loads and runs the YOLO models required by one exercise."""

    def __init__(self, exercise: str):
        self.exercise = exercise
        self.registry = get_registry()
        self.required_equipment = self.registry.equipment_for_exercise(exercise)
        self._models: dict[str, Any] = {}
        self._frame_idx = 0
        self._configs: dict[str, dict[str, Any]] = {}
        self._aliases: dict[str, list[str]] = {}

        for equipment in self.required_equipment:
            self._models[equipment] = _ModelStore.get(equipment)
            self._configs[equipment] = self.registry.inference_config(equipment)
            self._aliases[equipment] = self.registry.class_aliases(equipment)

    @property
    def ready(self) -> bool:
        return bool(self.required_equipment) and all(
            self._models.get(e) is not None for e in self.required_equipment
        )

    @property
    def errors(self) -> dict[str, str | None]:
        return {e: _ModelStore.error(e) for e in self.required_equipment}

    @property
    def status(self) -> dict[str, dict[str, Any]]:
        return {
            equipment: {
                "loaded": self._models.get(equipment) is not None,
                "model_path": _ModelStore.path(equipment),
                "classes": list(_ModelStore.class_names(equipment).values()),
                "error": _ModelStore.error(equipment),
            }
            for equipment in self.required_equipment
        }

    @staticmethod
    def _normalise(label: str) -> str:
        return str(label).lower().replace("_", "").replace(" ", "").replace("-", "")

    def _is_expected_class(self, equipment: str, label: str) -> bool:
        aliases = self._aliases.get(equipment, [])
        if not aliases:
            return len(_ModelStore.class_names(equipment)) == 1
        normalized = self._normalise(label)
        return any(self._normalise(alias) in normalized for alias in aliases)

    @staticmethod
    def _point_to_box_distance(box: dict[str, float], point: tuple[float, float]) -> float:
        px, py = point
        dx = max(box["x1"] - px, 0.0, px - box["x2"])
        dy = max(box["y1"] - py, 0.0, py - box["y2"])
        return (dx * dx + dy * dy) ** 0.5

    @staticmethod
    def _box_iou(a: dict[str, float], b: dict[str, float]) -> float:
        ix1 = max(a["x1"], b["x1"])
        iy1 = max(a["y1"], b["y1"])
        ix2 = min(a["x2"], b["x2"])
        iy2 = min(a["y2"], b["y2"])
        iw = max(0.0, ix2 - ix1)
        ih = max(0.0, iy2 - iy1)
        inter = iw * ih
        if inter <= 0:
            return 0.0
        area_a = max(0.0, a["x2"] - a["x1"]) * max(0.0, a["y2"] - a["y1"])
        area_b = max(0.0, b["x2"] - b["x1"]) * max(0.0, b["y2"] - b["y1"])
        union = area_a + area_b - inter
        return inter / union if union > 0 else 0.0

    def _parse_results(
        self,
        equipment: str,
        results,
        frame_shape: tuple[int, int],
        origin_xy: tuple[int, int] = (0, 0),
        source: str = "full",
    ) -> list[dict[str, Any]]:
        height, width = frame_shape
        origin_x, origin_y = origin_xy
        detections: list[dict[str, Any]] = []
        if not results:
            return detections

        boxes = getattr(results[0], "boxes", None)
        if boxes is None:
            return detections

        names = _ModelStore.class_names(equipment)
        try:
            xyxys = boxes.xyxy.tolist()
            confs = boxes.conf.tolist()
            classes = boxes.cls.tolist()
        except Exception:
            return detections

        for xyxy, conf, cls in zip(xyxys, confs, classes):
            x1, y1, x2, y2 = map(float, xyxy)
            x1 += origin_x
            x2 += origin_x
            y1 += origin_y
            y2 += origin_y
            class_id = int(cls)
            label = names.get(class_id, str(class_id))
            detections.append(
                {
                    "equipment": equipment,
                    "label": label,
                    "class_id": class_id,
                    "is_expected_class": self._is_expected_class(equipment, label),
                    "confidence": round(float(conf), 4),
                    "box": {
                        "x1": max(0.0, min(1.0, x1 / width)),
                        "y1": max(0.0, min(1.0, y1 / height)),
                        "x2": max(0.0, min(1.0, x2 / width)),
                        "y2": max(0.0, min(1.0, y2 / height)),
                    },
                    "center": {
                        "x": max(0.0, min(1.0, ((x1 + x2) * 0.5) / width)),
                        "y": max(0.0, min(1.0, ((y1 + y2) * 0.5) / height)),
                    },
                    "source": source,
                }
            )
        return detections

    def _predict(self, equipment: str, frame, confidence: float):
        model = self._models.get(equipment)
        if model is None:
            return []
        cfg = self._configs[equipment]
        lock = _ModelStore.inference_lock(equipment)
        with lock:
            return model.predict(
                source=frame,
                conf=max(0.05, min(0.95, confidence)),
                iou=max(0.05, min(0.95, cfg["iou"])),
                imgsz=max(160, cfg["image_size"]),
                max_det=max(1, int(cfg.get("max_det", 10))),
                device=os.environ.get("EQUIPMENT_DETECTOR_DEVICE") or None,
                verbose=False,
            )

    def _crop_around_point(
        self,
        frame,
        point: tuple[float, float],
        ratio: float,
    ):
        height, width = frame.shape[:2]
        cx = max(0.0, min(1.0, point[0])) * width
        cy = max(0.0, min(1.0, point[1])) * height
        side = max(64, int(min(height, width) * ratio))
        x1 = max(0, int(cx - side / 2))
        y1 = max(0, int(cy - side / 2))
        x2 = min(width, x1 + side)
        y2 = min(height, y1 + side)
        # Re-centre when clipping against a frame edge.
        x1 = max(0, x2 - side)
        y1 = max(0, y2 - side)
        crop = frame[y1:y2, x1:x2]
        return crop, x1, y1, x2, y2

    def _has_nearby_detection(
        self,
        detections: Iterable[dict[str, Any]],
        point: tuple[float, float],
        max_distance: float = 0.20,
    ) -> bool:
        for detection in detections:
            if not detection.get("is_expected_class"):
                continue
            box = detection["box"]
            if self._point_to_box_distance(box, point) <= max_distance:
                return True
        return False

    def _deduplicate(self, detections: list[dict[str, Any]]) -> list[dict[str, Any]]:
        # Sort stronger detections first; a crop and full-frame result for the
        # same physical dumbbell should become one result.
        detections = sorted(
            detections,
            key=lambda d: (bool(d.get("is_expected_class")), d.get("confidence", 0.0)),
            reverse=True,
        )
        kept: list[dict[str, Any]] = []
        for detection in detections:
            duplicate = False
            for existing in kept:
                if detection.get("equipment") != existing.get("equipment"):
                    continue
                if int(detection.get("class_id", -1)) != int(existing.get("class_id", -1)):
                    continue
                if self._box_iou(detection["box"], existing["box"]) >= 0.50:
                    duplicate = True
                    break
            if not duplicate:
                kept.append(detection)

        for idx, detection in enumerate(kept):
            detection["detection_index"] = idx
        return kept

    def detect(
        self,
        frame,
        focus_points: Iterable[tuple[float, float]] | None = None,
    ) -> dict[str, list[dict[str, Any]]]:
        """Return only detections observed from the current frame.

        ``focus_points`` is optional and is primarily used by Bicep Curl to
        trigger a wrist-centred crop inference when full-frame inference does
        not yield a nearby dumbbell.
        """
        if frame is None or getattr(frame, "size", 0) == 0 or not self.required_equipment:
            return {e: [] for e in self.required_equipment}

        self._frame_idx += 1
        output: dict[str, list[dict[str, Any]]] = {e: [] for e in self.required_equipment}

        for equipment in self.required_equipment:
            model = self._models.get(equipment)
            if model is None:
                continue

            cfg = self._configs[equipment]
            every_n = max(1, int(cfg.get("every_n_frames", 1)))
            if (self._frame_idx - 1) % every_n != 0:
                # Important: do not return the previous frame's boxes here.
                # A hard equipment gate must see a true current-frame hit.
                continue

            detections: list[dict[str, Any]] = []
            try:
                full_results = self._predict(equipment, frame, cfg["confidence"])
                detections.extend(
                    self._parse_results(
                        equipment,
                        full_results,
                        frame.shape[:2],
                        source="full",
                    )
                )

                if focus_points:
                    focus_ratio = float(cfg.get("focus_crop_ratio", 0.42))
                    focus_conf = float(
                        cfg.get("focus_confidence", max(0.12, cfg["confidence"] * 0.72))
                    )
                    for point in focus_points:
                        if self._has_nearby_detection(detections, point):
                            continue
                        crop, x1, y1, x2, y2 = self._crop_around_point(
                            frame, point, focus_ratio
                        )
                        if crop is None or getattr(crop, "size", 0) == 0:
                            continue
                        crop_results = self._predict(equipment, crop, focus_conf)
                        detections.extend(
                            self._parse_results(
                                equipment,
                                crop_results,
                                frame.shape[:2],
                                origin_xy=(x1, y1),
                                source="wrist_crop",
                            )
                        )

                output[equipment] = self._deduplicate(detections)
            except Exception as exc:
                logger.exception("Equipment inference failed for %s: %s", equipment, exc)
                # Return an empty CURRENT-frame result.  Reusing an old box
                # here would be unsafe for the bicep-curl equipment gate.
                output[equipment] = []

        return output

    def close(self) -> None:
        pass


def _point_to_box_distance(box: dict[str, float], point) -> float:
    px, py = float(point.x), float(point.y)
    dx = max(box["x1"] - px, 0.0, px - box["x2"])
    dy = max(box["y1"] - py, 0.0, py - box["y2"])
    return (dx * dx + dy * dy) ** 0.5


def equipment_is_associated(
    detector: EquipmentDetector,
    equipment: str,
    detections: list[dict[str, Any]],
    point,
    body_scale: float | None = None,
    min_confidence: float | None = None,
    exclude_detection_ids: set[int] | None = None,
) -> dict[str, Any] | None:
    """Associate the nearest expected equipment detection to a pose point.

    Association is deliberately tighter than the old implementation.  The
    wrist must either be inside the detection box or very close to its edge;
    a dumbbell elsewhere in the frame cannot unlock Bicep Curl counting.
    """
    cfg = detector._configs.get(equipment, {}).get("association", {})
    padding = float(cfg.get("padding", 0.30))
    extra = float(cfg.get("extra_tolerance", 0.012))
    body_factor = float(cfg.get("body_scale_tolerance", 0.55))
    conf_floor = (
        float(min_confidence)
        if min_confidence is not None
        else float(cfg.get("min_confidence", 0.22))
    )
    exclude_detection_ids = exclude_detection_ids or set()
    if body_scale is None:
        body_scale = 0.25

    best = None
    best_score = float("inf")

    for detection in detections:
        if not detection.get("is_expected_class"):
            continue
        if float(detection.get("confidence", 0.0)) < conf_floor:
            continue
        if int(detection.get("detection_index", -1)) in exclude_detection_ids:
            continue

        box = detection["box"]
        box_w = max(0.001, box["x2"] - box["x1"])
        box_h = max(0.001, box["y2"] - box["y1"])
        box_diag = (box_w * box_w + box_h * box_h) ** 0.5
        tolerance = max(box_diag * padding, float(body_scale) * body_factor) + extra
        distance = _point_to_box_distance(box, point)

        if distance > tolerance:
            continue

        # Being inside the box is substantially stronger evidence than being
        # merely near it, while confidence breaks ties between overlapping
        # detections.
        px, py = float(point.x), float(point.y)
        inside = box["x1"] <= px <= box["x2"] and box["y1"] <= py <= box["y2"]
        score = distance - (0.06 if inside else 0.0) - (0.05 * float(detection["confidence"]))
        detection["association_distance"] = round(distance, 5)
        detection["association_inside_box"] = inside

        if score < best_score:
            best = detection
            best_score = score

    return best
