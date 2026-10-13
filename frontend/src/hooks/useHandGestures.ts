import { useEffect, useState } from "react";
import type { GestureRecognizer } from "@mediapipe/tasks-vision";
import {
  HoldTracker,
  OneEuro2D,
  gainForLevel,
  isHandUpright,
  isPointing,
  mapToViewport,
  palmCenter,
} from "@/lib/handGestures";
import { getHandSpeedLevel, getPalmHandler } from "@/lib/handControl";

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

const IDLE_INTERVAL_MS = 66; // ~15 fps while no hand is doing anything
// While pointing or holding a fist, every camera frame is processed (no
// throttle) - the old fixed 33 ms / 66 ms gating is what made scroll steppy.
const ACTIVE_WINDOW_MS = 600; // stay at full rate this long after a gesture
const FRAME_WATCHDOG_MS = 80; // run anyway if no new-frame signal arrives
const PALM_HOLD_MS = 1500;
const PALM_MAX_DRIFT = 0.07; // normalised wrist drift allowed while holding
const DROPOUT_GRACE_MS = 250;
const PALM_COOLDOWN_MS = 1500;
const MIN_GESTURE_SCORE = 0.6;
const DEFAULT_DWELL_MS = 1100;

// ── Cursor feel (see lib/handGestures.ts OneEuro2D) ─────────────────────────
const POINTER_MIN_CUTOFF = 0.5; // Hz at rest: lower = steadier dot
const POINTER_BETA = 0.02; // higher = less lag when moving fast
const POINTER_NOISE_FLOOR_PER_GAIN = 75; // px/s of landmark noise per unit gain
const POINTER_CATCHUP_MS = 22; // render-loop easing between camera frames
const STICKY_PX = 12; // keep the hovered button this far outside its edge

// ── Scroll feel ─────────────────────────────────────────────────────────────
const SCROLL_BASE_GAIN = 2.6; // viewport heights per camera height of fist travel (at gain 2.0)
const SCROLL_DEADZONE = 0.0004; // camera-height units per frame ignored as noise
const SCROLL_MIN_CUTOFF = 1.0;
const SCROLL_BETA = 8;
const SCROLL_NOISE_FLOOR = 0.08; // camera-heights/s
const SCROLL_EASE_MS = 45; // time constant for easing pending scroll in
const FIST_GRACE_MS = 220; // tolerate a flickering fist classification
const FLING_MIN_PX_S = 350; // below this, releasing the fist just stops
const FLING_MAX_PX_S = 5000;
const FLING_DECAY_MS = 400; // inertia time constant after release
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

const isScrollable = (el: HTMLElement) => {
  const oy = getComputedStyle(el).overflowY;
  return (
    (oy === "auto" || oy === "scroll" || oy === "overlay") &&
    el.scrollHeight > el.clientHeight + 1
  );
};

/** Scrollable ancestors of whatever sits at (x, y), nearest first. */
function collectScrollers(x: number, y: number, out: HTMLElement[]) {
  let el = document.elementFromPoint(x, y) as HTMLElement | null;
  while (el && el !== document.body && el !== document.documentElement) {
    if (isScrollable(el) && !out.includes(el)) out.push(el);
    el = el.parentElement;
  }
}

/**
 * Scroll by whole pixels, using the first container in the chain that can still
 * move in that direction (so a panel at its end hands over to the page, like a
 * phone). Returns false when nothing could move.
 */
function scrollChainBy(chain: HTMLElement[], dy: number): boolean {
  for (const el of chain) {
    if (!el.isConnected) continue;
    const max = el.scrollHeight - el.clientHeight;
    if (dy < 0 ? el.scrollTop <= 0 : el.scrollTop >= max - 1) continue;
    const before = el.scrollTop;
    el.scrollTop = before + dy;
    if (el.scrollTop !== before) return true;
  }
  const before = window.scrollY;
  window.scrollBy(0, dy);
  return window.scrollY !== before;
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
    let lastFrameAt = 0; // last render-step time (ms)

    const palmTracker = new HoldTracker(
      PALM_HOLD_MS,
      PALM_MAX_DRIFT,
      DROPOUT_GRACE_MS,
      PALM_COOLDOWN_MS,
    );

    // ── pointer state
    let level = getHandSpeedLevel();
    let pointerFilter = makePointerFilter(level);
    let target: { x: number; y: number } | null = null; // filtered, hit-test position
    let shown: { x: number; y: number } | null = null; // eased, drawn position
    let hoverEl: HTMLElement | null = null;
    let dwellStart = 0;
    let dwellFired = false;
    let lastPointingAt = -Infinity;

    // ── scroll state
    const fistFilter = new OneEuro2D(
      SCROLL_MIN_CUTOFF,
      SCROLL_BETA,
      1.0,
      SCROLL_NOISE_FLOOR,
    );
    let fistActive = false;
    let lastFistAt = -Infinity;
    let fistPrevY: number | null = null;
    let fistPrevAt = 0;
    let scrollChain: HTMLElement[] = [];
    let pendingPx = 0; // scroll still to be eased in (px)
    let carryPx = 0; // sub-pixel remainder
    let velocity = 0; // px/s, for the fling after release
    let flinging = false;

    // New-camera-frame signal, so each frame is processed exactly once.
    let frameReady = true;
    let videoCb = 0;
    const vid = videoRef.current as
      | (HTMLVideoElement & {
          requestVideoFrameCallback?: (cb: () => void) => number;
          cancelVideoFrameCallback?: (id: number) => void;
        })
      | null;
    const armFrameCallback = () => {
      if (!vid?.requestVideoFrameCallback || cancelled) return;
      videoCb = vid.requestVideoFrameCallback(() => {
        frameReady = true;
        armFrameCallback();
      });
    };
    armFrameCallback();

    function makePointerFilter(lv: number) {
      const gain = gainForLevel(lv);
      return new OneEuro2D(
        POINTER_MIN_CUTOFF,
        POINTER_BETA,
        1.0,
        POINTER_NOISE_FLOOR_PER_GAIN * gain,
      );
    }

    const scrollGain = () =>
      SCROLL_BASE_GAIN * (gainForLevel(level) / gainForLevel(3));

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
      pointerFilter.reset();
      shown = null;
      // `target` is kept on purpose: the fist scroll uses it to pick the panel
      // you were last pointing at.
    };

    const updateHold = (progress: number) =>
      setHold((prev) =>
        progress === 0 || progress === 1 || Math.abs(progress - prev) >= 0.04
          ? progress
          : prev,
      );

    // ── ☝ pointer ───────────────────────────────────────────────────────────
    const handlePointer = (tip: { x: number; y: number }, now: number) => {
      const lv = getHandSpeedLevel();
      if (lv !== level) {
        level = lv;
        pointerFilter = makePointerFilter(lv);
      }

      const raw = mapToViewport(
        tip,
        window.innerWidth,
        window.innerHeight,
        gainForLevel(level),
        videoRef.current && videoRef.current.videoHeight
          ? videoRef.current.videoWidth / videoRef.current.videoHeight
          : undefined,
      );
      target = pointerFilter.filter(raw, now);
      if (!shown) shown = { ...target }; // appear in place, don't fly in
      const cursor = cursorRef.current;
      if (cursor) cursor.style.opacity = "1";

      let el =
        (document
          .elementFromPoint(target.x, target.y)
          ?.closest(CLICKABLE) as HTMLElement | null) ?? null;

      // Sticky edge: a few px of tremor past the border must not cancel a
      // dwell that is nearly done.
      if (!el && hoverEl && hoverEl.isConnected) {
        const r = hoverEl.getBoundingClientRect();
        if (
          target.x >= r.left - STICKY_PX &&
          target.x <= r.right + STICKY_PX &&
          target.y >= r.top - STICKY_PX &&
          target.y <= r.bottom + STICKY_PX
        ) {
          el = hoverEl;
        }
      }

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

    // ── ✊ scroll ────────────────────────────────────────────────────────────
    const startFist = (now: number) => {
      fistActive = true;
      flinging = false;
      velocity = 0;
      pendingPx = 0;
      fistFilter.reset();
      fistPrevY = null;
      scrollChain = [];
      if (target && now - lastPointingAt < 3000) {
        collectScrollers(target.x, target.y, scrollChain);
      }
      collectScrollers(window.innerWidth / 2, window.innerHeight / 2, scrollChain);
    };

    const endFist = () => {
      fistActive = false;
      fistPrevY = null;
      // Phone-style fling, only if the hand was actually moving on release.
      if (Math.abs(velocity) >= FLING_MIN_PX_S) {
        velocity = Math.max(-FLING_MAX_PX_S, Math.min(FLING_MAX_PX_S, velocity));
        flinging = true;
      } else {
        velocity = 0;
      }
    };

    const stopScrolling = () => {
      pendingPx = 0;
      carryPx = 0;
      velocity = 0;
      flinging = false;
    };

    const handleFist = (palmY: number, now: number) => {
      if (!fistActive) startFist(now);
      lastFistAt = now;
      const y = fistFilter.filter({ x: 0, y: palmY }, now).y;
      if (fistPrevY !== null) {
        const dt = Math.max(0.008, (now - fistPrevAt) / 1000);
        let d = y - fistPrevY;
        // Soft dead-zone: tiny drift is ignored, real movement starts from 0
        // (no sudden step when it crosses the threshold).
        d = Math.sign(d) * Math.max(0, Math.abs(d) - SCROLL_DEADZONE);
        // content follows the hand, like dragging a touch screen
        const px = -d * window.innerHeight * scrollGain();
        pendingPx += px;
        velocity = velocity * 0.6 + (px / dt) * 0.4;
      }
      fistPrevY = y;
      fistPrevAt = now;
    };

    /** Runs every display frame: eases the scroll in and plays the fling. */
    const renderStep = (now: number) => {
      const dtMs = Math.min(64, Math.max(1, now - lastFrameAt));
      lastFrameAt = now;

      // cursor easing between camera frames
      if (shown && target) {
        const k = 1 - Math.exp(-dtMs / POINTER_CATCHUP_MS);
        shown.x += (target.x - shown.x) * k;
        shown.y += (target.y - shown.y) * k;
        const cursor = cursorRef.current;
        if (cursor) {
          cursor.style.transform = `translate3d(${shown.x}px, ${shown.y}px, 0)`;
        }
      }

      // fist lost for good → release (and maybe fling)
      if (fistActive && now - lastFistAt > FIST_GRACE_MS) endFist();

      let move = 0;
      if (pendingPx !== 0) {
        const k = 1 - Math.exp(-dtMs / SCROLL_EASE_MS);
        let step = pendingPx * k;
        if (Math.abs(pendingPx) < 0.5) step = pendingPx;
        pendingPx -= step;
        move += step;
      }
      if (flinging) {
        move += velocity * (dtMs / 1000);
        velocity *= Math.exp(-dtMs / FLING_DECAY_MS);
        if (Math.abs(velocity) < 25) stopScrolling();
      }

      if (move !== 0) {
        const total = carryPx + move;
        const whole = Math.trunc(total);
        carryPx = total - whole;
        if (whole !== 0 && !scrollChainBy(scrollChain, whole)) {
          // hit the end of the page: drop the rest so it doesn't "stick"
          stopScrolling();
        }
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
        // a fist that vanishes for a moment keeps its grab (see FIST_GRACE_MS)
        if (now - lastPointingAt > DROPOUT_GRACE_MS) hidePointer();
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
        if (fistActive) endFist();
        stopScrolling(); // a moving page would make buttons run away
        lastPointingAt = now;
        handlePointer(lm[8], now);
        return;
      }

      // ✊ fist drag = scroll. A one-frame misclassification keeps the grab.
      const isFist = gesture === "Closed_Fist" && !palmActive;
      const keepFist =
        !isFist &&
        fistActive &&
        gesture !== "Open_Palm" &&
        now - lastFistAt <= FIST_GRACE_MS;
      if (isFist || keepFist) {
        hidePointer();
        handleFist(palmCenter(lm).y, now);
        return;
      }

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
      renderStep(now);

      const busy =
        fistActive ||
        flinging ||
        now - lastPointingAt < ACTIVE_WINDOW_MS ||
        now - lastFistAt < ACTIVE_WINDOW_MS;
      if (!busy && now - lastRun < IDLE_INTERVAL_MS) return;

      const video = videoRef.current;
      if (!recognizer || !video || video.readyState < 2 || video.videoWidth === 0)
        return;
      // One inference per camera frame; the watchdog covers browsers where the
      // frame callback never fires for a hidden <video>.
      if (!frameReady && now - lastRun < FRAME_WATCHDOG_MS) return;
      frameReady = false;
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

    lastFrameAt = performance.now();
    raf = requestAnimationFrame(tick);

    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      if (videoCb) vid?.cancelVideoFrameCallback?.(videoCb);
      stopScrolling();
      hidePointer();
      setHold(0);
    };
  }, [enabled, cameraReady, status, videoRef, cursorRef, dwellRingRef]);

  return { status, hold };
}
