import React from "react";
import { RepData } from "@/hooks/useExerciseSocket";
import { motion, AnimatePresence } from "framer-motion";
import { cn } from "@/lib/utils";
import { AngleProgress } from "@/components/AngleProgress";
import { getPrimaryAngle } from "@/utils/angleTelemetry";
import { useHeldValue, useThrottledValue } from "@/hooks/useStableDisplay";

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
  // Fixed height + truncation: no matter what text arrives the cell never
  // grows, wraps or pushes its neighbours around.
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col justify-center overflow-hidden rounded-xl border border-white/10 bg-[#101d26]",
        compact
          ? "h-[50px] gap-1 px-3 [@media(max-height:760px)]:h-[44px] [@media(max-height:700px)]:h-[40px]"
          : "h-[60px] gap-1.5 px-3",
      )}
    >
      <span className="truncate text-[10px] font-bold uppercase tracking-widest text-slate-500">
        {label}
      </span>
      <span
        className={cn(
          "block truncate font-mono text-sm font-bold leading-none tabular-nums",
          highlight ? "text-primary" : dim ? "text-slate-500" : "text-slate-200",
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

  // ── Stable display values ───────────────────────────────────────────────
  // Coach/cue text can change on every frame. Each message is held on screen
  // for a readable moment and live numbers refresh at ~5 Hz, so nothing
  // strobes. Rep counts stay instant.
  const cueRaw =
    data.framing_message ||
    data.alignment_issue ||
    (!data.position_ok && data.position_message ? data.position_message : null) ||
    null;
  const cueKind: "framing" | "warn" | "none" = !cueRaw
    ? "none"
    : data.framing_message
      ? "framing"
      : "warn";
  const cue = useHeldValue(
    { text: cueRaw, kind: cueKind },
    1100,
    { keyOf: (v) => `${v.kind}:${v.text ?? ""}` },
  );

  const feedbackRaw = !data.pose_detected
    ? "No person detected — step into frame."
    : data.feedback
      ? data.feedback
      : data.ready === false
        ? "Getting a steady lock on your position…"
        : "Tracking active — begin your reps.";
  const feedbackText = useHeldValue(feedbackRaw, 1100);

  const live = useThrottledValue(
    {
      left: data.left_elbow_angle,
      right: data.right_elbow_angle,
      angle: angleTelemetry,
      elapsed: data.elapsed_time,
      alignment: data.alignment_ok ? "OK" : (data.alignment_issue?.toUpperCase() ?? "—"),
    },
    200,
  );
  const fmtAngle = (v: number | null | undefined) =>
    typeof v === "number" && Number.isFinite(v) ? `${Math.round(v)}°` : "—";

  const header = (
    <div className="flex h-6 shrink-0 items-center justify-between gap-2">
      <span className="min-w-0 truncate text-[10px] font-bold uppercase tracking-widest text-[#4a5568]">
        {exerciseName}
      </span>
      {data.stage && (
        <span
          className={cn(
            "shrink-0 rounded border px-2.5 py-1 text-[10px] font-black uppercase tracking-widest",
            stageBadgeStyle(data.stage),
          )}
        >
          {data.stage}
        </span>
      )}
    </div>
  );

  const counter = (
    <div
      className={cn(
        "relative flex flex-col justify-center overflow-hidden rounded-xl border border-white/10 bg-[#101d26]",
        compact ? "h-full p-4 [@media(max-height:760px)]:p-3" : "h-[150px] p-4",
      )}
    >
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
            className={cn(
              "font-mono font-black leading-none tabular-nums text-slate-100",
              compact
                ? "text-6xl [@media(max-height:760px)]:text-5xl [@media(max-height:700px)]:text-4xl"
                : "text-7xl",
            )}
          >
            {repCount}
          </motion.span>
        </AnimatePresence>
        <div className="flex flex-col pb-1">
          {Number.isFinite(data.target_reps) && data.target_reps! > 0 && (
            <span className="font-mono text-2xl font-bold text-slate-500">/ {data.target_reps}</span>
          )}
          <span className="text-[10px] uppercase tracking-widest text-slate-500">reps</span>
        </div>
        <div className="ml-auto pb-1 text-right">
          <div data-testid="text-good-reps" className="font-mono text-2xl font-bold tabular-nums text-primary">
            {Number.isFinite(data.good_reps) ? data.good_reps : "—"}
          </div>
          <div className="text-[10px] uppercase tracking-widest text-slate-500">good reps</div>
        </div>
      </div>
      {/* Reserved slot: the angle row is always present, so the card never changes height. */}
      <div className="relative z-10 h-[46px]">
        {live.angle ? (
          <AngleProgress value={live.angle.value} label={live.angle.label} />
        ) : (
          <AngleProgress value={NaN} label="Movement angle" />
        )}
      </div>
    </div>
  );

  // Always the same nine cells in the same order. A value that is not
  // available shows "—" instead of the cell appearing/disappearing.
  const dataGrid = (
    <div className="grid grid-cols-3 gap-2">
      <DataCell compact={compact} label="Good reps" value={Number.isFinite(data.good_reps) ? data.good_reps : "—"} highlight />
      <DataCell compact={compact} label="Flawed reps" value={Number.isFinite(data.flawed_reps) ? data.flawed_reps : "—"} />
      <DataCell
        compact={compact}
        label="Last rep"
        value={lastRep?.rep_form_quality ? lastRep.rep_form_quality.replace(/_/g, " ").toUpperCase() : "—"}
      />
      <DataCell compact={compact} label="Left angle" value={fmtAngle(live.left)} />
      <DataCell compact={compact} label="Right angle" value={fmtAngle(live.right)} />
      <DataCell
        compact={compact}
        label="Classification"
        value={lastRep?.rep_classification?.replace(/_/g, " ").toUpperCase() ?? "—"}
      />
      <DataCell
        compact={compact}
        label="Rep duration"
        value={lastRep?.rep_duration != null && Number.isFinite(lastRep.rep_duration) ? `${lastRep.rep_duration.toFixed(1)}s` : "—"}
      />
      <DataCell
        compact={compact}
        label="Elapsed"
        value={Number.isFinite(live.elapsed) ? `${Math.round(live.elapsed)}s` : "—"}
      />
      <DataCell compact={compact} label="Alignment" value={live.alignment} highlight={data.alignment_ok} />
    </div>
  );

  // One cue at a time in a fixed-height slot. Longer text is clamped, never grown.
  const cues = (
    <div className="flex shrink-0 flex-col gap-1">
      <span className="text-[10px] font-bold uppercase tracking-widest text-slate-500">Form cues</span>
      <div
        className={cn(
          "flex h-[42px] items-center overflow-hidden rounded-lg border px-3 text-xs leading-4 transition-colors duration-200",
          cue.kind === "framing" && "border-blue-500/20 bg-blue-500/10 text-blue-300",
          cue.kind === "warn" && "border-amber-500/20 bg-amber-500/10 text-amber-300",
          cue.kind === "none" && "border-white/5 bg-white/[.02] text-slate-600",
        )}
        data-testid="form-cue-slot"
      >
        <p className="line-clamp-2 break-words">{cue.text ?? "No form issues"}</p>
      </div>
    </div>
  );

  const feedback = (
    <div
      className={cn(
        "flex min-h-0 flex-col overflow-hidden rounded-xl border border-white/10 bg-[#101d26] p-3",
        compact ? "flex-1 [@media(max-height:760px)]:p-2" : "h-[92px]",
      )}
      data-testid="coach-feedback-slot"
    >
      <span className="mb-1 shrink-0 text-[10px] font-bold uppercase tracking-widest text-slate-500">
        Coach feedback
      </span>
      <p className="line-clamp-3 break-words text-xs leading-4 text-slate-300 [@media(max-height:760px)]:line-clamp-2">
        {feedbackText}
      </p>
    </div>
  );

  if (compact) {
    return (
      <div className="flex flex-col gap-3 [@media(max-height:760px)]:gap-2">
        <div className="grid h-[196px] grid-cols-2 gap-3 [@media(max-height:760px)]:h-[164px] [@media(max-height:760px)]:gap-2 [@media(max-height:700px)]:h-[150px]">
          {counter}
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
      {counter}
      {dataGrid}
      {cues}
      {feedback}
    </div>
  );
}
