import { AlertTriangle, CheckCircle2, Dumbbell, MoveUp, XCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import { useHeldValue, useThrottledValue } from "@/hooks/useStableDisplay";
import {
  ZONE_STYLE,
  describeGuide,
  type FormArmView,
  type FormView,
  type FormZone,
} from "@/utils/formZone";

/** Share of the track (from the top) that is the green target band. */
const TARGET_BAND = 8;

function ZoneIcon({ zone, className }: { zone: FormZone; className?: string }) {
  if (zone === "green") return <CheckCircle2 className={className} />;
  if (zone === "red") return <XCircle className={className} />;
  if (zone === "yellow") return <AlertTriangle className={className} />;
  if (zone === "ready") return <MoveUp className={className} />;
  return <Dumbbell className={className} />;
}

function RangeGauge({ arm }: { arm: FormArmView }) {
  const g = arm.guide;
  const style = ZONE_STYLE[g.zone];
  const progress = Math.max(0, Math.min(1, g.progress ?? 0));
  const atTarget = progress >= 0.999;
  const fillPct = atTarget ? 100 : progress * (100 - TARGET_BAND);
  const peak = Math.max(0, Math.min(1, g.peak_progress ?? 0));
  const peakPct = peak >= 0.999 ? 100 : peak * (100 - TARGET_BAND);
  const toGo = g.degrees_to_target != null ? Math.ceil(g.degrees_to_target) : null;

  return (
    <div className="flex h-full flex-col items-center gap-1.5" data-testid={`gauge-${arm.key}`}>
      {arm.label && (
        <span className="text-[10px] font-black tracking-widest text-white/80 drop-shadow">{arm.label}</span>
      )}
      <div className="relative w-7 flex-1 overflow-hidden rounded-full border border-white/25 bg-black/55 backdrop-blur-sm">
        {/* target band */}
        <div
          className={cn(
            "absolute inset-x-0 top-0 border-b border-dashed transition-colors duration-200",
            atTarget ? "border-emerald-200 bg-emerald-400/45" : "border-emerald-300/70 bg-emerald-400/20",
          )}
          style={{ height: `${TARGET_BAND}%` }}
        />
        {/* live fill */}
        <div
          className={cn("absolute inset-x-0 bottom-0 transition-[height,background-color] duration-150 ease-out", style.fill)}
          style={{ height: `${fillPct}%`, opacity: g.zone === "idle" ? 0.35 : 0.92 }}
        />
        {/* best reach this rep */}
        {peak > 0.02 && g.zone !== "idle" && (
          <div
            className="absolute inset-x-0 h-0.5 bg-white/90 shadow-[0_0_6px_rgba(255,255,255,.8)]"
            style={{ bottom: `calc(${peakPct}% - 1px)` }}
          />
        )}
      </div>
      <span className={cn("min-h-[14px] font-mono text-[10px] font-bold tabular-nums drop-shadow", style.text)}>
        {g.zone === "idle" || g.zone === "ready" ? "" : atTarget ? "✓" : toGo !== null ? `${toGo}°` : ""}
      </span>
    </div>
  );
}

export function FormZoneOverlay({ view: liveView, className }: { view: FormView; className?: string }) {
  // Zone colour + banner text are held on screen briefly (red shows at once)
  // so an angle hovering around the target cannot strobe green/yellow.
  const held = useHeldValue(liveView, 350, {
    keyOf: (v) => `${v.zone}:${v.primaryLabel ?? ""}:${v.primary.phase ?? ""}:${v.primary.flaws?.join(",") ?? ""}`,
    urgent: (v) => v.zone === "red",
  });
  const view = useThrottledValue(held, 150);
  const style = ZONE_STYLE[view.zone];
  const { title, detail } = describeGuide(view);
  const active = view.zone !== "idle";

  return (
    <div className={cn("pointer-events-none absolute inset-0 z-20", className)} data-testid="form-zone-overlay" data-zone={view.zone}>
      {/* Zone glow around the whole camera frame */}
      <div
        className={cn("absolute inset-0 rounded-[inherit] transition-all duration-200", view.zone === "red" && "animate-pulse")}
        style={{
          boxShadow: active
            ? `inset 0 0 0 4px rgba(${style.solid},.9), inset 0 0 70px rgba(${style.solid},.28)`
            : "inset 0 0 0 2px rgba(255,255,255,.08)",
        }}
      />

      {/* Status banner */}
      <div className="absolute inset-x-0 top-3 flex justify-center px-14">
        {/* Fixed-size banner: text is truncated, the box never resizes. Only
            the colour/icon change when the zone changes. */}
        <div
          className={cn(
            "flex h-[52px] w-[min(100%,26rem)] items-center gap-2.5 overflow-hidden rounded-2xl border bg-black/60 px-3.5 backdrop-blur-md transition-colors duration-200",
            style.border,
          )}
          data-testid="form-zone-banner"
        >
          <ZoneIcon zone={view.zone} className={cn("h-5 w-5 shrink-0 transition-colors duration-200", style.text)} />
          <div className="min-w-0 flex-1">
            <p className={cn("truncate text-[13px] font-black uppercase leading-tight tracking-wide transition-colors duration-200", style.text)}>{title}</p>
            <p className="truncate text-[11px] leading-tight text-slate-200/90">{detail}</p>
          </div>
        </div>
      </div>

      {/* Range gauges */}
      <div className="absolute bottom-[12%] right-3 top-[22%] flex gap-2.5">
        <div className="flex h-full flex-col items-center">
          <span className="mb-1 text-[8px] font-black uppercase tracking-[.18em] text-emerald-300 drop-shadow">Target</span>
          <div className="flex min-h-0 flex-1 gap-2.5">
            {liveView.arms.map((arm) => (
              <RangeGauge key={arm.key} arm={arm} />
            ))}
          </div>
        </div>
      </div>

      {/* Legend */}
      <div className="absolute bottom-3 left-3 flex items-center gap-1.5 rounded-full border border-white/10 bg-black/55 px-2.5 py-1 backdrop-blur-sm">
        {(["green", "yellow", "red"] as const).map((z) => (
          <span key={z} className="flex items-center gap-1 text-[9px] font-bold uppercase tracking-wider text-slate-300">
            <span className={cn("h-2 w-2 rounded-full", ZONE_STYLE[z].fill)} />
            {z === "green" ? "Correct" : z === "yellow" ? "Adjust" : "Not counted"}
          </span>
        ))}
      </div>
    </div>
  );
}
