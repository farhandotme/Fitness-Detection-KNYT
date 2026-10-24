import { useEffect, useRef, useState } from "react";
import type { PoseLandmarker } from "@mediapipe/tasks-vision";

/**
 * On-device pose tracking used ONLY to draw the skeleton.
 *
 * The server still does all rep counting / form analysis. But a server round
 * trip (upload -> inference -> reply) always takes a noticeable fraction of a
 * second, so a skeleton drawn from server replies trails the body. Running a
 * small pose model right in the browser on the live video makes the skeleton
 * move with the body with no network delay at all.
 *
 * If the model can't load (offline, blocked CDN, no WebGL...) the status
 * becomes "failed" and the caller keeps using the server's landmarks.
 *
 * Self-host for kiosk/offline use with VITE_POSE_WASM_BASE / VITE_POSE_MODEL_URL.
 */
const WASM_BASE: string =
  import.meta.env.VITE_POSE_WASM_BASE ??
  import.meta.env.VITE_GESTURE_WASM_BASE ??
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.1.0/wasm";
const MODEL_URL: string =
  import.meta.env.VITE_POSE_MODEL_URL ??
  "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/latest/pose_landmarker_lite.task";

export interface LocalLandmark {
  x: number;
  y: number;
  z: number;
  visibility?: number;
}

export type LocalPoseStatus = "off" | "loading" | "ready" | "failed";

// One landmarker for the page lifetime - loading is the slow part.
let landmarkerPromise: Promise<PoseLandmarker> | null = null;

function loadLandmarker(): Promise<PoseLandmarker> {
  if (!landmarkerPromise) {
    landmarkerPromise = (async () => {
      const { FilesetResolver, PoseLandmarker } = await import(
        "@mediapipe/tasks-vision"
      );
      const fileset = await FilesetResolver.forVisionTasks(WASM_BASE);
      const create = (delegate: "GPU" | "CPU") =>
        PoseLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: MODEL_URL, delegate },
          runningMode: "VIDEO",
          numPoses: 1,
          minPoseDetectionConfidence: 0.5,
          minPosePresenceConfidence: 0.5,
          minTrackingConfidence: 0.5,
        });
      try {
        return await create("GPU");
      } catch {
        return await create("CPU");
      }
    })().catch((err) => {
      landmarkerPromise = null; // allow a retry next time
      throw err;
    });
  }
  return landmarkerPromise;
}

export function useLocalPose(
  videoRef: React.RefObject<HTMLVideoElement | null>,
  enabled: boolean,
  mirror: boolean,
  onLandmarks: (landmarks: LocalLandmark[] | null) => void,
): LocalPoseStatus {
  const [status, setStatus] = useState<LocalPoseStatus>("off");
  const callbackRef = useRef(onLandmarks);
  callbackRef.current = onLandmarks;

  useEffect(() => {
    if (!enabled) {
      setStatus("off");
      return;
    }

    let cancelled = false;
    let landmarker: PoseLandmarker | null = null;
    let rafId: number | null = null;
    let videoCbId: number | null = null;
    let lastVideoTime = -1;
    let lastTs = 0;
    let missed = 0;
    let errors = 0;

    setStatus("loading");

    const video = () => videoRef.current;

    const step = () => {
      if (cancelled || !landmarker) return;
      const v = video();
      if (v && v.readyState >= 2 && v.videoWidth > 0 && v.currentTime !== lastVideoTime) {
        lastVideoTime = v.currentTime;
        // Timestamps must strictly increase.
        const ts = Math.max(lastTs + 1, Math.round(performance.now()));
        lastTs = ts;
        try {
          const result = landmarker.detectForVideo(v, ts);
          const raw = result.landmarks?.[0];
          if (raw && raw.length) {
            missed = 0;
            callbackRef.current(
              raw.map((p) => ({
                // The server is sent a mirrored frame when `mirror` is on, and
                // the preview is mirrored with CSS, so the overlay lives in
                // mirrored space: flip x to match.
                x: mirror ? 1 - p.x : p.x,
                y: p.y,
                z: p.z,
                visibility: p.visibility,
              })),
            );
          } else if (++missed >= 8) {
            callbackRef.current(null);
          }
          errors = 0;
        } catch (err) {
          if (++errors >= 5) {
            console.warn("Local pose tracking stopped:", err);
            if (!cancelled) setStatus("failed");
            callbackRef.current(null);
            return;
          }
        }
      }
      next();
    };

    const next = () => {
      const v = video() as
        | (HTMLVideoElement & {
            requestVideoFrameCallback?: (cb: () => void) => number;
          })
        | null;
      // Fires exactly once per new camera frame - no wasted work.
      if (v?.requestVideoFrameCallback) {
        videoCbId = v.requestVideoFrameCallback(step);
      } else {
        rafId = requestAnimationFrame(step);
      }
    };

    loadLandmarker()
      .then((lm) => {
        if (cancelled) return;
        landmarker = lm;
        setStatus("ready");
        next();
      })
      .catch((err) => {
        console.warn("Local pose model unavailable, using server landmarks:", err);
        if (!cancelled) setStatus("failed");
      });

    return () => {
      cancelled = true;
      if (rafId !== null) cancelAnimationFrame(rafId);
      const v = video() as
        | (HTMLVideoElement & { cancelVideoFrameCallback?: (id: number) => void })
        | null;
      if (videoCbId !== null) v?.cancelVideoFrameCallback?.(videoCbId);
      callbackRef.current(null);
    };
  }, [enabled, mirror, videoRef]);

  return status;
}
