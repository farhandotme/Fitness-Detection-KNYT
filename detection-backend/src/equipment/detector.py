"""Generic, inference-only YOLO equipment detector.

This service knows about equipment models, not exercises. The exercise/equipment
relationship lives entirely in equipment_registry.json, making the system easy
to extend without creating files such as bicepDumbbellEngine.py.
"""

from __future__ import annotations

import logging
import os
import threading
from typing import Any

from src.equipment.registry import EquipmentRegistryError, get_registry

logger = logging.getLogger(__name__)


class _ModelStore:
    _lock = threading.Lock()
    _models: dict[str, Any] = {}
    _errors: dict[str, str | None] = {}
    _paths: dict[str, str] = {}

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
                logger.info("Equipment model loaded: %s -> %s | classes=%s", equipment, path, cls.class_names(equipment))
            except ModuleNotFoundError as exc:
                if getattr(exc, "name", None) == "ultralytics":
                    cls._errors[equipment] = "Ultralytics is not installed in the active Python environment. Install project dependencies before starting FastAPI."
                else:
                    cls._errors[equipment] = f"Missing Python dependency: {exc}"
            except Exception as exc:
                cls._errors[equipment] = f"Failed to load {equipment} model: {type(exc).__name__}: {exc}"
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


class EquipmentDetector:
    """Loads and runs the YOLO models required by one exercise."""

    def __init__(self, exercise: str):
        self.exercise = exercise
        self.registry = get_registry()
        self.required_equipment = self.registry.equipment_for_exercise(exercise)
        self._models = {}
        self._frame_idx = 0
        self._last: dict[str, list[dict[str, Any]]] = {}
        self._configs = {}
        self._aliases = {}

        for equipment in self.required_equipment:
            self._models[equipment] = _ModelStore.get(equipment)
            self._configs[equipment] = self.registry.inference_config(equipment)
            self._aliases[equipment] = self.registry.class_aliases(equipment)

    @property
    def ready(self) -> bool:
        return bool(self.required_equipment) and all(self._models.get(e) is not None for e in self.required_equipment)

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

    def detect(self, frame) -> dict[str, list[dict[str, Any]]]:
        if frame is None or getattr(frame, "size", 0) == 0 or not self.required_equipment:
            return {e: [] for e in self.required_equipment}

        self._frame_idx += 1
        output = dict(self._last)
        height, width = frame.shape[:2]

        for equipment in self.required_equipment:
            model = self._models.get(equipment)
            if model is None:
                output[equipment] = []
                continue
            cfg = self._configs[equipment]
            if (self._frame_idx - 1) % cfg["every_n_frames"] != 0:
                continue
            try:
                results = model.predict(
                    source=frame,
                    conf=max(0.05, min(0.95, cfg["confidence"])),
                    iou=max(0.05, min(0.95, cfg["iou"])),
                    imgsz=max(160, cfg["image_size"]),
                    device=os.environ.get("EQUIPMENT_DETECTOR_DEVICE") or None,
                    verbose=False,
                )
                detections: list[dict[str, Any]] = []
                boxes = results[0].boxes if results else None
                names = _ModelStore.class_names(equipment)
                if boxes is not None:
                    for xyxy, conf, cls in zip(boxes.xyxy.tolist(), boxes.conf.tolist(), boxes.cls.tolist()):
                        x1, y1, x2, y2 = map(float, xyxy)
                        class_id = int(cls)
                        label = names.get(class_id, str(class_id))
                        detections.append({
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
                        })
                output[equipment] = detections
            except Exception as exc:
                logger.exception("Equipment inference failed for %s: %s", equipment, exc)
                output[equipment] = self._last.get(equipment, [])

        self._last = output
        return output

    def close(self) -> None:
        self._last = {}


def equipment_is_associated(detector: EquipmentDetector, equipment: str, detections: list[dict[str, Any]], point) -> dict[str, Any] | None:
    """Associate an equipment detection with a pose point such as a wrist."""
    cfg = detector._configs.get(equipment, {}).get("association", {})
    padding = float(cfg.get("padding", 0.35))
    extra = float(cfg.get("extra_tolerance", 0.025))
    best = None
    best_score = float("inf")

    for detection in detections:
        if not detection.get("is_expected_class"):
            continue
        box = detection["box"]
        box_w = max(0.001, box["x2"] - box["x1"])
        box_h = max(0.001, box["y2"] - box["y1"])
        tolerance = max(box_w, box_h) * padding + extra
        dx = max(box["x1"] - point.x, 0.0, point.x - box["x2"])
        dy = max(box["y1"] - point.y, 0.0, point.y - box["y2"])
        distance = (dx * dx + dy * dy) ** 0.5
        if distance <= tolerance:
            score = distance - (0.05 * detection["confidence"])
            if score < best_score:
                best = detection
                best_score = score
    return best
