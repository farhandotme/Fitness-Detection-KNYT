# Fitness Detection Backend

Production-oriented, inference-only exercise detection backend.

## Equipment detection

Gym equipment is **not tied to an exercise folder**. Models are stored by
equipment type and exercises select the equipment they require through one
registry:

```text
src/
├── config/
│   └── equipment_registry.json       # exercise -> equipment mapping
├── equipment/
│   ├── detector.py                   # generic YOLO inference service
│   └── registry.py                   # registry/config loader
├── models/
│   └── equipment/
│       └── dumbbell/
│           └── best.pt               # dumbbell model
└── detectors/
    └── upper_body/
        └── bicep_curl.py
```

There is deliberately **no training/dataset environment** in this backend.
Only ready-to-use inference models (`.pt`) are consumed.

### Configure which equipment an exercise uses

Edit `src/config/equipment_registry.json`:

```json
{
  "equipment": {
    "dumbbell": {
      "model": "src/models/equipment/dumbbell/best.pt",
      "classes": ["dumbbell"],
      "confidence": 0.35,
      "iou": 0.50,
      "image_size": 640,
      "every_n_frames": 2,
      "association": {
        "type": "wrist",
        "padding": 0.35,
        "extra_tolerance": 0.025
      }
    }
  },
  "exercises": {
    "bicep_curl": {
      "required_equipment": ["dumbbell"]
    }
  }
}
```

A future barbell model would be added as:

```text
src/models/equipment/barbell/best.pt
```

and registered as `barbell`. Then any exercise can reference `barbell` without
creating another detector engine. The same equipment can be reused by many
exercises, and an exercise can require multiple equipment types.

## Bicep Curl

Bicep Curl currently requires `dumbbell`. The generic equipment detector loads
that model once and shares it across sessions. The Bicep Curl analyzer checks
that the detected dumbbell is associated with the corresponding wrist before
allowing a rep to count.

The websocket response includes generic equipment fields:

- `required_equipment`
- `equipment_detector_loaded`
- `equipment_status`
- `equipment_detections`
- `equipment_detected`
- `equipment_detection`

Existing `dumbbell_*` fields are retained only as a compatibility layer for
the current frontend.

## Run

On Windows:

```text
START_DETECTION_BACKEND.bat
```

It synchronizes dependencies, validates the configured equipment models, and
starts FastAPI. Manual startup is also possible with your existing `uv run`
or Python workflow after dependencies are installed.
