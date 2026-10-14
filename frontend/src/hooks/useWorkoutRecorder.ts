import { useCallback, useRef } from "react";
import type { ExerciseMode } from "@/config/exercises";
import { getArmAngle, getPrimaryAngle } from "@/utils/angleTelemetry";

/**
 * Silently records everything the live socket streams during a session so the
 * completion screen can show a real report. It is ref-based on purpose: it
 * never triggers a re-render while the user is exercising.
 */

export interface TracePoint {
  /** Seconds since the first frame of the session. */
  t: number;
  angle: number | null;
  left: number | null;
  right: number | null;
  set: number;
}

export interface RepRecord {
  set: number;
  /** 1-based rep number inside the set. */
  index: number;
  t: number;
  duration: number | null;
  quality: "good" | "needs_improvement" | null;
  tempo: string | null;
  minAngle: number | null;
  maxAngle: number | null;
}

export interface SetRecord {
  set: number;
  startedT: number;
  endedT: number;
  /** reps (rep mode) or seconds held (hold mode) */
  total: number;
  good: number;
  flawed: number;
  target: number | null;
  bestStreak: number | null;
  breaks: number | null;
}

export interface IssueRecord {
  message: string;
  count: number;
}

export interface WorkoutRecording {
  mode: ExerciseMode;
  trace: TracePoint[];
  reps: RepRecord[];
  sets: SetRecord[];
  issues: IssueRecord[];
  /** Seconds between the first and last frame actually analysed. */
  activeSeconds: number;
  formScoreAvg: number | null;
}

const MAX_TRACE = 3200;
const MIN_TRACE_GAP_S = 0.15;

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

function collectIssues(data: any): string[] {
  const out: string[] = [];
  const scopes = [data, data?.left_arm, data?.right_arm];
  for (const scope of scopes) {
    if (!scope || typeof scope !== "object") continue;
    if (Array.isArray(scope.posture_messages)) {
      for (const m of scope.posture_messages) {
        const s = str(m);
        if (s) out.push(s);
      }
    }
    const align = str(scope.alignment_issue);
    if (align) out.push(align);
  }
  return Array.from(new Set(out));
}

function repQuality(data: any): RepRecord["quality"] {
  const candidates = [data?.rep_form_quality, data?.left_arm?.rep_form_quality, data?.right_arm?.rep_form_quality];
  const found = candidates.filter((c) => typeof c === "string");
  if (!found.length) return null;
  return found.some((c) => c === "needs_improvement") ? "needs_improvement" : "good";
}

function pickRepField<T>(data: any, key: string, read: (v: unknown) => T | null): T | null {
  return read(data?.[key]) ?? read(data?.left_arm?.[key]) ?? read(data?.right_arm?.[key]);
}

export function useWorkoutRecorder(mode: ExerciseMode) {
  const originRef = useRef<number | null>(null);
  const traceRef = useRef<TracePoint[]>([]);
  const repsRef = useRef<RepRecord[]>([]);
  const setsRef = useRef<Map<number, SetRecord>>(new Map());
  const issuesRef = useRef<Map<string, number>>(new Map());
  const lastIssueAtRef = useRef<Map<string, number>>(new Map());
  const lastCountRef = useRef<{ set: number; count: number }>({ set: 1, count: 0 });
  const lastRepTRef = useRef<number>(0);
  const lastTraceTRef = useRef<number>(-1);
  const formScoreRef = useRef<number[]>([]);

  const ingest = useCallback(
    (data: any, currentSet: number, targetOverride?: number | null) => {
      if (!data || typeof data !== "object") return;
      const now = Date.now();
      if (originRef.current === null) originRef.current = now;
      const t = (now - originRef.current) / 1000;

      // Only analyse frames that really contain a body.
      if (!data.pose_detected && !data.left_arm?.pose_detected && !data.right_arm?.pose_detected) return;

      // ---- angle trace --------------------------------------------------
      if (t - lastTraceTRef.current >= MIN_TRACE_GAP_S) {
        lastTraceTRef.current = t;
        const primary = getPrimaryAngle(data);
        const left =
          getArmAngle(data.left_arm) ?? num(data.left_elbow_angle) ?? num(data.left_knee_angle) ?? num(data.left_angle);
        const right =
          getArmAngle(data.right_arm) ?? num(data.right_elbow_angle) ?? num(data.right_knee_angle) ?? num(data.right_angle);
        if (primary || left !== null || right !== null) {
          const trace = traceRef.current;
          trace.push({ t, angle: primary?.value ?? null, left, right, set: currentSet });
          if (trace.length > MAX_TRACE) {
            // Keep the whole session visible: drop every second sample.
            traceRef.current = trace.filter((_, i) => i % 2 === 0);
          }
        }
      }

      // ---- per-set progress --------------------------------------------
      const isReps = mode === "reps";
      const total = isReps ? num(data.rep_count) : num(data.hold_seconds);
      const good = isReps ? num(data.good_reps) : num(data.good_seconds);
      const flawed = isReps ? num(data.flawed_reps) : num(data.flawed_seconds);
      const existing = setsRef.current.get(currentSet);
      const rec: SetRecord = existing ?? {
        set: currentSet,
        startedT: t,
        endedT: t,
        total: 0,
        good: 0,
        flawed: 0,
        target: null,
        bestStreak: null,
        breaks: null,
      };
      rec.endedT = t;
      if (total !== null) rec.total = Math.max(rec.total, total);
      if (good !== null) rec.good = Math.max(rec.good, good);
      if (flawed !== null) rec.flawed = Math.max(rec.flawed, flawed);
      const target = num(isReps ? data.target_reps : data.target_seconds) ?? targetOverride ?? null;
      if (target !== null) rec.target = target;
      if (!isReps) {
        const best = num(data.best_streak_seconds);
        if (best !== null) rec.bestStreak = Math.max(rec.bestStreak ?? 0, best);
        const br = num(data.break_count);
        if (br !== null) rec.breaks = Math.max(rec.breaks ?? 0, br);
      }
      setsRef.current.set(currentSet, rec);

      // ---- individual reps ---------------------------------------------
      if (isReps && total !== null) {
        const last = lastCountRef.current;
        if (last.set !== currentSet) {
          lastCountRef.current = { set: currentSet, count: 0 };
          lastRepTRef.current = t;
        }
        const prev = lastCountRef.current.count;
        if (total > prev) {
          const windowStart = lastRepTRef.current;
          const slice = traceRef.current.filter((p) => p.set === currentSet && p.t >= windowStart && p.t <= t);
          const angles = slice.flatMap((p) => [p.angle, p.left, p.right]).filter((v): v is number => v !== null);
          for (let n = prev + 1; n <= total; n++) {
            repsRef.current.push({
              set: currentSet,
              index: n,
              t,
              duration: pickRepField(data, "rep_duration", num),
              quality: repQuality(data),
              tempo: pickRepField(data, "rep_classification", str),
              minAngle: angles.length ? Math.min(...angles) : null,
              maxAngle: angles.length ? Math.max(...angles) : null,
            });
          }
          lastCountRef.current.count = total;
          lastRepTRef.current = t;
        }
      }

      // ---- form score & coaching notes ---------------------------------
      const score = num(data.avg_form_score) ?? num(data.form_score);
      if (score !== null) formScoreRef.current.push(score);

      for (const message of collectIssues(data)) {
        const lastAt = lastIssueAtRef.current.get(message) ?? -Infinity;
        // Count a persistent issue once per 3 seconds, not once per frame.
        if (t - lastAt >= 3) {
          issuesRef.current.set(message, (issuesRef.current.get(message) ?? 0) + 1);
        }
        lastIssueAtRef.current.set(message, t);
      }
    },
    [mode],
  );

  const build = useCallback((): WorkoutRecording => {
    const sets = [...setsRef.current.values()].sort((a, b) => a.set - b.set);
    const activeSeconds = sets.reduce((sum, s) => sum + Math.max(0, s.endedT - s.startedT), 0);
    const scores = formScoreRef.current;
    return {
      mode,
      trace: [...traceRef.current],
      reps: [...repsRef.current],
      sets,
      issues: [...issuesRef.current.entries()]
        .map(([message, count]) => ({ message, count }))
        .sort((a, b) => b.count - a.count),
      activeSeconds,
      formScoreAvg: scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null,
    };
  }, [mode]);

  return { ingest, build };
}
