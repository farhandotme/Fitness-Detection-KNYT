import { cn } from "@/lib/utils";
import { Target } from "lucide-react";
import { useHeldValue, useThrottledValue } from "@/hooks/useStableDisplay";
import {
  ZONE_STYLE,
  describeEvent,
  describeGuide,
  type FormEvent,
  type FormView,
} from "@/utils/formZone";

function barColor(event: FormEvent) {
  if (event.kind === "rejected") return ZONE_STYLE.red.fill;
  if (event.kind === "counted_flawed") return ZONE_STYLE.yellow.fill;
  return ZONE_STYLE.green.fill;
}

export function FormCoachPanel({
  view: liveView,
  events,
  targetReps,
  compact = false,
}: {
  view: FormView;
  events: FormEvent[];
  targetReps?: number | null;
  compact?: boolean;
}) {
  const held = useHeldValue(liveView, 350, {
    keyOf: (v) => `${v.zone}:${v.primaryLabel ?? ""}:${v.primary.phase ?? ""}:${v.primary.flaws?.join(",") ?? ""}`,
    urgent: (v) => v.zone === "red",
  });
  const view = useThrottledValue(held, 150);
  const style = ZONE_STYLE[view.zone];
  const { title, detail } = describeGuide(view);
  const clean = events.filter((e) => e.kind === "counted").length;
  const flawed = events.filter((e) => e.kind === "counted_flawed").length;
  const rejected = events.filter((e) => e.kind === "rejected").length;
  const counted = events.filter((e) => e.kind !== "rejected");
  const avgReach = counted.length
    ? Math.round((counted.reduce((s, e) => s + e.peak_progress, 0) / counted.length) * 100)
    : null;
  const lastEvent = events.at(-1);
  const slots = Math.max(targetReps ?? 0, events.length, 1);

  return (
    <section
      data-testid="form-coach-panel"
      className="shrink-0 rounded-xl border border-white/10 bg-[#101d26] p-3"
    >
      <div className="flex items-center justify-between">
        <span className="text-[10px] font-bold uppercase tracking-widest text-slate-500">Form coach</span>
        {avgReach !== null && (
          <span className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-widest text-slate-400">
            <Target className="h-3 w-3 text-emerald-300" /> Avg reach {avgReach}%
          </span>
        )}
      </div>

      {/* Current instruction */}
      <div className={cn("mt-2 h-[58px] overflow-hidden rounded-lg border px-3 py-2 transition-colors duration-200", style.bg, style.border)}>
        <div className="flex items-center gap-2">
          <span className={cn("h-2.5 w-2.5 shrink-0 rounded-full transition-colors duration-200", style.fill, view.zone === "red" && "animate-pulse")} />
          <p className={cn("truncate text-sm font-black uppercase tracking-wide", style.text)}>{title}</p>
        </div>
        <p className="mt-0.5 truncate pl-[18px] text-xs text-slate-300">{detail}</p>
      </div>

      {/* Range per arm */}
      <div className={cn("mt-3 flex flex-col gap-2", compact && "gap-1.5")}>
        {liveView.arms.map((arm) => {
          const pct = Math.round(Math.max(0, Math.min(1, arm.guide.progress ?? 0)) * 100);
          const s = ZONE_STYLE[arm.guide.zone];
          return (
            <div key={arm.key} className="flex items-center gap-2">
              <span className="w-10 text-[10px] font-bold uppercase tracking-widest text-slate-500">
                {arm.key === "single" ? "Range" : arm.key === "left" ? "Left" : "Right"}
              </span>
              <div className="relative h-2.5 flex-1 overflow-hidden rounded-full bg-white/10">
                <div className={cn("h-full rounded-full transition-[width,background-color] duration-150", s.fill)} style={{ width: `${pct}%` }} />
                <div className="absolute inset-y-0 right-0 w-px bg-emerald-300/80" />
              </div>
              <span className={cn("w-9 text-right font-mono text-xs font-bold tabular-nums", s.text)}>{pct}%</span>
            </div>
          );
        })}
      </div>

      {/* Per-rep reach */}
      <div className="mt-3">
        <div className="flex items-center justify-between">
          <span className="text-[10px] font-bold uppercase tracking-widest text-slate-500">Rep reach this set</span>
          <span className="shrink-0 text-[10px] font-bold tabular-nums text-slate-400">
            <span className="text-emerald-300">{clean}</span> clean ·{" "}
            <span className="text-amber-300">{flawed}</span> flaw ·{" "}
            <span className="text-red-300">{rejected}</span> missed
          </span>
        </div>
        <div className="relative mt-2 flex h-14 items-end gap-1 border-t border-dashed border-emerald-300/40 pt-0.5" data-testid="rep-reach-bars">
          {Array.from({ length: slots }, (_, i) => {
            const ev = events[i];
            return (
              <div key={i} className="flex h-full flex-1 items-end" title={ev ? describeEvent(ev) : `Rep ${i + 1}`}>
                {ev ? (
                  <div
                    className={cn("w-full rounded-t-sm transition-all duration-300", barColor(ev))}
                    style={{ height: `${Math.max(8, ev.peak_progress * 100)}%` }}
                  />
                ) : (
                  <div className="h-1 w-full rounded-sm bg-white/10" />
                )}
              </div>
            );
          })}
        </div>
        <p className="mt-1.5 h-4 truncate text-[11px] text-slate-400">
          {lastEvent
            ? describeEvent(lastEvent)
            : "Each bar is one rep. Aim to reach the green line every time."}
        </p>
      </div>
    </section>
  );
}
