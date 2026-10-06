"""Production configuration registry for exercise equipment.

Adding a new gym equipment model does not require changing an exercise
implementation. Add the model under ``src/models/equipment/<equipment>/`` and
register it in ``src/config/equipment_registry.json``. Then map that equipment
to one or more exercises through ``required_equipment``.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

CONFIG_PATH = Path(__file__).resolve().parent.parent / "config" / "equipment_registry.json"


class EquipmentRegistryError(RuntimeError):
    pass


class EquipmentRegistry:
    def __init__(self, path: Path = CONFIG_PATH):
        self.path = path
        try:
            self.data = json.loads(path.read_text(encoding="utf-8"))
        except FileNotFoundError as exc:
            raise EquipmentRegistryError(f"Equipment registry not found: {path}") from exc
        except json.JSONDecodeError as exc:
            raise EquipmentRegistryError(f"Invalid equipment registry JSON: {path}: {exc}") from exc

        self.equipment: dict[str, dict[str, Any]] = self.data.get("equipment", {})
        self.exercises: dict[str, dict[str, Any]] = self.data.get("exercises", {})

    def equipment_for_exercise(self, exercise: str) -> list[str]:
        config = self.exercises.get(exercise)
        if config is None:
            return []
        return list(config.get("required_equipment", []))

    def equipment_config(self, equipment: str) -> dict[str, Any]:
        config = self.equipment.get(equipment)
        if config is None:
            raise EquipmentRegistryError(
                f"Equipment '{equipment}' is not registered in {self.path}"
            )
        return config

    def model_path(self, equipment: str) -> Path:
        configured = self.equipment_config(equipment).get("model")
        if not configured:
            raise EquipmentRegistryError(f"No model configured for equipment '{equipment}'")
        path = Path(configured)
        if not path.is_absolute():
            path = self.path.parent.parent.parent / path
        return path.resolve()

    def class_aliases(self, equipment: str) -> list[str]:
        return [str(v).strip().lower() for v in self.equipment_config(equipment).get("classes", []) if str(v).strip()]

    def inference_config(self, equipment: str) -> dict[str, Any]:
        config = self.equipment_config(equipment)
        association = config.get("association", {})
        return {
            "confidence": float(config.get("confidence", 0.35)),
            "iou": float(config.get("iou", 0.50)),
            "image_size": int(config.get("image_size", 640)),
            "every_n_frames": max(1, int(config.get("every_n_frames", 1))),
            "association": association,
        }


_registry: EquipmentRegistry | None = None


def get_registry() -> EquipmentRegistry:
    global _registry
    if _registry is None:
        _registry = EquipmentRegistry()
    return _registry
