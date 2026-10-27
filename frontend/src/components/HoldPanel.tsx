import React from "react";
import { HoldData } from "@/hooks/useExerciseSocket";
import { motion } from "framer-motion";
import { cn } from "@/lib/utils";
import { formatTime } from "@/utils/formatTime";
import { AngleProgress } from "@/components/AngleProgress";
import { getPrimaryAngle } from "@/utils/angleTelemetry";
import { useHeldValue, useThrottledValue } from "@/hooks/useStableDisplay";

interface HoldPanelProps {
  data: HoldData;
  exerciseName: string;
  /** Dense two-column layout used by the live session page so everything fits on one screen. */
  compact?: boolean;
}

function DataCell({
  label,
  value,
  highlight = false,
  compact = false,
}: {
  compact?: boolean;
  label: string;
  value: React.ReactNode;
  highlight?: boolean;
}) {
  const safeValue =
    typeof value === "number" && !Number.isFinite(value) ? "—" : value;
  // Fixed height + truncation: a long value can never grow or wrap the cell.
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col justify-center overflow-hidden rounded-lg border border-[#1e2530] bg-[#0d1117]",
        compact
          ? "h-[50px] gap-1 px-3 [@media(max-height:760px)]:h-[44px] [@media(max-height:700px)]:h-[40px]"
          : "h-[60px] gap-1.5 px-3",
      )}
    >
      <span className="truncate text-[10px] font-bold uppercase tracking-widest text-[#4a5568]">{label}</span>
      <span
        className={cn(
          "block truncate font-mono text-sm font-bold leading-none tabular-nums",
          highlight ? "text-primary" : "text-[#e2e8f0]",
        )}
      >
        {safeValue ?? "—"}
      </span>
    </div>
  );
}

function holdStateBadge(state: string) {
  if (state === "holding")
    return "bg-primary/10 text-primary border-primary/25";
  if (state === "broken") return "bg-red-500/20 text-red-400 border-red-500/30";
  return "bg-[#1e2530] text-[#94a3b8] border-[#1e2530]";
}

export function HoldPanel({ data, exerciseName, compact = false }: HoldPanelProps) {
  const holdSeconds = Number.isFinite(data.hold_seconds) ? data.hold_seconds : 0;
  const target = Number.isFinite(data.target_seconds) && data.target_seconds! > 0 ? data.target_seconds! : 1;
  const progress = Math.min((holdSeconds / target) * 100, 100);
  const isHolding = data.hold_state === "holding";
  const angleTelemetry = getPrimaryAngle(data);

  // Stable display: hold messages long enough to read, refresh numbers at ~5 Hz.
  const cueRaw =
    data.framing_message ||
    (data.posture_messages && data.posture_messages.length > 0 ? data.posture_messages[0] : null) ||
    null;
  const cueKind: "framing" | "ok" | "warn" | "none" = !cueRaw
    ? "none"
    : data.framing_message
      ? "framing"
      : data.posture_ok
        ? "ok"
        : "warn";
  const cue = useHeldValue({ text: cueRaw, kind: cueKind }, 1100, {
    keyOf: (v) => `${v.kind}:${v.text ?? ""}`,
  });
  const feedbackRaw = !data.pose_detected
    ? "No person detected — step into frame."
    : data.feedback
      ? data.feedback
      : !data.calibrated
        ? "Calibrating your form baseline…"
        : isHolding
          ? "Great — keep holding strong."
          : "Hold the position to begin tracking.";
  const feedbackText = useHeldValue(feedbackRaw, 1100);
  const live = useThrottledValue(
    {
      angle: angleTelemetry,
      formScore: data.form_score,
      alignment: data.alignment_angle,
      knee: data.knee_angle,
      elapsed: data.elapsed_time,
      posture: data.posture_ok ? "OK" : data.posture_issues.length ? data.posture_issues.join(", ") : "—",
    },
    200,
  );

  const header = (
    <>
      <div className="flex h-6 shrink-0 items-center justify-between gap-2">
        <span className="min-w-0 truncate text-[10px] font-bold tracking-widest uppercase text-[#4a5568]">
          {exerciseName}
        </span>
        <span
          className={cn(
            "shrink-0 text-[10px] font-black tracking-widest uppercase px-2.5 py-1 rounded border",
            holdStateBadge(data.hold_state),
          )}
        >
          {data.hold_state.replace(/_/g, " ")}
        </span>
      </div>
    </>
  );
  const timer = (
    <>
      <div
        className={cn(
          "border rounded-xl p-4 relative overflow-hidden transition-colors duration-500",
          "flex flex-col justify-center",
          compact ? "h-full [@media(max-height:760px)]:p-3" : "h-[170px]",
          isHolding
            ? "bg-primary/[.05] border-primary/20"
            : "bg-[#0d1117] border-[#1e2530]",
        )}
      >
        <div
          className={cn(
            "absolute bottom-0 left-0 transition-all duration-1000 ease-linear",
            isHolding ? "bg-primary/10" : "bg-[#1e2530]/40",
          )}
          style={{ width: `${progress}%`, height: "100%" }}
        />
        <div className="relative z-10 flex items-end gap-3">
          <motion.span
            animate={{ scale: isHolding ? [1, 1.01, 1] : 1 }}
            transition={{ repeat: isHolding ? Infinity : 0, duration: 1 }}
            className={cn("font-black font-mono text-white leading-none tabular-nums", compact ? "text-6xl [@media(max-height:760px)]:text-5xl [@media(max-height:700px)]:text-4xl" : "text-7xl")}
          >
            {formatTime(holdSeconds)}
          </motion.span>
          <div className="pb-1 flex flex-col">
            {Number.isFinite(data.target_seconds) && data.target_seconds! > 0 && (
              <span className="text-2xl font-bold font-mono text-[#4a5568]">
                / {formatTime(data.target_seconds!)}
              </span>
            )}
            <span className="text-[10px] text-[#4a5568] uppercase tracking-widest">
              hold time
            </span>
          </div>
          <div className="ml-auto min-w-[56px] pb-1 text-right">
            <div className="text-2xl font-bold font-mono tabular-nums text-primary">
              {Number.isFinite(live.formScore) ? Math.round(live.formScore!) : "—"}
            </div>
            <div className="text-[10px] text-[#4a5568] uppercase tracking-widest">
              form score
            </div>
          </div>
        </div>

        {/* Progress bar */}
        <div className="mt-3">
          <div className="h-1.5 bg-[#1e2530] rounded-full overflow-hidden">
            <div
              className={cn(
                "h-full rounded-full transition-all duration-1000",
                isHolding ? "bg-primary" : "bg-[#2d3748]",
              )}
              style={{ width: `${progress}%` }}
            />
          </div>
        </div>
        <div className="relative z-10 h-[40px]">
          <AngleProgress
            value={live.angle ? live.angle.value : NaN}
            label={live.angle ? live.angle.label : "Movement angle"}
          />
        </div>
      </div>
    </>
  );
  const dataGrid = (
    <div className="grid grid-cols-3 gap-2">
      <DataCell compact={compact} label="Best streak" value={formatTime(data.best_streak_seconds)} highlight />
      <DataCell compact={compact} label="Breaks" value={data.break_count} />
      <DataCell
        compact={compact}
        label="Hold quality"
        value={data.hold_quality ? data.hold_quality.replace(/_/g, " ").toUpperCase() : "—"}
        highlight={data.hold_quality === "good"}
      />
      <DataCell compact={compact} label="Posture" value={live.posture} highlight={data.posture_ok} />
      <DataCell compact={compact} label="Good seconds" value={formatTime(data.good_seconds)} />
      <DataCell compact={compact} label="Flawed seconds" value={formatTime(data.flawed_seconds)} />
      <DataCell compact={compact} label="Current streak" value={formatTime(data.current_streak_seconds)} />
      <DataCell
        compact={compact}
        label="Avg form score"
        value={data.avg_form_score !== null && data.avg_form_score !== undefined ? `${Math.round(data.avg_form_score)}/100` : "—"}
      />
      <DataCell compact={compact} label="Calibrated" value={data.calibrated ? "YES" : "NO"} highlight={data.calibrated} />
      <DataCell
        compact={compact}
        label="Elapsed"
        value={Number.isFinite(live.elapsed) ? `${Math.round(live.elapsed)}s` : "—"}
      />
      <DataCell compact={compact} label="Active side" value={data.active_side ? data.active_side.toUpperCase() : "—"} />
      <DataCell
        compact={compact}
        label="Angle"
        value={
          typeof live.alignment === "number" && Number.isFinite(live.alignment)
            ? `${Math.round(live.alignment)}°`
            : typeof live.knee === "number" && Number.isFinite(live.knee)
              ? `${Math.round(live.knee)}°`
              : "—"
        }
      />
    </div>
  );
  // One message at a time in a fixed-height slot; long text is clamped.
  const cues = (
    <div className="flex shrink-0 flex-col gap-1">
      <span className="text-[10px] font-bold uppercase tracking-widest text-[#4a5568]">Posture checks</span>
      <div
        className={cn(
          "flex h-[42px] items-center overflow-hidden rounded-lg border px-3 text-xs leading-4 transition-colors duration-200",
          cue.kind === "framing" && "border-blue-500/20 bg-blue-500/10 text-blue-300",
          cue.kind === "ok" && "border-primary/20 bg-primary/10 text-primary",
          cue.kind === "warn" && "border-amber-500/20 bg-amber-500/10 text-amber-300",
          cue.kind === "none" && "border-white/5 bg-white/[.02] text-slate-600",
        )}
      >
        <p className="line-clamp-2 break-words">{cue.text ?? "No posture issues"}</p>
      </div>
    </div>
  );
  const feedback = (
    <div
      className={cn(
        "flex min-h-0 flex-col overflow-hidden rounded-xl border border-[#1e2530] bg-[#0d1117] p-3",
        compact ? "flex-1 [@media(max-height:760px)]:p-2" : "h-[92px]",
      )}
    >
      <span className="mb-1 block shrink-0 text-[10px] font-bold uppercase tracking-widest text-[#4a5568]">
        Coach Feedback
      </span>
      <p className="line-clamp-3 break-words text-xs leading-4 text-[#94a3b8] [@media(max-height:760px)]:line-clamp-2">
        {feedbackText}
      </p>
    </div>
  );

  if (compact) {
    return (
      <div className="flex flex-col gap-3 [@media(max-height:760px)]:gap-2">
        <div className="grid h-[196px] grid-cols-2 gap-3 [@media(max-height:760px)]:h-[164px] [@media(max-height:760px)]:gap-2 [@media(max-height:700px)]:h-[150px]">
          {timer}
          <div className="flex h-full min-h-0 min-w-0 flex-col gap-2">
            {header}
            {cues}
            {feedback}
          </div>
        </div>
        {dataGrid}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {header}
      {timer}
      {dataGrid}
      {cues}
      {feedback}
    </div>
  );
}
