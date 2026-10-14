import React from "react";
import { HoldData } from "@/hooks/useExerciseSocket";
import { motion } from "framer-motion";
import { cn } from "@/lib/utils";
import { formatTime } from "@/utils/formatTime";
import { AngleProgress } from "@/components/AngleProgress";
import { getPrimaryAngle } from "@/utils/angleTelemetry";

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
  return (
    <div className={cn("bg-[#0d1117] border border-[#1e2530] rounded-lg flex flex-col", compact ? "min-w-0 px-3 py-2 gap-1 [@media(max-height:760px)]:py-1.5 [@media(max-height:760px)]:gap-0.5 [@media(max-height:700px)]:!py-1" : "p-3 gap-1.5")}>
      <span className="text-[10px] font-bold tracking-widest uppercase text-[#4a5568]">
        {label}
      </span>
      <span
        className={cn(
          "text-sm font-bold font-mono leading-none",
          compact && "truncate",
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

  const header = (
    <>
      <div className="flex items-center justify-between">
        <span className="text-[10px] font-bold tracking-widest uppercase text-[#4a5568]">
          {exerciseName}
        </span>
        <span
          className={cn(
            "text-[10px] font-black tracking-widest uppercase px-2.5 py-1 rounded border",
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
          compact && "flex flex-col justify-center [@media(max-height:760px)]:p-3",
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
          {Number.isFinite(data.form_score) && (
            <div className="ml-auto pb-1 text-right">
              <div className="text-2xl font-bold font-mono text-primary">
                {Math.round(data.form_score!)}
              </div>
              <div className="text-[10px] text-[#4a5568] uppercase tracking-widest">
                form score
              </div>
            </div>
          )}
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
        {angleTelemetry && (
          <AngleProgress
            value={angleTelemetry.value}
            label={angleTelemetry.label}
          />
        )}
      </div>
    </>
  );
  const dataGrid = (
    <>
      <div className={cn("grid gap-2", compact ? "grid-cols-3 xl:grid-cols-4" : "grid-cols-2")}>
        <DataCell
          compact={compact}
          label="Best Streak"
          value={formatTime(data.best_streak_seconds)}
          highlight
        />
        <DataCell compact={compact} label="Breaks" value={data.break_count} />
        <DataCell
          compact={compact}
          label="Hold quality"
          value={data.hold_quality ? data.hold_quality.replace(/_/g, " ").toUpperCase() : "—"}
          highlight={data.hold_quality === "good"}
        />
        <DataCell
          compact={compact}
          label="Posture"
          value={data.posture_ok ? "OK" : data.posture_issues.length ? data.posture_issues.join(", ") : "—"}
          highlight={data.posture_ok}
        />
        <DataCell compact={compact} label="Good Seconds" value={formatTime(data.good_seconds)} />
        <DataCell
          compact={compact}
          label="Flawed Seconds"
          value={formatTime(data.flawed_seconds)}
        />
        <DataCell
          compact={compact}
          label="Current Streak"
          value={formatTime(data.current_streak_seconds)}
        />
        <DataCell
          compact={compact}
          label="Avg Form Score"
          value={
            data.avg_form_score !== null
              ? `${Math.round(data.avg_form_score)}/100`
              : "—"
          }
        />
        <DataCell
          compact={compact}
          label="Calibrated"
          value={data.calibrated ? "YES" : "NO"}
          highlight={data.calibrated}
        />
        <DataCell compact={compact} label="Elapsed" value={Number.isFinite(data.elapsed_time) ? `${Math.round(data.elapsed_time)}s` : "—"} />
        {data.active_side && <DataCell compact={compact} label="Active side" value={data.active_side.toUpperCase()} />}
        {data.alignment_angle !== undefined &&
          data.alignment_angle !== null && (
            <DataCell
          compact={compact}
              label="Alignment Angle"
              value={`${Math.round(data.alignment_angle)}°`}
            />
          )}
        {data.knee_angle !== undefined && data.knee_angle !== null && (
          <DataCell
          compact={compact}
            label="Knee Angle"
            value={`${Math.round(data.knee_angle)}°`}
          />
        )}
      </div>
    </>
  );
  const posture = (
    <>
      {data.posture_messages && data.posture_messages.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <span className="[@media(max-height:700px)]:sr-only text-[10px] font-bold tracking-widest uppercase text-[#4a5568]">
            Posture Checks
          </span>
          <div className={cn("flex gap-1", compact ? "flex-wrap" : "flex-col")}>
            {data.posture_messages.map((msg, i) => (
              <div
                key={i}
                className={cn(
                  "rounded-lg px-3 text-xs border",
                  compact ? "py-1" : "py-2",
                  data.posture_ok
                    ? "bg-primary/10 border-primary/20 text-primary"
                    : "bg-amber-500/10 border-amber-500/20 text-amber-300",
                )}
              >
                {msg}
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  );
  const framing = (
    <>
      {data.framing_message && (
        <div className="bg-blue-500/10 border border-blue-500/20 rounded-lg px-3 py-2 text-xs text-blue-300">
          {data.framing_message}
        </div>
      )}
    </>
  );
  const feedback = (
    <>
      <div className="bg-[#0d1117] border border-[#1e2530] rounded-xl p-3">
        <span className="text-[10px] font-bold tracking-widest uppercase text-[#4a5568] block mb-2">
          Coach Feedback
        </span>
        <p className="text-sm text-[#94a3b8] leading-relaxed">
          {!data.pose_detected
            ? "No person detected — step into frame."
            : data.feedback
              ? data.feedback
              : !data.calibrated
                ? "Calibrating your form baseline…"
                : isHolding
                  ? "Great — keep holding strong."
                  : "Hold the position to begin tracking."}
        </p>
      </div>
    </>
  );

  if (compact) {
    return (
      <div className="flex flex-col gap-3 [@media(max-height:760px)]:gap-2">
        <div className="grid grid-cols-2 gap-3 [@media(max-height:760px)]:gap-2">
          {timer}
          <div className="flex min-w-0 flex-col gap-2">
            {header}
            {posture}
            {framing}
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
      {posture}
      {framing}
      {feedback}
    </div>
  );
}
