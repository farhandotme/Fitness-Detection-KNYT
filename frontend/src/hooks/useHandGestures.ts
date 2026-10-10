import { useEffect, useState } from "react";
import type { GestureRecognizer } from "@mediapipe/tasks-vision";
import {
  HoldTracker,
  isHandUpright,
  isPointing,
  mapToViewport,
  smoothPoint,
} from "@/lib/handGestures";
import { getPalmHandler } from "@/lib/handControl";

/**
 * "Hand mouse" engine - works on every page.
 *
 *  ☝ Point (index out, other fingers curled) → a dot follows your fingertip
 *  ☝ Hold the dot still over a button/link    → click it (dwell ring fills)
 *  ✊ Fist and move up/down                    → scroll (like dragging a phone)
 *  ✋ Palm up, held still                      → page's palm action, if any
 *                                               (session: pause / resume)
 *
 * Uses MediaPipe's GestureRecognizer on its own small camera stream. Hand
 * landmarks come from the raw (un-mirrored) frame; x is flipped for the
 * cursor so it behaves like a mirror.
 */

// Self-host both for offline / kiosk use (see GESTURES.md) by setting
// VITE_GESTURE_WASM_BASE and VITE_GESTURE_MODEL_URL.
const WASM_BASE: string =
  import.meta.env.VITE_GESTURE_WASM_BASE ??
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.1.0/wasm";
const MODEL_URL: string =
  import.meta.env.VITE_GESTURE_MODEL_URL ??
  "https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task";

const IDLE_INTERVAL_MS = 66; // ~15 fps while nothing is happening
const ACTIVE_INTERVAL_MS = 33; // ~30 fps while pointing - smooth cursor
const PALM_HOLD_MS = 1500;
const PALM_MAX_DRIFT = 0.07; // normalised wrist drift allowed while holding
const DROPOUT_GRACE_MS = 250;
const PALM_COOLDOWN_MS = 1500;
const MIN_GESTURE_SCORE = 0.6;
const DEFAULT_DWELL_MS = 1100;
const RING_CIRCUMFERENCE = 2 * Math.PI * 18; // matches r=18 in GestureLayer

// Anything a mouse could click. Add data-gesture-target to opt in other
// elements; add data-gesture-dwell="2000" for a slower (safer) button.
const CLICKABLE =
  'a[href], button:not([disabled]), [role="button"]:not([aria-disabled="true"]), [data-gesture-target]';

export type GestureStatus = "idle" | "loading" | "ready" | "error";

// One recognizer for the whole page lifetime - loading is the slow part.
let recognizerPromise: Promise<GestureRecognizer> | null = null;

function loadRecognizer(): Promise<GestureRecognizer> {
  if (!recognizerPromise) {
    recognizerPromise = (async () => {
      // Dynamic import keeps ~150 KB of JS out of the main bundle until hand
      // control is actually switched on.
      const { FilesetResolver, GestureRecognizer } = await import(
        "@mediapipe/tasks-vision"
      );
      const fileset = await FilesetResolver.forVisionTasks(WASM_BASE);
      const create = (delegate: "GPU" | "CPU") =>
        GestureRecognizer.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: MODEL_URL, delegate },
          runningMode: "VIDEO",
          numHands: 1,
          minHandDetectionConfidence: 0.6,
          minHandPresenceConfidence: 0.5,
          minTrackingConfidence: 0.5,
        });
      try {
        return await create("GPU");
      } catch {
        return await create("CPU");
      }
    })().catch((err) => {
      recognizerPromise = null; // allow a retry on next enable
      throw err;
    });
  }
  return recognizerPromise;
}

/** Scroll the nearest scrollable container under the screen centre. */
function scrollContentBy(dy: number) {
  let el = document.elementFromPoint(
    window.innerWidth / 2,
    window.innerHeight / 2,
  ) as HTMLElement | null;
  while (el && el !== document.body && el !== document.documentElement) {
    const oy = getComputedStyle(el).overflowY;
    if ((oy === "auto" || oy === "scroll") && el.scrollHeight > el.clientHeight + 1) {
      el.scrollTop += dy;
      return;
    }
    el = el.parentElement;
  }
  window.scrollBy(0, dy);
}

interface Options {
  /** Hand control switched on. Triggers model load. */
  enabled: boolean;
  /** The hand camera is playing. Starts detection. */
  cameraReady: boolean;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  /** Fixed-position cursor element; moved directly (no React re-render). */
  cursorRef: React.RefObject<HTMLDivElement | null>;
  /** SVG circle whose stroke-dashoffset shows dwell progress. */
  dwellRingRef: React.RefObject<SVGCircleElement | null>;
}

export function useHandGestures({
  enabled,
  cameraReady,
  videoRef,
  cursorRef,
  dwellRingRef,
}: Options) {
  const [status, setStatus] = useState<GestureStatus>("idle");
  const [hold, setHold] = useState(0);

  // ── Load the model as soon as hand control is enabled
  useEffect(() => {
    if (!enabled) {
      setStatus("idle");
      return;
    }
    let cancelled = false;
    setStatus((s) => (s === "ready" ? s : "loading"));
    loadRecognizer()
      .then(() => {
        if (!cancelled) setStatus("ready");
      })
      .catch((err) => {
        console.warn("[gestures] failed to load hand model", err);
        if (!cancelled) setStatus("error");
      });
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  // ── Detection loop
  useEffect(() => {
    if (!enabled || !cameraReady || status !== "ready") return;

    let cancelled = false;
    let raf = 0;
    let lastRun = 0;
    let lastTs = 0;

    const palmTracker = new HoldTracker(
      PALM_HOLD_MS,
      PALM_MAX_DRIFT,
      DROPOUT_GRACE_MS,
      PALM_COOLDOWN_MS,
    );

    let smoothed: { x: number; y: number } | null = null;
    let hoverEl: HTMLElement | null = null;
    let dwellStart = 0;
    let dwellFired = false;
    let lastPointingAt = -Infinity;
    let fistPrevY: number | null = null;

    const setRing = (progress: number) => {
      const ring = dwellRingRef.current;
      if (ring) {
        ring.style.strokeDashoffset = String(
          RING_CIRCUMFERENCE * (1 - Math.min(1, Math.max(0, progress))),
        );
      }
    };

    const setHover = (el: HTMLElement | null) => {
      if (hoverEl === el) return;
      if (hoverEl) delete hoverEl.dataset.gestureHover;
      hoverEl = el;
      if (el) el.dataset.gestureHover = "true";
    };

    const hidePointer = () => {
      const cursor = cursorRef.current;
      if (cursor) cursor.style.opacity = "0";
      setHover(null);
      setRing(0);
      dwellStart = 0;
      dwellFired = false;
      smoothed = null;
    };

    const updateHold = (progress: number) =>
      setHold((prev) =>
        progress === 0 || progress === 1 || Math.abs(progress - prev) >= 0.04
          ? progress
          : prev,
      );

    const handlePointer = (tip: { x: number; y: number }, now: number) => {
      const target = mapToViewport(tip, window.innerWidth, window.innerHeight);
      smoothed = smoothPoint(smoothed, target);

      const cursor = cursorRef.current;
      if (cursor) {
        cursor.style.opacity = "1";
        cursor.style.transform = `translate3d(${smoothed.x}px, ${smoothed.y}px, 0)`;
      }

      const el =
        (document
          .elementFromPoint(smoothed.x, smoothed.y)
          ?.closest(CLICKABLE) as HTMLElement | null) ?? null;

      if (el !== hoverEl) {
        setHover(el);
        dwellStart = el ? now : 0;
        dwellFired = false;
        setRing(0);
        return;
      }
      if (!el || dwellFired) return;

      const dwellMs = Number(el.dataset.gestureDwell) || DEFAULT_DWELL_MS;
      const progress = (now - dwellStart) / dwellMs;
      setRing(progress);
      if (progress >= 1) {
        dwellFired = true; // must move off (or drop the pose) before re-firing
        setRing(0);
        el.click();
      }
    };

    const processResult = (
      lm: { x: number; y: number }[] | undefined,
      gesture: string,
      now: number,
    ) => {
      if (!lm) {
        palmTracker.update(now, false, null);
        updateHold(0);
        fistPrevY = null;
        hidePointer();
        return;
      }

      const pointing = isPointing(lm);

      // ✋ page palm action (pause / resume on the session page)
      const palmHandler = getPalmHandler();
      const palmActive =
        !pointing && gesture === "Open_Palm" && isHandUpright(lm);
      const palmArmed = palmActive && !!palmHandler;
      const { progress, fired } = palmTracker.update(
        now,
        palmArmed,
        palmArmed ? lm[0] : null,
      );
      updateHold(progress);
      if (fired) palmHandler?.fire();

      // ☝ mouse dot + dwell click
      if (pointing) {
        fistPrevY = null;
        lastPointingAt = now;
        handlePointer(lm[8], now);
        return;
      }

      // ✊ fist drag = scroll (content follows the hand, like touch)
      if (gesture === "Closed_Fist" && !palmActive) {
        hidePointer();
        const y = mapToViewport(lm[9], window.innerWidth, window.innerHeight).y;
        if (fistPrevY !== null) {
          const dy = y - fistPrevY;
          if (Math.abs(dy) > 1.5) scrollContentBy(-dy);
        }
        fistPrevY = y;
        return;
      }
      fistPrevY = null;

      if (now - lastPointingAt > DROPOUT_GRACE_MS) hidePointer();
    };

    let recognizer: GestureRecognizer | null = null;
    loadRecognizer()
      .then((r) => {
        recognizer = r;
      })
      .catch(() => {
        /* status effect above already reports the error */
      });

    const tick = () => {
      if (cancelled) return;
      raf = requestAnimationFrame(tick);

      const now = performance.now();
      const interval =
        now - lastPointingAt < 600 ? ACTIVE_INTERVAL_MS : IDLE_INTERVAL_MS;
      if (now - lastRun < interval) return;

      const video = videoRef.current;
      if (!recognizer || !video || video.readyState < 2 || video.videoWidth === 0)
        return;
      lastRun = now;

      // MediaPipe requires strictly increasing timestamps.
      const ts = Math.max(now, lastTs + 1);
      lastTs = ts;

      try {
        const result = recognizer.recognizeForVideo(video, ts);
        const top = result.gestures[0]?.[0];
        const gesture =
          top && top.score >= MIN_GESTURE_SCORE ? top.categoryName : "None";
        processResult(result.landmarks[0], gesture, now);
      } catch {
        /* a dropped frame is fine */
      }
    };

    raf = requestAnimationFrame(tick);

    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      hidePointer();
      setHold(0);
    };
  }, [enabled, cameraReady, status, videoRef, cursorRef, dwellRingRef]);

  return { status, hold };
}
