import React, { memo, useEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import { Camera, AlertCircle, Loader2, ShieldCheck } from "lucide-react";
import type { PoseLandmark } from "@/hooks/useExerciseSocket";
import { useLocalPose, type LocalLandmark } from "@/hooks/useLocalPose";

interface CameraPreviewProps {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  permission: "idle" | "pending" | "granted" | "denied" | "error";
  mirror?: boolean;
  className?: string;
  landmarks?: PoseLandmark[];
  landmarksVisible?: boolean;
  poseDetected?: boolean;
  angleAnnotation?: { label: string; value: number } | null;
  /** Bottom overlay stats */
  children?: React.ReactNode;
}

const POSE_CONNECTIONS: Array<[number, number]> = [
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 4],
  [0, 5],
  [5, 6],
  [6, 7],
  [7, 8],
  [9, 10],
  [5, 11],
  [6, 12],
  [11, 12],
  [11, 13],
  [13, 15],
  [15, 17],
  [15, 19],
  [15, 21],
  [12, 14],
  [14, 16],
  [16, 18],
  [16, 20],
  [11, 23],
  [12, 24],
  [23, 24],
  [23, 25],
  [25, 27],
  [27, 29],
  [27, 31],
  [24, 26],
  [26, 28],
  [28, 30],
  [28, 32],
];

// ---------------------------------------------------------------------------
// Smooth landmark rendering
//
// Pose results arrive from the server at network/inference pace (roughly
// 8-20 times a second) and are slightly noisy. Drawing them as-is makes the
// skeleton jump and shake. Instead:
//   1. every incoming landmark goes through a One-Euro filter (removes jitter
//      when still, adds almost no lag when moving fast), and
//   2. a requestAnimationFrame loop eases the drawn skeleton toward that
//      filtered target every display frame (60fps+), so motion looks
//      continuous even between server updates.
// Drawing no longer touches React state or reallocates the canvas.
// ---------------------------------------------------------------------------

const MIN_VISIBILITY = 0.3;
const OE_MIN_CUTOFF = 1.2; // Hz - smoothing strength while (nearly) still
const OE_BETA = 8; // speed coefficient - higher = less lag on fast motion
const OE_D_CUTOFF = 1.0;
const EASE_TIME_CONSTANT_MS = 40; // render-side easing toward the target
const SETTLE_EPSILON = 0.0004; // normalized units; stop the loop when closer

class LowPass {
  last: number | null = null;
  filter(value: number, alpha: number) {
    this.last =
      this.last === null ? value : alpha * value + (1 - alpha) * this.last;
    return this.last;
  }
}

class OneEuro {
  private x = new LowPass();
  private dx = new LowPass();
  private lastValue: number | null = null;
  private static alpha(cutoff: number, dt: number) {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }
  filter(value: number, dt: number) {
    if (this.lastValue === null || dt <= 0) {
      this.lastValue = value;
      this.x.last = value;
      return value;
    }
    const rawSpeed = (value - this.lastValue) / dt;
    const speed = this.dx.filter(rawSpeed, OneEuro.alpha(OE_D_CUTOFF, dt));
    const cutoff = OE_MIN_CUTOFF + OE_BETA * Math.abs(speed);
    this.lastValue = value;
    return this.x.filter(value, OneEuro.alpha(cutoff, dt));
  }
}

interface TrackedPoint {
  fx: OneEuro;
  fy: OneEuro;
  // filtered target
  tx: number;
  ty: number;
  // currently drawn position
  dx: number;
  dy: number;
  visible: boolean;
  seen: boolean;
}

function newTracked(): TrackedPoint {
  return {
    fx: new OneEuro(),
    fy: new OneEuro(),
    tx: 0,
    ty: 0,
    dx: 0,
    dy: 0,
    visible: false,
    seen: false,
  };
}

function CameraPreviewImpl({
  videoRef,
  canvasRef,
  permission,
  mirror = true,
  className,
  landmarks = [],
  landmarksVisible = false,
  poseDetected = false,
  angleAnnotation = null,
}: CameraPreviewProps) {
  const landmarkCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const pointsRef = useRef<TrackedPoint[]>([]);
  const lastUpdateRef = useRef<number>(0);
  const rafRef = useRef<number | null>(null);
  const lastFrameRef = useRef<number>(0);
  const sizeRef = useRef({ width: 0, height: 0 });
  const activeRef = useRef(false);
  const drawRef = useRef<(now: number) => void>(() => {});

  const showOverlay = landmarksVisible && permission === "granted";

  // On-device tracking drives the skeleton so it follows the body with no
  // network delay. Server landmarks are the automatic fallback.
  const localStatus = useLocalPose(videoRef, showOverlay, mirror, (lms) =>
    ingestLocal(lms),
  );
  const localReady = localStatus === "ready";

  const active = localReady
    ? showOverlay
    : showOverlay && poseDetected && landmarks.length > 0;
  activeRef.current = active;

  // Keep the canvas backing store in sync with its CSS size (only on resize,
  // never per pose update).
  useEffect(() => {
    const canvas = landmarkCanvasRef.current;
    if (!canvas) return;
    const resize = () => {
      const bounds = canvas.getBoundingClientRect();
      const width = Math.max(1, Math.round(bounds.width));
      const height = Math.max(1, Math.round(bounds.height));
      const pixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.round(width * pixelRatio);
      canvas.height = Math.round(height * pixelRatio);
      sizeRef.current = { width, height };
      const ctx = canvas.getContext("2d");
      ctx?.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
      if (activeRef.current) schedule();
    };
    resize();
    const observer =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
    observer?.observe(canvas);
    return () => observer?.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const schedule = () => {
    if (rafRef.current === null) {
      rafRef.current = requestAnimationFrame((t) => drawRef.current(t));
    }
  };

  const clearOverlay = () => {
    pointsRef.current = [];
    lastUpdateRef.current = 0;
    const canvas = landmarkCanvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (canvas && ctx) {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.restore();
    }
  };

  const ingest = (source: ReadonlyArray<LocalLandmark | PoseLandmark>) => {
    const now = performance.now();
    const dt = lastUpdateRef.current
      ? Math.min(0.25, Math.max(0.001, (now - lastUpdateRef.current) / 1000))
      : 0;
    lastUpdateRef.current = now;
    const tracked = pointsRef.current;
    for (let i = 0; i < source.length; i += 1) {
      const lm = source[i];
      const t = (tracked[i] ??= newTracked());
      const ok =
        lm &&
        Number.isFinite(lm.x) &&
        Number.isFinite(lm.y) &&
        (lm.visibility ?? 1) >= MIN_VISIBILITY;
      if (!ok) {
        t.visible = false;
        t.seen = false; // re-snap when it comes back instead of sliding in
        t.fx = new OneEuro();
        t.fy = new OneEuro();
        continue;
      }
      const x = Math.min(1, Math.max(0, lm.x));
      const y = Math.min(1, Math.max(0, lm.y));
      t.tx = t.fx.filter(x, dt);
      t.ty = t.fy.filter(y, dt);
      if (!t.seen) {
        t.dx = t.tx;
        t.dy = t.ty;
        t.seen = true;
      }
      t.visible = true;
    }
    schedule();
  };

  // Called by the on-device tracker for every camera frame.
  const ingestLocal = (lms: LocalLandmark[] | null) => {
    if (!activeRef.current) return;
    if (lms) ingest(lms);
    else clearOverlay();
  };

  // Server landmarks: only used when on-device tracking isn't available.
  useEffect(() => {
    if (localReady) return;
    if (!active) {
      clearOverlay();
      return;
    }
    ingest(landmarks);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [landmarks, active, localReady]);

  // Overlay turned off (or camera stopped): wipe whatever was drawn.
  useEffect(() => {
    if (!showOverlay) clearOverlay();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showOverlay]);

  drawRef.current = (now: number) => {
    rafRef.current = null;
    const canvas = landmarkCanvasRef.current;
    const ctx = canvas?.getContext("2d", { alpha: true });
    if (!canvas || !ctx || !activeRef.current) return;

    const { width, height } = sizeRef.current;
    if (!width || !height) return;

    const dtMs = lastFrameRef.current
      ? Math.min(100, now - lastFrameRef.current)
      : 16;
    lastFrameRef.current = now;
    const k = 1 - Math.exp(-dtMs / EASE_TIME_CONSTANT_MS);

    const tracked = pointsRef.current;
    let moving = false;
    for (let i = 0; i < tracked.length; i += 1) {
      const t = tracked[i];
      if (!t || !t.visible) continue;
      const ex = t.tx - t.dx;
      const ey = t.ty - t.dy;
      if (Math.abs(ex) > SETTLE_EPSILON || Math.abs(ey) > SETTLE_EPSILON) {
        t.dx += ex * k;
        t.dy += ey * k;
        moving = true;
      } else {
        t.dx = t.tx;
        t.dy = t.ty;
      }
    }

    const video = videoRef.current;
    const videoAspect =
      video?.videoWidth && video?.videoHeight
        ? video.videoWidth / video.videoHeight
        : 16 / 9;
    const containerAspect = width / height;
    const contentWidth =
      containerAspect > videoAspect ? height * videoAspect : width;
    const contentHeight =
      containerAspect > videoAspect ? height : width / videoAspect;
    const left = (width - contentWidth) / 2;
    const top = (height - contentHeight) / 2;

    // The tracking frame is mirrored in useCamera before it is sent to the
    // backend, and the preview is mirrored with CSS, so coordinates already
    // match the displayed preview.
    const px = (t: TrackedPoint) => left + t.dx * contentWidth;
    const py = (t: TrackedPoint) => top + t.dy * contentHeight;

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.restore();

    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    // Build both strokes as single paths: 2 stroke() calls instead of ~64.
    ctx.beginPath();
    for (const [a, b] of POSE_CONNECTIONS) {
      const from = tracked[a];
      const to = tracked[b];
      if (!from?.visible || !to?.visible) continue;
      ctx.moveTo(px(from), py(from));
      ctx.lineTo(px(to), py(to));
    }
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = "rgba(7, 12, 12, 0.8)";
    ctx.stroke();
    ctx.lineWidth = 1.35;
    ctx.strokeStyle = "rgba(214, 255, 52, 0.98)";
    ctx.stroke();

    ctx.beginPath();
    for (let i = 0; i < tracked.length; i += 1) {
      const t = tracked[i];
      if (!t?.visible) continue;
      const x = px(t);
      const y = py(t);
      ctx.moveTo(x + 4.4, y);
      ctx.arc(x, y, 4.4, 0, Math.PI * 2);
    }
    ctx.fillStyle = "rgba(7, 12, 12, 0.9)";
    ctx.fill();
    ctx.beginPath();
    for (let i = 0; i < tracked.length; i += 1) {
      const t = tracked[i];
      if (!t?.visible) continue;
      const x = px(t);
      const y = py(t);
      ctx.moveTo(x + 2.7, y);
      ctx.arc(x, y, 2.7, 0, Math.PI * 2);
    }
    ctx.fillStyle = "rgba(214, 255, 52, 1)";
    ctx.fill();

    if (moving) {
      schedule();
    } else {
      lastFrameRef.current = 0;
    }
  };

  useEffect(
    () => () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    },
    [],
  );

  return (
    <div
      className={cn(
        "relative w-full h-full bg-[#11110f] overflow-hidden flex items-center justify-center",
        className,
      )}
    >
      {/* Single video element — always in DOM so the ref stays stable and the stream is always attached */}
      <video
        ref={videoRef}
        className={cn(
          "w-full h-full object-contain transition-opacity duration-300",
          mirror && "scale-x-[-1]",
          permission === "granted" ? "opacity-100" : "opacity-0",
        )}
        playsInline
        muted
        autoPlay
      />

      <canvas
        ref={landmarkCanvasRef}
        className="pointer-events-none absolute inset-0 z-20 h-full w-full"
        aria-label="Live body landmarks"
      />

      {permission === "granted" &&
        poseDetected &&
        angleAnnotation &&
        Number.isFinite(angleAnnotation.value) && (
          <div
            data-testid="camera-angle-annotation"
            aria-label={`${angleAnnotation.label}: ${Math.round(angleAnnotation.value)} degrees`}
            className="absolute right-3 top-3 z-30 rounded-lg border border-white/10 bg-[#10151d]/85 px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-slate-300 shadow-lg backdrop-blur"
          >
            <span>{angleAnnotation.label}</span>
            <span className="ml-2 font-mono text-sm text-primary">
              {Math.round(angleAnnotation.value)}°
            </span>
          </div>
        )}

      {/* Hidden canvas for capturing frames */}
      <canvas ref={canvasRef} className="hidden absolute" />

      {/* Overlay states */}
      {permission === "idle" && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-[linear-gradient(145deg,hsl(var(--primary)/.12),hsl(222_43%_6%/.93))] text-center px-8">
          <div className="signal-pulse flex h-16 w-16 items-center justify-center rounded-2xl border border-primary/30 bg-primary/10">
            <Camera className="w-7 h-7 text-primary" />
          </div>
          <div>
            <p className="text-sm font-bold tracking-wide text-slate-100">
              Camera ready when you are
            </p>
            <p className="text-xs text-slate-400 mt-1">
              Your camera starts after the countdown.
            </p>
          </div>
          <div className="mt-2 flex items-center gap-2 text-[10px] font-bold uppercase tracking-[.2em] text-primary/75">
            <ShieldCheck className="h-3.5 w-3.5" /> Private session
          </div>
        </div>
      )}

      {permission === "pending" && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-[#071116]/75 text-slate-300 backdrop-blur-sm">
          <div className="relative flex h-20 w-20 items-center justify-center rounded-full border border-primary/35">
            <Loader2 className="h-8 w-8 animate-spin text-primary" />
            <span className="absolute inset-2 rounded-full border border-primary/15" />
          </div>
          <p className="text-xs font-semibold tracking-[.2em] uppercase">
            Locking camera position
          </p>
        </div>
      )}

      {permission === "denied" && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-center px-8">
          <AlertCircle className="w-10 h-10 text-destructive" />
          <p className="text-sm font-bold uppercase tracking-wide text-destructive">
            Camera Access Denied
          </p>
          <p className="text-xs text-muted-foreground leading-relaxed">
            Allow camera permissions in your browser settings and refresh.
          </p>
        </div>
      )}

      {permission === "error" && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3">
          <Camera className="w-10 h-10 text-destructive" />
          <p className="text-sm font-bold uppercase tracking-wide text-destructive">
            Camera Unavailable
          </p>
        </div>
      )}

      {/* The live frame intentionally stays clean. Workout feedback lives below it. */}
    </div>
  );
}

export const CameraPreview = memo(CameraPreviewImpl);
