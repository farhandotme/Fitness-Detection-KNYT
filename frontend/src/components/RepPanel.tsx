import React from "react";
import { RepData } from "@/hooks/useExerciseSocket";
import { motion, AnimatePresence } from "framer-motion";
import { cn } from "@/lib/utils";
import { AngleProgress } from "@/components/AngleProgress";
import { getPrimaryAngle } from "@/utils/angleTelemetry";

interface RepPanelProps {
  data: RepData;
  lastRep: {
    rep_form_quality: string | null;
    rep_classification: string | null;
    rep_duration: number | null;
    feedback: string | null;
  } | null;
  exerciseName: string;
  /** Dense two-column layout used by the live session page so everything fits on one screen. */
  compact?: boolean;
}

function DataCell({
  label,
  value,
  highlight = false,
  dim = false,
  compact = false,
}: {
  compact?: boolean;
  label: string;
  value: React.ReactNode;
  highlight?: boolean;
  dim?: boolean;
}) {
  const safeValue =
    typeof value === "number" && !Number.isFinite(value) ? "—" : value;
  return (
    <div className={cn("bg-[#101d26] border border-white/10 rounded-xl flex flex-col", compact ? "min-w-0 px-3 py-2 gap-1 [@media(max-height:760px)]:py-1.5 [@media(max-height:760px)]:gap-0.5 [@media(max-height:700px)]:!py-1" : "p-3 gap-1.5")}>
      <span className="text-[10px] font-bold tracking-widest uppercase text-slate-500">
        {label}
      </span>
      <span
        className={cn(
          "text-sm font-bold font-mono leading-none",
          compact && "truncate",
          highlight
            ? "text-primary"
            : dim
              ? "text-slate-500"
              : "text-slate-200",
        )}
      >
        {safeValue ?? "—"}
      </span>
    </div>
  );
}

function qualityColor(q: string | null) {
  if (!q) return "text-slate-500";
  if (q.toLowerCase().includes("good") || q.toLowerCase().includes("perfect"))
    return "text-primary";
  if (q.toLowerCase().includes("needs") || q.toLowerCase().includes("poor"))
    return "text-amber-400";
  return "text-[#e2e8f0]";
}

function stageBadgeStyle(stage: string) {
  const s = stage.toUpperCase();
  if (s === "UP" || s === "EXTENDED" || s === "OPEN")
    return "bg-primary/10 text-primary border-primary/25";
  if (s === "DOWN" || s === "CONTRACTED" || s === "CLOSED")
    return "bg-accent/10 text-accent border-accent/25";
  return "bg-white/5 text-slate-500 border-white/10";
}

export function RepPanel({ data, lastRep, exerciseName, compact = false }: RepPanelProps) {
  const repCount = Number.isFinite(data.rep_count) ? data.rep_count : 0;
  const target =
    Number.isFinite(data.target_reps) && data.target_reps! > 0
      ? data.target_reps!
      : 1;
  const progress = Math.min((repCount / target) * 100, 100);
  const angleTelemetry = getPrimaryAngle(data);

  const header = (
      <div className="flex items-center justify-between">
        <span className="text-[10px] font-bold tracking-widest uppercase text-[#4a5568]">
          {exerciseName}
        </span>
        {data.stage && (
          <span
            className={cn(
              "text-[10px] font-black tracking-widest uppercase px-2.5 py-1 rounded border",
              stageBadgeStyle(data.stage),
            )}
          >
            {data.stage}
          </span>
        )}
      </div>
  );
  const counter = (
      <div className={cn("bg-[#101d26] border border-white/10 rounded-xl relative overflow-hidden", compact ? "flex flex-col justify-center p-4 [@media(max-height:760px)]:p-3" : "p-4")}>
        {/* Progress fill */}
        <div
          className="absolute bottom-0 left-0 bg-primary/8 transition-all duration-500 ease-out"
          style={{ width: `${progress}%`, height: "100%" }}
        />
        <div className="relative z-10 flex items-end gap-3">
          <AnimatePresence mode="wait">
            <motion.span
              key={repCount}
              initial={{ y: -12, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: 12, opacity: 0 }}
              transition={{ duration: 0.15 }}
              className={cn("font-black font-mono text-slate-100 leading-none tabular-nums", compact ? "text-6xl [@media(max-height:760px)]:text-5xl [@media(max-height:700px)]:text-4xl" : "text-7xl")}
            >
              {repCount}
            </motion.span>
          </AnimatePresence>
          <div className="pb-1 flex flex-col">
            {Number.isFinite(data.target_reps) && data.target_reps! > 0 && (
              <span className="text-2xl font-bold font-mono text-slate-500">
                / {data.target_reps}
              </span>
            )}
            <span className="text-[10px] text-slate-500 uppercase tracking-widest">
              reps
            </span>
          </div>
          <div className="ml-auto pb-1 text-right">
            <div data-testid="text-good-reps" className="text-2xl font-bold font-mono text-primary">
              {Number.isFinite(data.good_reps) ? data.good_reps : "—"}
            </div>
            <div className="text-[10px] text-slate-500 uppercase tracking-widest">
              good reps
            </div>
          </div>
        </div>
        {/* Every uploaded detector uses its own authoritative angle key. */}
        {angleTelemetry && (
          <AngleProgress
            value={angleTelemetry.value}
            label={angleTelemetry.label}
          />
        )}
      </div>
  );
  const dataGrid = (
      <div className={cn("grid gap-2", compact ? "grid-cols-3 xl:grid-cols-4" : "grid-cols-2")}>
        <DataCell compact={compact} label="Good reps" value={Number.isFinite(data.good_reps) ? data.good_reps : "—"} highlight />
        <DataCell compact={compact} label="Flawed reps" value={Number.isFinite(data.flawed_reps) ? data.flawed_reps : "—"} />
        <DataCell
          compact={compact}
          label="Last Rep"
          value={
            lastRep
              ? lastRep.rep_form_quality?.replace(/_/g, " ").toUpperCase()
              : "—"
          }
        />
        {Number.isFinite(data.left_elbow_angle) && (
          <DataCell
          compact={compact}
            label="Left Angle"
            value={`${Math.round(data.left_elbow_angle!)}°`}
          />
        )}
        {Number.isFinite(data.right_elbow_angle) && (
          <DataCell
          compact={compact}
            label="Right Angle"
            value={`${Math.round(data.right_elbow_angle!)}°`}
          />
        )}
        <DataCell
          compact={compact}
          label="Classification"
          value={lastRep?.rep_classification?.replace(/_/g, " ").toUpperCase() ?? "—"}
        />
        {Number.isFinite(data.rep_avg_speed) && <DataCell compact={compact} label="Avg speed" value={data.rep_avg_speed!.toFixed(2)} />}
        {lastRep?.rep_form_quality && <DataCell compact={compact} label="Last rep quality" value={lastRep.rep_form_quality.replace(/_/g, " ").toUpperCase()} />}
        <DataCell
          compact={compact}
          label="Rep Duration"
          value={
            lastRep?.rep_duration != null && Number.isFinite(lastRep.rep_duration)
              ? `${lastRep.rep_duration.toFixed(1)}s`
              : "—"
          }
        />
        <DataCell
          compact={compact}
          label="Elapsed"
          value={Number.isFinite(data.elapsed_time) ? `${Math.round(data.elapsed_time)}s` : "—"}
        />
        <DataCell
          compact={compact}
          label="Alignment"
          value={
            data.alignment_ok
              ? "OK"
              : (data.alignment_issue?.toUpperCase() ?? "—")
          }
          highlight={data.alignment_ok}
        />
      </div>
  );
  const cues = (
    <>
      {(data.framing_message ||
        data.alignment_issue ||
        (!data.position_ok && data.position_message)) && (
        <div className="flex flex-col gap-1.5">
          <span className="text-[10px] font-bold tracking-widest uppercase text-slate-500">
            Form Cues
          </span>
          <div className="flex flex-col gap-1">
            {data.framing_message && (
              <div className="bg-blue-500/10 border border-blue-500/20 rounded-lg px-3 py-2 text-xs text-blue-300">
                {data.framing_message}
              </div>
            )}
            {data.alignment_issue && (
              <div className="bg-amber-500/10 border border-amber-500/20 rounded-lg px-3 py-2 text-xs text-amber-300">
                {data.alignment_issue}
              </div>
            )}
            {!data.position_ok && data.position_message && (
              <div className="bg-amber-500/10 border border-amber-500/20 rounded-lg px-3 py-2 text-xs text-amber-300">
                {data.position_message}
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
  const feedback = (
      <div className="bg-[#101d26] border border-white/10 rounded-xl p-3">
        <span className="text-[10px] font-bold tracking-widest uppercase text-slate-500 block mb-2">
          Coach Feedback
        </span>
        <p className="text-sm text-slate-300 leading-relaxed">
          {!data.pose_detected
            ? "No person detected — step into frame."
            : data.feedback
              ? data.feedback
              : data.ready === false
                ? "Getting a steady lock on your position…"
                : "Tracking active — begin your reps."}
        </p>
      </div>
  );

  if (compact) {
    return (
      <div className="flex flex-col gap-3 [@media(max-height:760px)]:gap-2">
        <div className="grid grid-cols-2 gap-3 [@media(max-height:760px)]:gap-2">
          {counter}
          <div className="flex min-w-0 flex-col gap-2">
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
      {counter}
      {dataGrid}
      {cues}
      {feedback}
    </div>
  );
}
