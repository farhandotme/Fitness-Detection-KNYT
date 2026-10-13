import { useRef } from "react";
import { Hand, Loader2, Minus, Plus, TriangleAlert } from "lucide-react";
import { useHandGestures } from "@/hooks/useHandGestures";
import { useHandCamera } from "@/hooks/useHandCamera";
import {
  getPalmHandler,
  setHandControlEnabled,
  setHandSpeedLevel,
  useHandControlEnabled,
  useHandSpeedLevel,
} from "@/lib/handControl";
import { MAX_SPEED_LEVEL, MIN_SPEED_LEVEL } from "@/lib/handGestures";
import { cn } from "@/lib/utils";

const R = 18;
const C = 2 * Math.PI * R;

/**
 * Global "hand mouse". Mounted once in App, so it works on every page and
 * keeps the model + camera alive across navigation. It owns its own state, so
 * hold-progress updates re-render only this small component.
 */
export function GestureLayer() {
  const enabled = useHandControlEnabled();
  const speedLevel = useHandSpeedLevel();
  const videoRef = useRef<HTMLVideoElement>(null);
  const cursorRef = useRef<HTMLDivElement>(null);
  const dwellRingRef = useRef<SVGCircleElement>(null);

  const { ready: cameraReady, error: cameraError } = useHandCamera(
    enabled,
    videoRef,
  );
  const { status, hold } = useHandGestures({
    enabled,
    cameraReady,
    videoRef,
    cursorRef,
    dwellRingRef,
  });

  const failed = enabled && (status === "error" || !!cameraError);
  const starting = enabled && !failed && !(status === "ready" && cameraReady);

  return (
    <>
      {/* Hidden camera feed for hand tracking (must stay in the DOM). */}
      <video
        ref={videoRef}
        playsInline
        muted
        autoPlay
        aria-hidden
        className="pointer-events-none fixed left-0 top-0 h-px w-px opacity-0"
      />

      {/* ✋ Hold-to-confirm ring (page palm action, e.g. pause / resume) */}
      {enabled && hold > 0 && (
        <div
          className="pointer-events-none fixed left-1/2 top-24 z-90 flex -translate-x-1/2 flex-col items-center gap-2"
          aria-live="polite"
        >
          <div className="relative flex h-24 w-24 items-center justify-center rounded-full border border-white/10 bg-[#11110f]/85 shadow-2xl shadow-black/40 backdrop-blur-md">
            <svg
              viewBox="0 0 48 48"
              className="absolute inset-0 h-full w-full -rotate-90 p-1.5"
            >
              <circle
                cx="24"
                cy="24"
                r={R}
                fill="none"
                strokeWidth="3"
                className="stroke-white/10"
              />
              <circle
                cx="24"
                cy="24"
                r={R}
                fill="none"
                strokeWidth="3"
                strokeLinecap="round"
                className="stroke-primary"
                strokeDasharray={C}
                strokeDashoffset={C * (1 - hold)}
              />
            </svg>
            <Hand className="h-9 w-9 text-primary" />
          </div>
          <span className="rounded-full bg-[#11110f]/85 px-3 py-1 text-[10px] font-black uppercase tracking-[.2em] text-primary">
            {getPalmHandler()?.label ?? "Hold…"}
          </span>
        </div>
      )}

      {/* ☝ The mouse dot. Moved directly via ref; ring fills while dwelling. */}
      <div
        ref={cursorRef}
        className="pointer-events-none fixed left-0 top-0 z-100 opacity-0"
        style={{
          willChange: "transform",
          // Position is eased every display frame by the gesture loop; a CSS
          // transform transition on top would only add lag.
          transition: "opacity 150ms ease-out",
        }}
        aria-hidden
      >
        <div className="relative h-11 w-11 -translate-x-1/2 -translate-y-1/2">
          <svg
            viewBox="0 0 48 48"
            className="absolute inset-0 h-full w-full -rotate-90"
          >
            <circle
              cx="24"
              cy="24"
              r={R}
              fill="rgba(17,17,15,.45)"
              strokeWidth="3"
              className="stroke-white/50"
            />
            <circle
              ref={dwellRingRef}
              cx="24"
              cy="24"
              r={R}
              fill="none"
              strokeWidth="3.5"
              strokeLinecap="round"
              className="stroke-primary"
              strokeDasharray={C}
              style={{ strokeDashoffset: C }}
            />
          </svg>
          <span className="absolute left-1/2 top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary shadow-[0_0_14px_hsl(var(--primary)/.9)]" />
        </div>
      </div>

      {/* On/off + status (a real button, so touch/mouse can switch it on) and
          the hand cursor + scroll speed ("DPI") control. */}
      <div className="fixed right-4 top-20 z-50 flex max-w-[calc(100vw-2rem)] flex-wrap items-center justify-end gap-2">
        <button
          type="button"
          onClick={() => setHandControlEnabled(!enabled)}
          aria-pressed={enabled}
          data-testid="button-toggle-hand-control"
          title={
            failed
              ? (cameraError ?? "Hand model failed to load")
              : enabled && !starting
                ? "Point and hold to move the cursor and click"
                : undefined
          }
          className={cn(
            "flex items-center gap-2 rounded-full border px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest backdrop-blur-md transition-colors",
            failed
              ? "border-accent/30 bg-accent/10 text-accent"
              : enabled
                ? "border-primary/35 bg-[#11110f]/80 text-primary"
                : "border-white/10 bg-[#11110f]/80 text-slate-400 hover:text-primary",
          )}
        >
          {failed ? (
            <TriangleAlert className="h-3.5 w-3.5" />
          ) : starting ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Hand className="h-3.5 w-3.5" />
          )}
          {!enabled && "Hand control off"}
          {enabled && failed && (cameraError ?? "Hand control unavailable")}
          {enabled && starting && "Starting hand control…"}
          {enabled && !failed && !starting && "Hand control on"}
        </button>

        {enabled && !failed && (
          <div
            className="flex items-center gap-1 rounded-full border border-white/10 bg-[#11110f]/80 px-1.5 py-1 text-[10px] font-bold uppercase tracking-widest text-slate-400 backdrop-blur-md"
            title="Hand cursor & scroll speed"
          >
            <button
              type="button"
              aria-label="Slower hand cursor"
              data-testid="button-hand-speed-down"
              disabled={speedLevel <= MIN_SPEED_LEVEL}
              onClick={() => setHandSpeedLevel(speedLevel - 1)}
              className="flex h-6 w-6 items-center justify-center rounded-full hover:text-primary disabled:opacity-30"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <span className="min-w-18 text-center text-primary">
              Speed {speedLevel}/{MAX_SPEED_LEVEL}
            </span>
            <button
              type="button"
              aria-label="Faster hand cursor"
              data-testid="button-hand-speed-up"
              disabled={speedLevel >= MAX_SPEED_LEVEL}
              onClick={() => setHandSpeedLevel(speedLevel + 1)}
              className="flex h-6 w-6 items-center justify-center rounded-full hover:text-primary disabled:opacity-30"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>
    </>
  );
}
