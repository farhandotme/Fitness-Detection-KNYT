import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { motion } from "framer-motion";
import {
  Activity,
  ArrowDown,
  ArrowUp,
  ArrowLeft,
  Clock,
  Flame,
  Gauge,
  Layers,
  Minus,
  RotateCcw,
  Swords,
  Target,
  Trophy,
  Zap,
  Dumbbell,
  ShieldCheck,
  AlertTriangle,
  Scale,
  Download,
  FileText,
  Loader2,
} from "lucide-react";
import type { ExerciseConfig } from "@/config/exercises";
import type { WorkoutRecording, RepRecord, SetRecord, TracePoint } from "@/hooks/useWorkoutRecorder";
import type { SessionSummary } from "@/components/SessionAnalytics";
import type { ReadinessVerdict } from "@/utils/readinessVerdict";
import { formatTime } from "@/utils/formatTime";
import { cn } from "@/lib/utils";
import {
  EQUIPMENT,
  describeLoad,
  equipmentSummary,
  formatWeight,
  getWeightedRequirements,
  primaryLoad,
  totalLoadKg,
  volumeLiftedKg,
  type SessionLoad,
  type WeightUnit,
} from "@/config/equipment";
import { WorkoutReportExport, type ExportData } from "@/components/WorkoutReportExport";
import { exportReport, reportFileName, type ReportFormat } from "@/utils/exportReport";

/* ────────────────────────────────────────────────────────────────────────── */
/*  Domain helpers                                                            */
/* ────────────────────────────────────────────────────────────────────────── */

const WEIGHT_KEY = "knyt_body_weight_kg";
const DEFAULT_WEIGHT = 70;

/** Compendium-of-Physical-Activities style MET values per category. */
const MET_BY_CATEGORY: Record<string, number> = {
  upper_body: 4.0,
  lower_body: 5.0,
  core: 3.8,
  cardio: 8.0,
  mobility: 2.5,
  full_body: 8.0,
  Fight: 7.8,
};

interface MuscleHit {
  name: string;
  weight: number; // 0-1 relative involvement
}

function musclesFor(exercise: ExerciseConfig): MuscleHit[] {
  const id = exercise.id.toLowerCase();
  const has = (...keys: string[]) => keys.some((k) => id.includes(k));

  if (has("bicep")) return [{ name: "Biceps", weight: 1 }, { name: "Forearms", weight: 0.55 }, { name: "Front delts", weight: 0.3 }];
  if (has("tricep", "dip")) return [{ name: "Triceps", weight: 1 }, { name: "Chest", weight: 0.4 }, { name: "Shoulders", weight: 0.4 }];
  if (has("pushup", "chest")) return [{ name: "Chest", weight: 1 }, { name: "Triceps", weight: 0.7 }, { name: "Front delts", weight: 0.6 }, { name: "Core", weight: 0.4 }];
  if (has("pike", "shoulder_press", "arnold", "lateral_raise", "front_raise", "upright"))
    return [{ name: "Shoulders", weight: 1 }, { name: "Triceps", weight: 0.5 }, { name: "Upper traps", weight: 0.45 }];
  if (has("row", "reverse_fly", "shrug", "pull")) return [{ name: "Back", weight: 1 }, { name: "Rear delts", weight: 0.6 }, { name: "Biceps", weight: 0.5 }];
  if (has("squat", "lunge", "wall_sit", "chair", "sumo", "bulgarian")) return [{ name: "Quads", weight: 1 }, { name: "Glutes", weight: 0.85 }, { name: "Hamstrings", weight: 0.5 }, { name: "Calves", weight: 0.3 }];
  if (has("bridge", "hamstring", "frog")) return [{ name: "Glutes", weight: 1 }, { name: "Hamstrings", weight: 0.8 }, { name: "Core", weight: 0.4 }];
  if (has("calf")) return [{ name: "Calves", weight: 1 }, { name: "Ankles", weight: 0.4 }];
  if (has("plank", "hollow", "dead_bug", "bird", "crunch", "twist", "sit_up", "leg_raise", "flutter", "toe_touch"))
    return [{ name: "Abs", weight: 1 }, { name: "Obliques", weight: 0.65 }, { name: "Hip flexors", weight: 0.45 }];
  if (has("jab", "uppercut", "knee_strike", "battle")) return [{ name: "Shoulders", weight: 0.9 }, { name: "Core", weight: 0.8 }, { name: "Arms", weight: 0.7 }, { name: "Legs", weight: 0.5 }];
  if (has("jump", "jack", "knees", "kicks", "climber", "skipping", "hop", "burpee", "thrust"))
    return [{ name: "Legs", weight: 1 }, { name: "Core", weight: 0.6 }, { name: "Shoulders", weight: 0.4 }, { name: "Cardio", weight: 1 }];

  switch (exercise.category) {
    case "upper_body": return [{ name: "Upper body", weight: 1 }, { name: "Core", weight: 0.4 }];
    case "lower_body": return [{ name: "Legs", weight: 1 }, { name: "Glutes", weight: 0.7 }];
    case "core": return [{ name: "Core", weight: 1 }, { name: "Obliques", weight: 0.5 }];
    case "cardio": return [{ name: "Cardio", weight: 1 }, { name: "Legs", weight: 0.7 }];
    case "mobility": return [{ name: "Flexibility", weight: 1 }, { name: "Joints", weight: 0.7 }];
    case "Fight": return [{ name: "Shoulders", weight: 0.9 }, { name: "Core", weight: 0.8 }];
    default: return [{ name: "Full body", weight: 1 }, { name: "Core", weight: 0.5 }];
  }
}

const TEMPO_LABEL: Record<string, string> = {
  fast: "Fast",
  good: "Ideal",
  slow: "Controlled",
  controlled_slow: "Very slow",
};

function tempoLabel(tempo: string | null): string {
  if (!tempo) return "Unrated";
  return TEMPO_LABEL[tempo] ?? tempo.replace(/_/g, " ");
}

function tempoTone(tempo: string | null): string {
  if (tempo === "good") return "text-primary";
  if (tempo === "slow") return "text-sky-300";
  if (tempo === "fast") return "text-accent";
  if (tempo === "controlled_slow") return "text-violet-300";
  return "text-slate-400";
}

function fmtDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0s";
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return `${m}m ${s.toString().padStart(2, "0")}s`;
}

function mean(values: number[]): number | null {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Small building blocks                                                     */
/* ────────────────────────────────────────────────────────────────────────── */

const container = {
  hidden: {},
  show: { transition: { staggerChildren: 0.07, delayChildren: 0.05 } },
};
const item = {
  hidden: { opacity: 0, y: 18 },
  show: { opacity: 1, y: 0, transition: { duration: 0.45, ease: [0.22, 1, 0.36, 1] as const } },
};

function Card({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <motion.section
      variants={item}
      className={cn(
        "relative min-w-0 overflow-hidden rounded-3xl border border-white/[.07] bg-[#0d1820]/90 p-5 sm:p-6 shadow-[0_20px_60px_-30px_rgba(0,0,0,.8)]",
        className,
      )}
    >
      {children}
    </motion.section>
  );
}

function SectionTitle({ icon, title, hint }: { icon: ReactNode; title: string; hint?: string }) {
  return (
    <div className="mb-5 flex items-start justify-between gap-3">
      <div className="flex items-center gap-2.5">
        <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-primary/10 text-primary">{icon}</span>
        <h2 className="font-display text-[13px] font-extrabold uppercase tracking-[.18em] text-slate-200">{title}</h2>
      </div>
      {hint && <p className="max-w-[55%] text-right text-[11px] leading-snug text-slate-500">{hint}</p>}
    </div>
  );
}

function CountUp({ value, decimals = 0, suffix = "" }: { value: number; decimals?: number; suffix?: string }) {
  const [shown, setShown] = useState(0);
  useEffect(() => {
    let raf = 0;
    const start = performance.now();
    const duration = 900;
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      setShown(value * eased);
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return <>{shown.toFixed(decimals)}{suffix}</>;
}

function Kpi({
  icon, label, value, sub, accent,
}: { icon: ReactNode; label: string; value: ReactNode; sub?: string; accent?: "primary" | "accent" | "sky" }) {
  const tone = accent === "accent" ? "text-accent" : accent === "sky" ? "text-sky-300" : "text-primary";
  return (
    <motion.div
      variants={item}
      className="group relative min-w-0 overflow-hidden rounded-2xl border border-white/[.07] bg-[#0d1820]/90 p-4"
    >
      <div className={cn("mb-3 flex items-center gap-2 text-[10px] font-bold uppercase tracking-[.16em] text-slate-500")}>
        <span className={tone}>{icon}</span>
        <span className="truncate">{label}</span>
      </div>
      <div className="font-mono text-[28px] font-bold leading-none tabular-nums text-slate-50 sm:text-[32px]">{value}</div>
      {sub && <p className="mt-2 truncate text-[11px] text-slate-500">{sub}</p>}
    </motion.div>
  );
}

function Delta({ now, before, unit = "", invert = false }: { now: number; before: number; unit?: string; invert?: boolean }) {
  const diff = now - before;
  const rounded = Math.round(diff * 10) / 10;
  if (rounded === 0) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-white/5 px-2 py-0.5 text-[11px] font-bold text-slate-400">
        <Minus className="h-3 w-3" /> same
      </span>
    );
  }
  const positive = invert ? rounded < 0 : rounded > 0;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold",
        positive ? "bg-primary/15 text-primary" : "bg-accent/15 text-accent",
      )}
    >
      {rounded > 0 ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />}
      {Math.abs(rounded)}
      {unit}
    </span>
  );
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Charts (hand-rolled SVG: crisp, themeable, no layout surprises)           */
/* ────────────────────────────────────────────────────────────────────────── */

function ScoreRing({ percent, label }: { percent: number | null; label: string }) {
  const size = 168;
  const stroke = 12;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const pct = percent === null ? 0 : Math.max(0, Math.min(100, percent));
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg viewBox={`0 0 ${size} ${size}`} className="h-full w-full -rotate-90">
        <defs>
          <linearGradient id="ringGrad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="hsl(71 100% 62%)" />
            <stop offset="100%" stopColor="hsl(150 85% 55%)" />
          </linearGradient>
        </defs>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="rgba(255,255,255,.07)" strokeWidth={stroke} />
        <motion.circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="url(#ringGrad)"
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={c}
          initial={{ strokeDashoffset: c }}
          animate={{ strokeDashoffset: c * (1 - pct / 100) }}
          transition={{ duration: 1.3, ease: [0.22, 1, 0.36, 1], delay: 0.25 }}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="font-mono text-[40px] font-bold leading-none tabular-nums text-slate-50">
          {percent === null ? "—" : <CountUp value={pct} suffix="%" />}
        </span>
        <span className="mt-1.5 text-[10px] font-bold uppercase tracking-[.2em] text-slate-500">{label}</span>
      </div>
    </div>
  );
}

function SetBars({ sets, mode, targetFallback }: { sets: SetRecord[]; mode: "reps" | "hold"; targetFallback: number }) {
  const maxTarget = Math.max(1, ...sets.map((s) => Math.max(s.total, s.target ?? targetFallback)));
  const unit = mode === "reps" ? "reps" : "sec";
  return (
    <div className="space-y-4">
      {sets.map((s, i) => {
        const target = s.target ?? targetFallback;
        const goodW = (s.good / maxTarget) * 100;
        const flawedW = (s.flawed / maxTarget) * 100;
        const unrated = Math.max(0, s.total - s.good - s.flawed);
        const unratedW = (unrated / maxTarget) * 100;
        const acc = s.good + s.flawed > 0 ? Math.round((s.good / (s.good + s.flawed)) * 100) : null;
        return (
          <div key={s.set}>
            <div className="mb-1.5 flex items-baseline justify-between gap-3">
              <div className="flex items-baseline gap-2">
                <span className="font-display text-sm font-extrabold uppercase tracking-wider text-slate-200">Set {s.set}</span>
                <span className="font-mono text-xs text-slate-500">
                  {s.total}/{target} {unit}
                </span>
              </div>
              <div className="flex items-center gap-3 text-[11px] text-slate-500">
                <span>{fmtDuration(Math.max(0, s.endedT - s.startedT))}</span>
                {acc !== null && (
                  <span className={cn("font-mono font-bold", acc >= 75 ? "text-primary" : acc >= 45 ? "text-amber-300" : "text-accent")}>
                    {acc}%
                  </span>
                )}
              </div>
            </div>
            <div className="relative h-3.5 overflow-hidden rounded-full bg-white/[.06]">
              <div className="absolute inset-y-0 left-0 flex w-full">
                <motion.div
                  className="h-full bg-primary"
                  initial={{ width: 0 }}
                  animate={{ width: `${goodW}%` }}
                  transition={{ duration: 0.8, delay: 0.2 + i * 0.1 }}
                />
                <motion.div
                  className="h-full bg-accent"
                  initial={{ width: 0 }}
                  animate={{ width: `${flawedW}%` }}
                  transition={{ duration: 0.8, delay: 0.3 + i * 0.1 }}
                />
                <motion.div
                  className="h-full bg-slate-500/60"
                  initial={{ width: 0 }}
                  animate={{ width: `${unratedW}%` }}
                  transition={{ duration: 0.8, delay: 0.4 + i * 0.1 }}
                />
              </div>
              <div
                className="absolute inset-y-[-3px] w-[2px] bg-white/70"
                style={{ left: `${Math.min(100, (target / maxTarget) * 100)}%` }}
                title={`Target ${target}`}
              />
            </div>
          </div>
        );
      })}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1 text-[11px] text-slate-500">
        <Legend color="bg-primary" label="Solid form" />
        <Legend color="bg-accent" label="Needs work" />
        <span className="inline-flex items-center gap-1.5"><span className="h-3 w-[2px] bg-white/70" /> Target</span>
      </div>
    </div>
  );
}

function Legend({ color, label }: { color: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={cn("h-2.5 w-2.5 rounded-full", color)} /> {label}
    </span>
  );
}

function RepTimeline({ reps }: { reps: RepRecord[] }) {
  const withDur = reps.filter((r) => r.duration !== null && r.duration! > 0);
  const maxDur = Math.max(1, ...withDur.map((r) => r.duration!));
  const avg = mean(withDur.map((r) => r.duration!));
  const tempoCounts = new Map<string, number>();
  reps.forEach((r) => tempoCounts.set(r.tempo ?? "unrated", (tempoCounts.get(r.tempo ?? "unrated") ?? 0) + 1));

  if (!reps.length) {
    return <p className="py-10 text-center text-sm text-slate-500">No individual reps were recorded.</p>;
  }
  return (
    <div>
      <div className="flex h-36 items-end gap-[3px]">
        {reps.map((r, i) => {
          const h = r.duration ? Math.max(10, (r.duration / maxDur) * 100) : 14;
          const bad = r.quality === "needs_improvement";
          return (
            <motion.div
              key={`${r.set}-${r.index}-${i}`}
              className="group relative flex-1"
              initial={{ height: 0 }}
              animate={{ height: `${h}%` }}
              transition={{ duration: 0.5, delay: 0.25 + i * 0.025 }}
            >
              <div
                className={cn(
                  "h-full w-full rounded-t-md",
                  r.quality === null ? "bg-slate-500/60" : bad ? "bg-accent" : "bg-primary",
                )}
              />
              <div className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-2 hidden -translate-x-1/2 whitespace-nowrap rounded-lg border border-white/10 bg-[#0b1218] px-2.5 py-1.5 text-[11px] text-slate-200 shadow-xl group-hover:block">
                Set {r.set} · Rep {r.index}
                <br />
                {r.duration ? `${r.duration.toFixed(1)}s` : "—"} · {tempoLabel(r.tempo)}
              </div>
            </motion.div>
          );
        })}
      </div>
      <div className="mt-2 flex justify-between font-mono text-[10px] text-slate-600">
        <span>Rep 1</span>
        <span>Rep {reps.length}</span>
      </div>
      <div className="mt-5 grid grid-cols-3 gap-2">
        <MiniStat label="Avg rep" value={avg !== null ? `${avg.toFixed(1)}s` : "—"} />
        <MiniStat label="Fastest" value={withDur.length ? `${Math.min(...withDur.map((r) => r.duration!)).toFixed(1)}s` : "—"} />
        <MiniStat label="Slowest" value={withDur.length ? `${Math.max(...withDur.map((r) => r.duration!)).toFixed(1)}s` : "—"} />
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        {[...tempoCounts.entries()].map(([k, v]) => (
          <span key={k} className={cn("rounded-full border border-white/10 bg-white/[.04] px-2.5 py-1 text-[11px] font-semibold", tempoTone(k === "unrated" ? null : k))}>
            {v}× {tempoLabel(k === "unrated" ? null : k)}
          </span>
        ))}
      </div>
    </div>
  );
}

function MiniStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-white/[.06] bg-white/[.03] px-3 py-2.5">
      <p className="text-[9px] font-bold uppercase tracking-[.16em] text-slate-500">{label}</p>
      <p className="mt-1 font-mono text-base font-bold tabular-nums text-slate-100">{value}</p>
    </div>
  );
}

function MovementChart({ trace, reps, sets }: { trace: TracePoint[]; reps: RepRecord[]; sets: SetRecord[] }) {
  const W = 760;
  const H = 240;
  const padL = 34;
  const padR = 10;
  const padT = 10;
  const padB = 22;

  const hasDirect = trace.some((p) => p.angle !== null);
  const hasLR = trace.some((p) => p.left !== null) && trace.some((p) => p.right !== null);
  if (trace.length < 3) {
    return (
      <p className="py-12 text-center text-sm text-slate-500">
        Not enough movement data was captured to draw the chart.
      </p>
    );
  }
  const tMin = trace[0].t;
  const tMax = trace[trace.length - 1].t;
  const span = Math.max(1, tMax - tMin);
  const x = (t: number) => padL + ((t - tMin) / span) * (W - padL - padR);
  const y = (a: number) => padT + (1 - Math.max(0, Math.min(180, a)) / 180) * (H - padT - padB);

  // Split into continuous segments (a gap > 4s = rest or lost tracking).
  const segments = (pick: (p: TracePoint) => number | null) => {
    const out: Array<Array<[number, number]>> = [];
    let cur: Array<[number, number]> = [];
    let lastT = -Infinity;
    for (const p of trace) {
      const v = pick(p);
      if (v === null) { if (cur.length) out.push(cur); cur = []; continue; }
      if (p.t - lastT > 4 && cur.length) { out.push(cur); cur = []; }
      cur.push([x(p.t), y(v)]);
      lastT = p.t;
    }
    if (cur.length) out.push(cur);
    return out;
  };
  const toLine = (segs: Array<Array<[number, number]>>) =>
    segs.map((seg) => seg.map(([px, py], i) => `${i ? "L" : "M"}${px.toFixed(1)},${py.toFixed(1)}`).join(" ")).join(" ");
  const toArea = (segs: Array<Array<[number, number]>>) =>
    segs
      .filter((seg) => seg.length > 1)
      .map((seg) => {
        const d = seg.map(([px, py], i) => `${i ? "L" : "M"}${px.toFixed(1)},${py.toFixed(1)}`).join(" ");
        return `${d} L${seg[seg.length - 1][0].toFixed(1)},${y(0).toFixed(1)} L${seg[0][0].toFixed(1)},${y(0).toFixed(1)} Z`;
      })
      .join(" ");
  const mainSegs = hasDirect ? segments((p) => p.angle) : [];
  const mainPath = toLine(mainSegs);
  const leftPath = hasLR ? toLine(segments((p) => p.left)) : "";
  const rightPath = hasLR ? toLine(segments((p) => p.right)) : "";
  const areaPath = toArea(mainSegs);

  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label="Joint angle over the whole workout">
        <defs>
          <linearGradient id="areaGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="hsl(71 100% 62%)" stopOpacity=".28" />
            <stop offset="100%" stopColor="hsl(71 100% 62%)" stopOpacity="0" />
          </linearGradient>
        </defs>
        {sets.map((s, i) => (
          <rect
            key={s.set}
            x={x(Math.max(tMin, s.startedT))}
            y={padT}
            width={Math.max(2, x(Math.min(tMax, s.endedT)) - x(Math.max(tMin, s.startedT)))}
            height={H - padT - padB}
            fill={i % 2 === 0 ? "rgba(255,255,255,.035)" : "rgba(255,255,255,.015)"}
            rx="6"
          />
        ))}
        {[0, 45, 90, 135, 180].map((g) => (
          <g key={g}>
            <line x1={padL} x2={W - padR} y1={y(g)} y2={y(g)} stroke="rgba(255,255,255,.07)" strokeDasharray={g === 90 ? "4 5" : undefined} />
            <text x={padL - 6} y={y(g) + 3} textAnchor="end" className="fill-slate-600" fontSize="10" fontFamily="var(--app-font-mono)">
              {g}°
            </text>
          </g>
        ))}
        {sets.map((s) => (
          <text key={`l${s.set}`} x={x(Math.max(tMin, s.startedT)) + 6} y={H - 6} className="fill-slate-600" fontSize="10" fontFamily="var(--app-font-mono)">
            SET {s.set}
          </text>
        ))}
        {areaPath && <path d={areaPath} fill="url(#areaGrad)" />}
        {leftPath && <path d={leftPath} fill="none" stroke="hsl(190 90% 62%)" strokeWidth="1.6" strokeLinejoin="round" opacity=".9" />}
        {rightPath && <path d={rightPath} fill="none" stroke="hsl(285 85% 72%)" strokeWidth="1.6" strokeLinejoin="round" opacity=".9" />}
        {mainPath && <path d={mainPath} fill="none" stroke="hsl(71 100% 62%)" strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round" />}
        {reps.map((r, i) => (
          <circle
            key={i}
            cx={x(Math.min(tMax, Math.max(tMin, r.t)))}
            cy={y(r.minAngle ?? 30)}
            r="3.4"
            fill={r.quality === "needs_improvement" ? "hsl(12 100% 66%)" : "hsl(71 100% 62%)"}
            stroke="#0d1820"
            strokeWidth="1.5"
          />
        ))}
      </svg>
      <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1 text-[11px] text-slate-500">
        {hasDirect && <Legend color="bg-primary" label={hasLR ? "Average of both sides" : "Joint angle"} />}
        {hasLR && <Legend color="bg-cyan-300" label="Left side" />}
        {hasLR && <Legend color="bg-fuchsia-300" label="Right side" />}
        <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full border border-slate-500" /> Completed rep</span>
      </div>
    </div>
  );
}

function ProgressSpark({ history }: { history: SessionSummary[] }) {
  const rows = history
    .filter((h) => h.good !== null && h.flawed !== null && h.good! + h.flawed! > 0)
    .slice(-8);
  if (rows.length < 2) return null;
  return (
    <div className="mt-5">
      <p className="mb-2 text-[10px] font-bold uppercase tracking-[.16em] text-slate-500">Form accuracy · last {rows.length} sessions</p>
      <div className="flex h-16 items-end gap-1.5">
        {rows.map((h, i) => {
          const pct = Math.round((h.good! / (h.good! + h.flawed!)) * 100);
          const last = i === rows.length - 1;
          return (
            <div key={h.completedAt} className="group relative flex h-full flex-1 items-end">
              <motion.div
                className={cn("w-full rounded-t-md", last ? "bg-primary" : "bg-white/15")}
                initial={{ height: 0 }}
                animate={{ height: `${Math.max(6, pct)}%` }}
                transition={{ duration: 0.6, delay: 0.3 + i * 0.05 }}
              />
              <span className="pointer-events-none absolute -top-5 left-1/2 hidden -translate-x-1/2 font-mono text-[10px] text-slate-300 group-hover:block">
                {pct}%
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  The report                                                                */
/* ────────────────────────────────────────────────────────────────────────── */

export interface WorkoutReportProps {
  exercise: ExerciseConfig;
  recording: WorkoutRecording;
  verdict: ReadinessVerdict | null;
  targetSets: number;
  target: number;
  completedAt: number;
  sessionSeconds: number;
  previous: SessionSummary | null;
  history: SessionSummary[];
  /** Equipment weight used this session (kg per implement). Empty for bodyweight exercises. */
  loads?: SessionLoad[];
  weightUnit?: WeightUnit;
  fromEvent: string | null;
  onPracticeAgain: () => void;
  onEnterArena?: () => void;
  onFinish: () => void;
}

export function WorkoutReport(props: WorkoutReportProps) {
  const {
    exercise, recording, verdict, targetSets, target, completedAt, sessionSeconds,
    previous, history, fromEvent, onPracticeAgain, onEnterArena, onFinish,
  } = props;
  const loads = props.loads ?? [];
  const weightUnit: WeightUnit = props.weightUnit ?? "kg";
  const isReps = recording.mode === "reps";

  const [weightKg, setWeightKg] = useState<number>(() => {
    try {
      const raw = Number(window.localStorage.getItem(WEIGHT_KEY));
      return Number.isFinite(raw) && raw >= 30 && raw <= 250 ? raw : DEFAULT_WEIGHT;
    } catch {
      return DEFAULT_WEIGHT;
    }
  });
  useEffect(() => {
    try { window.localStorage.setItem(WEIGHT_KEY, String(weightKg)); } catch { /* storage unavailable */ }
  }, [weightKg]);

  const stats = useMemo(() => {
    const sets = recording.sets;
    const total = sets.reduce((a, s) => a + s.total, 0);
    const good = sets.reduce((a, s) => a + s.good, 0);
    const flawed = sets.reduce((a, s) => a + s.flawed, 0);
    const rated = good + flawed;
    const accuracy = rated > 0 ? Math.round((good / rated) * 100) : null;
    const durations = recording.reps.map((r) => r.duration).filter((d): d is number => d !== null && d > 0);
    const avgRep = mean(durations);
    const angles = recording.trace.flatMap((p) => [p.angle, p.left, p.right]).filter((v): v is number => v !== null);
    const romList = recording.reps
      .map((r) => (r.minAngle !== null && r.maxAngle !== null ? r.maxAngle - r.minAngle : null))
      .filter((v): v is number => v !== null && v > 5);
    const lefts = recording.trace.map((p) => p.left).filter((v): v is number => v !== null);
    const rights = recording.trace.map((p) => p.right).filter((v): v is number => v !== null);
    const setsDone = sets.filter((s) => (s.target ? s.total >= s.target : s.total > 0)).length;
    const targetTotal = sets.reduce((a, s) => a + (s.target ?? target), 0) || target * targetSets;
    return {
      total, good, flawed, accuracy, avgRep,
      minAngle: angles.length ? Math.min(...angles) : null,
      maxAngle: angles.length ? Math.max(...angles) : null,
      avgRom: mean(romList),
      leftMin: lefts.length ? Math.min(...lefts) : null,
      rightMin: rights.length ? Math.min(...rights) : null,
      leftMean: mean(lefts),
      rightMean: mean(rights),
      setsDone: Math.min(setsDone, targetSets),
      targetTotal,
    };
  }, [recording, target, targetSets]);

  // Energy model: MET × body weight × hours of real work (+ light rest cost).
  const met = MET_BY_CATEGORY[exercise.category] ?? 4;
  const activeH = Math.max(recording.activeSeconds, 1) / 3600;
  const restSeconds = Math.max(0, sessionSeconds - recording.activeSeconds);
  const kcal = met * weightKg * activeH + 1.5 * weightKg * (restSeconds / 3600);
  const fatGrams = kcal / 7.7; // ≈ 7,700 kcal per kg of body fat
  const muscles = musclesFor(exercise);
  const unit = isReps ? "reps" : "sec";
  const when = new Date(completedAt);

  const prevAcc =
    previous && previous.good !== null && previous.flawed !== null && previous.good + previous.flawed > 0
      ? Math.round((previous.good / (previous.good + previous.flawed)) * 100)
      : null;
  const prevTotal = previous?.total ?? null;
  const prevElapsed = previous?.elapsed ?? null;

  // Equipment: what was used, how heavy, and how much total weight was moved.
  const mainLoad = primaryLoad(loads);
  const loadLabel = mainLoad && mainLoad.kg > 0 ? describeLoad(mainLoad, weightUnit) : null;
  const volumeKg = isReps ? volumeLiftedKg(stats.total, mainLoad) : null;
  const prevLoad = primaryLoad(previous?.loads);
  const loadoutFromLoads = Object.fromEntries(loads.map((l) => [l.equipment, l.kg]));
  // No recorded weight for a weighted exercise (e.g. an old session) -> say nothing rather than guess.
  const equipmentLines =
    loads.length === 0 && getWeightedRequirements(exercise.id).length > 0
      ? []
      : equipmentSummary(exercise.id, loadoutFromLoads, weightUnit);

  const holdBest = !isReps ? Math.max(0, ...recording.sets.map((s) => s.bestStreak ?? 0)) : 0;
  const holdBreaks = !isReps ? recording.sets.reduce((a, s) => a + (s.breaks ?? 0), 0) : 0;

  const verdictTone =
    verdict?.level === "ready" ? "text-primary" : verdict?.level === "almost" ? "text-amber-300" : "text-accent";

  // ── Download (light-theme PNG / PDF) ───────────────────────────────────────
  const exportRef = useRef<HTMLDivElement>(null);
  const [exporting, setExporting] = useState<ReportFormat | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  const totalTimeLabel = fmtDuration(sessionSeconds || recording.activeSeconds);
  const repDurations = recording.reps.map((r) => r.duration).filter((d): d is number => d !== null && d > 0);
  const exportData: ExportData = {
    exerciseName: exercise.name,
    isReps,
    unit,
    dateLabel: when
      .toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })
      .toUpperCase(),
    accuracy: stats.accuracy,
    verdictHeadline: verdict?.headline ?? null,
    verdictDetail:
      verdict?.detail ??
      `You completed ${stats.total} ${unit} across ${recording.sets.length} set${recording.sets.length === 1 ? "" : "s"}.`,
    verdictLevel: verdict?.level === "ready" ? "ready" : verdict?.level === "almost" ? "almost" : "other",
    totalReps: stats.total,
    targetTotal: stats.targetTotal,
    setsDone: stats.setsDone,
    targetSets,
    good: stats.good,
    flawed: stats.flawed,
    totalTime: totalTimeLabel,
    restTime: restSeconds > 0 ? fmtDuration(restSeconds) : null,
    avgTempo: stats.avgRep !== null ? `${stats.avgRep.toFixed(1)}s` : null,
    kcal,
    fatGrams,
    weightKg,
    met,
    volumeLine: `${stats.total} ${unit} · ${recording.sets.length} set${recording.sets.length === 1 ? "" : "s"} · ${totalTimeLabel}`,
    sets: recording.sets,
    setTargetFallback: target,
    reps: recording.reps,
    trace: recording.trace,
    muscles: muscles,
    issues: recording.issues,
    prevAccuracy: prevAcc,
    equipment: equipmentLines,
    loadLabel,
    volumeLifted: volumeKg !== null ? formatWeight(volumeKg, weightUnit) : null,
    holdBest: !isReps ? fmtDuration(holdBest) : null,
    fastest: repDurations.length ? `${Math.min(...repDurations).toFixed(1)}s` : null,
    slowest: repDurations.length ? `${Math.max(...repDurations).toFixed(1)}s` : null,
    angleStats:
      stats.minAngle !== null
        ? {
            min: stats.minAngle,
            max: stats.maxAngle,
            rom: stats.avgRom,
            gap:
              stats.leftMean !== null && stats.rightMean !== null
                ? Math.abs(stats.leftMean - stats.rightMean)
                : null,
          }
        : null,
  };

  const handleDownload = async (format: ReportFormat) => {
    if (!exportRef.current || exporting) return;
    setExportError(null);
    setExporting(format);
    try {
      await exportReport(exportRef.current, format, reportFileName(exercise.name, completedAt, format));
    } catch (err) {
      console.error("Report export failed", err);
      setExportError("Couldn't create the file. Please try again.");
    } finally {
      setExporting(null);
    }
  };

  return (
    <div className="min-h-dvh bg-[#0a1017] text-foreground">
      {/* ambient glow */}
      <div aria-hidden className="pointer-events-none fixed inset-0 overflow-hidden">
        <div className="absolute -top-40 left-1/2 h-[520px] w-[920px] -translate-x-1/2 rounded-full bg-primary/[.07] blur-[120px]" />
        <div className="absolute bottom-[-200px] right-[-120px] h-[420px] w-[520px] rounded-full bg-accent/[.05] blur-[120px]" />
      </div>

      <motion.main
        variants={container}
        initial="hidden"
        animate="show"
        className="relative mx-auto flex w-full max-w-[1120px] flex-col gap-4 px-4 pb-16 pt-6 sm:gap-5 sm:px-6 sm:pt-8"
      >
        {/* top bar */}
        <motion.header variants={item} className="flex items-center justify-between gap-3">
          <button
            onClick={onFinish}
            className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[.04] px-3.5 py-2 text-[11px] font-bold uppercase tracking-[.14em] text-slate-300 transition hover:bg-white/10"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            {fromEvent ? "Back to event" : "Dashboard"}
          </button>
          <div className="flex items-center gap-3">
            <p className="hidden font-mono text-[11px] uppercase tracking-[.18em] text-slate-500 sm:block">
              {when.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })} ·{" "}
              {when.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
            </p>
            <DownloadButtons exporting={exporting} onDownload={handleDownload} />
          </div>
        </motion.header>
        {exportError && (
          <p role="alert" className="-mt-2 text-right text-xs font-semibold text-accent">{exportError}</p>
        )}

        {/* hero */}
        <Card className="!p-0">
          <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top_left,hsl(71_100%_62%/.12),transparent_55%)]" />
          <div className="relative flex flex-col items-center gap-7 p-6 text-center sm:flex-row sm:gap-10 sm:p-9 sm:text-left">
            <ScoreRing percent={stats.accuracy} label="Form accuracy" />
            <div className="min-w-0 flex-1">
              <p className="mb-2 inline-flex items-center gap-2 rounded-full border border-primary/25 bg-primary/10 px-3 py-1 text-[10px] font-extrabold uppercase tracking-[.2em] text-primary">
                <Trophy className="h-3 w-3" /> Workout report
              </p>
              <h1 className="font-display text-[30px] font-extrabold uppercase leading-[1.05] tracking-tight text-slate-50 sm:text-[42px]">
                {exercise.name}
              </h1>
              {verdict && (
                <p className={cn("mt-2 font-display text-lg font-bold", verdictTone)}>{verdict.headline}</p>
              )}
              <p className="mt-2 max-w-xl text-sm leading-relaxed text-slate-400">
                {verdict?.detail ??
                  `You completed ${stats.total} ${unit} across ${recording.sets.length} set${recording.sets.length === 1 ? "" : "s"}.`}
              </p>
              <div className="mt-5 flex flex-wrap justify-center gap-2 sm:justify-start">
                <Chip icon={<Clock className="h-3.5 w-3.5" />} text={`${fmtDuration(sessionSeconds || recording.activeSeconds)} total`} />
                <Chip icon={<Layers className="h-3.5 w-3.5" />} text={`${recording.sets.length}/${targetSets} sets`} />
                <Chip icon={<Target className="h-3.5 w-3.5" />} text={`${stats.total}/${stats.targetTotal} ${unit}`} />
                {loadLabel && <Chip icon={<Dumbbell className="h-3.5 w-3.5" />} text={loadLabel} />}
              </div>
            </div>
          </div>
        </Card>

        {/* KPIs */}
        <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-6">
          <Kpi icon={<Dumbbell className="h-3.5 w-3.5" />} label={isReps ? "Total reps" : "Held"} value={<CountUp value={stats.total} />} sub={`of ${stats.targetTotal} planned`} />
          <Kpi icon={<Layers className="h-3.5 w-3.5" />} label="Sets done" value={<>{stats.setsDone}<span className="text-slate-600">/{targetSets}</span></>} sub={stats.setsDone >= targetSets ? "All sets finished" : "Target reps per set"} />
          <Kpi icon={<ShieldCheck className="h-3.5 w-3.5" />} label="Clean reps" value={<>{stats.good}<span className="text-slate-600">/{stats.good + stats.flawed}</span></>} sub={`${stats.flawed} need work`} accent={stats.flawed > stats.good ? "accent" : "primary"} />
          <Kpi icon={<Clock className="h-3.5 w-3.5" />} label="Active time" value={fmtDuration(recording.activeSeconds)} sub={restSeconds > 0 ? `${fmtDuration(restSeconds)} resting` : "no rest"} accent="sky" />
          <Kpi
            icon={<Gauge className="h-3.5 w-3.5" />}
            label={isReps ? "Avg rep tempo" : "Best streak"}
            value={isReps ? (stats.avgRep !== null ? `${stats.avgRep.toFixed(1)}s` : "—") : fmtDuration(holdBest)}
            sub={isReps ? "per repetition" : `${holdBreaks} break${holdBreaks === 1 ? "" : "s"}`}
            accent="sky"
          />
          <Kpi icon={<Flame className="h-3.5 w-3.5" />} label="Calories" value={<CountUp value={kcal} decimals={kcal < 10 ? 1 : 0} />} sub="kcal · estimated" accent="accent" />
        </div>

        {/* sets + rep timeline */}
        <div className="grid gap-4 sm:gap-5 lg:grid-cols-2">
          <Card>
            <SectionTitle icon={<Layers className="h-4 w-4" />} title="Set by set" hint={isReps ? "Bar = reps completed. White tick = your target." : "Bar = seconds held."} />
            {recording.sets.length ? (
              <SetBars sets={recording.sets} mode={recording.mode} targetFallback={target} />
            ) : (
              <p className="py-10 text-center text-sm text-slate-500">No set data was captured.</p>
            )}
          </Card>
          <Card>
            <SectionTitle icon={<Activity className="h-4 w-4" />} title={isReps ? "Rep-by-rep" : "Hold quality"} hint={isReps ? "Bar height = time per rep. Hover for detail." : undefined} />
            {isReps ? (
              <RepTimeline reps={recording.reps} />
            ) : (
              <div className="grid grid-cols-2 gap-3">
                <MiniStat label="Good seconds" value={`${stats.good}s`} />
                <MiniStat label="Flawed seconds" value={`${stats.flawed}s`} />
                <MiniStat label="Best streak" value={fmtDuration(holdBest)} />
                <MiniStat label="Form breaks" value={String(holdBreaks)} />
                {recording.formScoreAvg !== null && <MiniStat label="Avg form score" value={`${Math.round(recording.formScoreAvg)}`} />}
              </div>
            )}
          </Card>
        </div>

        {/* telemetry */}
        <Card>
          <SectionTitle
            icon={<Zap className="h-4 w-4" />}
            title="Movement telemetry"
            hint="Joint angle across the whole workout. Low = fully curled / bent, high = fully extended."
          />
          <MovementChart trace={recording.trace} reps={recording.reps} sets={recording.sets} />
          {stats.minAngle !== null && (
            <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
              <MiniStat label="Peak contraction" value={`${Math.round(stats.minAngle)}°`} />
              <MiniStat label="Full extension" value={`${Math.round(stats.maxAngle!)}°`} />
              <MiniStat label="Avg range / rep" value={stats.avgRom !== null ? `${Math.round(stats.avgRom)}°` : "—"} />
              {stats.leftMean !== null && stats.rightMean !== null ? (
                <MiniStat
                  label="Left vs right"
                  value={`${Math.abs(Math.round(stats.leftMean - stats.rightMean))}° gap`}
                />
              ) : (
                <MiniStat label="Samples" value={String(recording.trace.length)} />
              )}
            </div>
          )}
          {stats.leftMean !== null && stats.rightMean !== null && (
            <p className="mt-3 text-xs leading-relaxed text-slate-500">
              {Math.abs(stats.leftMean - stats.rightMean) < 8
                ? "Both sides moved almost identically — great symmetry."
                : `Your ${stats.leftMean < stats.rightMean ? "left" : "right"} side curled deeper on average. Try to keep both sides matched.`}
            </p>
          )}
        </Card>

        {/* body impact */}
        <div className="grid gap-4 sm:gap-5 lg:grid-cols-5">
          <Card className="lg:col-span-3">
            <SectionTitle
              icon={<Flame className="h-4 w-4" />}
              title="What your body gained"
              hint="Estimated from exercise intensity, time and body weight."
            />
            <div className="grid gap-5 sm:grid-cols-[1fr_auto] sm:items-center">
              <div className="grid grid-cols-2 gap-3">
                <div className="rounded-2xl border border-accent/20 bg-accent/[.07] p-4">
                  <p className="text-[10px] font-bold uppercase tracking-[.16em] text-accent">Energy burned</p>
                  <p className="mt-2 font-mono text-4xl font-bold tabular-nums text-slate-50">
                    <CountUp value={kcal} decimals={kcal < 10 ? 1 : 0} />
                    <span className="ml-1 text-sm font-medium text-slate-500">kcal</span>
                  </p>
                </div>
                <div className="rounded-2xl border border-primary/20 bg-primary/[.06] p-4">
                  <p className="text-[10px] font-bold uppercase tracking-[.16em] text-primary">Fat-burn equivalent</p>
                  <p className="mt-2 font-mono text-4xl font-bold tabular-nums text-slate-50">
                    <CountUp value={fatGrams} decimals={fatGrams < 10 ? 1 : 0} />
                    <span className="ml-1 text-sm font-medium text-slate-500">g</span>
                  </p>
                </div>
                <div className="col-span-2 rounded-2xl border border-white/[.07] bg-white/[.03] p-4">
                  <p className="text-[10px] font-bold uppercase tracking-[.16em] text-slate-500">Training volume</p>
                  <p className="mt-1.5 font-mono text-xl font-bold tabular-nums text-slate-100">
                    {stats.total} {unit} · {recording.sets.length} set{recording.sets.length === 1 ? "" : "s"} · {fmtDuration(sessionSeconds || recording.activeSeconds)}
                  </p>
                </div>
                {equipmentLines.length > 0 && (
                  <div data-testid="report-equipment" className="col-span-2 rounded-2xl border border-white/[.07] bg-white/[.03] p-4">
                    <p className="text-[10px] font-bold uppercase tracking-[.16em] text-slate-500">Equipment used</p>
                    <ul className="mt-2 flex flex-wrap gap-2">
                      {equipmentLines.map((line) => (
                        <li key={line} className="rounded-full border border-primary/25 bg-primary/10 px-3 py-1 text-xs font-semibold text-primary">
                          {line}
                        </li>
                      ))}
                    </ul>
                    {volumeKg !== null && (
                      <p className="mt-3 text-xs text-slate-400">
                        Volume lifted: <span className="font-mono text-sm font-bold text-slate-100" data-testid="report-volume-lifted">{formatWeight(volumeKg, weightUnit)}</span>
                        <span className="ml-1 text-slate-500">({stats.total} reps × {formatWeight(totalLoadKg(mainLoad!), weightUnit)})</span>
                      </p>
                    )}
                  </div>
                )}
              </div>
              <label className="flex flex-col gap-2 rounded-2xl border border-white/[.07] bg-white/[.03] p-4 sm:w-44">
                <span className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[.16em] text-slate-500">
                  <Scale className="h-3.5 w-3.5" /> Your weight
                </span>
                <div className="flex items-baseline gap-1.5">
                  <input
                    type="number"
                    inputMode="decimal"
                    min={30}
                    max={250}
                    value={weightKg}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (Number.isFinite(v)) setWeightKg(Math.max(30, Math.min(250, v)));
                    }}
                    className="w-full rounded-lg border border-white/10 bg-[#0a1017] px-2.5 py-1.5 font-mono text-lg font-bold text-slate-100 outline-none focus:border-primary/60"
                  />
                  <span className="text-xs text-slate-500">kg</span>
                </div>
                <span className="text-[10px] leading-snug text-slate-600">Update it for a more accurate burn.</span>
              </label>
            </div>
            <p className="mt-4 rounded-xl bg-white/[.03] px-3.5 py-2.5 text-[11px] leading-relaxed text-slate-500">
              A single session can't visibly change body weight — real fat loss and muscle gain build up over weeks. The numbers above are estimates (MET {met.toFixed(1)} × {weightKg} kg × time), shown so you can track effort session to session.
            </p>
          </Card>

          <Card className="lg:col-span-2">
            <SectionTitle icon={<Dumbbell className="h-4 w-4" />} title="Muscles worked" />
            <div className="space-y-3.5">
              {muscles.map((m, i) => (
                <div key={m.name}>
                  <div className="mb-1.5 flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-200">{m.name}</span>
                    <span className="font-mono text-slate-500">
                      {m.weight >= 0.8 ? "Primary" : m.weight >= 0.5 ? "Secondary" : "Stabiliser"}
                    </span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-white/[.06]">
                    <motion.div
                      className={cn("h-full rounded-full", m.weight >= 0.8 ? "bg-primary" : m.weight >= 0.5 ? "bg-emerald-300/80" : "bg-slate-400/60")}
                      initial={{ width: 0 }}
                      animate={{ width: `${Math.round(m.weight * 100)}%` }}
                      transition={{ duration: 0.8, delay: 0.3 + i * 0.1 }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </Card>
        </div>

        {/* coach notes + progress */}
        <div className="grid gap-4 sm:gap-5 lg:grid-cols-2">
          <Card>
            <SectionTitle icon={<AlertTriangle className="h-4 w-4" />} title="Coach notes" hint="Most frequent form cues during your sets." />
            {recording.issues.length ? (
              <ul className="space-y-2.5">
                {recording.issues.slice(0, 5).map((issue) => (
                  <li key={issue.message} className="flex items-start justify-between gap-4 rounded-xl border border-white/[.06] bg-white/[.03] px-3.5 py-3">
                    <span className="text-sm leading-snug text-slate-300">{issue.message}</span>
                    <span className="shrink-0 rounded-full bg-accent/15 px-2 py-0.5 font-mono text-[11px] font-bold text-accent">
                      ×{issue.count}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="flex items-center gap-3 rounded-xl border border-primary/20 bg-primary/[.07] p-4">
                <ShieldCheck className="h-6 w-6 shrink-0 text-primary" />
                <p className="text-sm leading-snug text-slate-300">
                  No form warnings were raised during this workout. Clean, controlled work.
                </p>
              </div>
            )}
          </Card>

          <Card>
            <SectionTitle icon={<Trophy className="h-4 w-4" />} title="Vs last session" />
            {previous ? (
              <div className="space-y-3">
                <CompareRow label={isReps ? "Total reps" : "Seconds held"} now={stats.total} before={prevTotal} />
                {mainLoad && (mainLoad.kg > 0 || (prevLoad?.kg ?? 0) > 0) && (
                  <LoadCompareRow now={mainLoad} before={prevLoad} unit={weightUnit} />
                )}
                <CompareRow label="Form accuracy" now={stats.accuracy} before={prevAcc} unit="%" />
                <CompareRow
                  label="Duration"
                  now={Math.round(sessionSeconds || recording.activeSeconds)}
                  before={prevElapsed !== null ? Math.round(prevElapsed) : null}
                  unit="s"
                  neutral
                />
                <ProgressSpark history={history} />
              </div>
            ) : (
              <p className="rounded-xl bg-white/[.03] px-4 py-6 text-center text-sm leading-relaxed text-slate-500">
                This is your first recorded session of {exercise.name}. Next time you'll see how you improved here.
              </p>
            )}
          </Card>
        </div>

        {/* actions */}
        <motion.div variants={item} className="mt-1 flex flex-col gap-3 sm:flex-row">
          {fromEvent && onEnterArena && (
            <button
              onClick={onEnterArena}
              data-testid="button-enter-arena"
              className="flex flex-1 items-center justify-center gap-2 rounded-2xl bg-primary py-4 font-display text-sm font-extrabold uppercase tracking-[.14em] text-primary-foreground transition hover:brightness-110"
            >
              <Swords className="h-4 w-4" /> Enter the arena
            </button>
          )}
          <button
            onClick={onPracticeAgain}
            data-testid="button-practice-again"
            className={cn(
              "flex flex-1 items-center justify-center gap-2 rounded-2xl py-4 font-display text-sm font-extrabold uppercase tracking-[.14em] transition",
              fromEvent
                ? "border border-white/10 bg-white/[.05] text-slate-100 hover:bg-white/10"
                : "bg-primary text-primary-foreground hover:brightness-110",
            )}
          >
            <RotateCcw className="h-4 w-4" /> Practice again
          </button>
          <button
            onClick={onFinish}
            data-testid="button-back-dashboard"
            className="flex flex-1 items-center justify-center rounded-2xl border border-white/10 py-4 font-display text-sm font-bold uppercase tracking-[.14em] text-slate-400 transition hover:bg-white/5 hover:text-slate-100 sm:flex-none sm:px-8"
          >
            {fromEvent ? "Back to event" : "Back to dashboard"}
          </button>
        </motion.div>
      </motion.main>

      {/* Off-screen light-theme layout that gets captured for PNG / PDF. */}
      <div aria-hidden style={{ position: "fixed", left: -10000, top: 0, pointerEvents: "none" }}>
        <WorkoutReportExport ref={exportRef} data={exportData} />
      </div>
    </div>
  );
}

function DownloadButtons({
  exporting, onDownload,
}: { exporting: ReportFormat | null; onDownload: (f: ReportFormat) => void }) {
  const base =
    "inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[.04] px-3.5 py-2 text-[11px] font-bold uppercase tracking-[.14em] text-slate-300 transition hover:bg-white/10 disabled:cursor-wait disabled:opacity-60";
  return (
    <div className="flex items-center gap-2">
      <button type="button" data-testid="button-download-image" disabled={exporting !== null} onClick={() => onDownload("png")} className={base}>
        {exporting === "png" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
        Image
      </button>
      <button type="button" data-testid="button-download-pdf" disabled={exporting !== null} onClick={() => onDownload("pdf")} className={base}>
        {exporting === "pdf" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileText className="h-3.5 w-3.5" />}
        PDF
      </button>
    </div>
  );
}

function Chip({ icon, text }: { icon: ReactNode; text: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[.04] px-3 py-1.5 text-xs font-semibold text-slate-300">
      <span className="text-primary">{icon}</span>
      {text}
    </span>
  );
}

function CompareRow({
  label, now, before, unit = "", neutral,
}: { label: string; now: number | null; before: number | null; unit?: string; neutral?: boolean }) {
  const display = (v: number | null) => (v === null ? "—" : unit === "s" ? formatTime(v) : `${v}${unit}`);
  return (
    <div className="flex items-center justify-between gap-3 rounded-xl border border-white/[.06] bg-white/[.03] px-3.5 py-3">
      <div className="min-w-0">
        <p className="text-[10px] font-bold uppercase tracking-[.16em] text-slate-500">{label}</p>
        <p className="mt-1 font-mono text-lg font-bold tabular-nums text-slate-100">
          {display(now)}
          <span className="ml-2 text-xs font-normal text-slate-600">was {display(before)}</span>
        </p>
      </div>
      {now !== null && before !== null && !neutral && <Delta now={now} before={before} unit={unit === "s" ? "s" : unit} />}
    </div>
  );
}

function LoadCompareRow({ now, before, unit }: { now: SessionLoad; before: SessionLoad | null; unit: WeightUnit }) {
  const noun = EQUIPMENT[now.equipment].weight?.label ?? "Load";
  const diffKg = before ? now.kg - before.kg : 0;
  const diff = Math.round(diffKg * 100) / 100;
  const shownDiff = unit === "kg" ? Math.abs(diff) : Math.round(Math.abs(diff) / 0.45359237 * 10) / 10;
  return (
    <div className="flex items-center justify-between gap-3 rounded-xl border border-white/[.06] bg-white/[.03] px-3.5 py-3">
      <div className="min-w-0">
        <p className="text-[10px] font-bold uppercase tracking-[.16em] text-slate-500">{noun}</p>
        <p className="mt-1 font-mono text-lg font-bold tabular-nums text-slate-100">
          {now.kg > 0 ? formatWeight(now.kg, unit) : "No weight"}
          <span className="ml-2 text-xs font-normal text-slate-600">
            was {before ? (before.kg > 0 ? formatWeight(before.kg, unit) : "no weight") : "—"}
          </span>
        </p>
      </div>
      {before && diff !== 0 && (
        <span
          className={cn(
            "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold",
            diff > 0 ? "bg-primary/15 text-primary" : "bg-white/5 text-slate-400",
          )}
        >
          {diff > 0 ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />}
          {shownDiff}
          {unit}
        </span>
      )}
    </div>
  );
}
