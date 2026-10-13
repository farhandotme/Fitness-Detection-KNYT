import { X, Activity, TrendingUp } from "lucide-react";
import { formatTime } from "@/utils/formatTime";
import type { ExerciseMode } from "@/config/exercises";
import { getPrimaryAngle } from "@/utils/angleTelemetry";

export interface TelemetrySample {
  at: number;
  elapsed: number | null;
  repCount: number | null;
  holdSeconds: number | null;
  angle: number | null;
  angleLabel: string | null;
  leftAngle: number | null;
  rightAngle: number | null;
  good: number | null;
  flawed: number | null;
  stage: string | null;
  feedback: string | null;
  repCompleted: boolean;
  repDuration: number | null;
}

export interface SessionSummary {
  exerciseId: string;
  completedAt: number;
  mode: ExerciseMode;
  good: number | null;
  flawed: number | null;
  total: number | null;
  elapsed: number | null;
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function polyline(values: number[], width: number, height: number, min: number, max: number) {
  if (values.length < 2) return "";
  const span = max - min || 1;
  return values.map((value, index) => {
    const x = 8 + (index / (values.length - 1)) * (width - 16);
    const y = height - 8 - ((value - min) / span) * (height - 16);
    return `${index ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(" ");
}

function Metric({ label, value }: { label: string; value: string | number }) {
  return <div className="rounded-xl border border-white/[.08] bg-[#111821] px-4 py-3">
    <p className="text-[10px] font-bold uppercase tracking-[.16em] text-slate-500">{label}</p>
    <p className="mt-1.5 font-mono text-lg font-bold tabular-nums text-slate-100">{value}</p>
  </div>;
}

export function SessionAnalytics({
  mode, exerciseName, samples, data, currentSet, targetSets, target, elapsedLabel,
  previous, history, onClose,
}: {
  mode: ExerciseMode;
  exerciseName: string;
  samples: TelemetrySample[];
  data: any;
  currentSet: number;
  targetSets: number;
  target: number;
  elapsedLabel: string;
  previous: SessionSummary | null;
  history: SessionSummary[];
  onClose: () => void;
}) {
  const width = 700;
  const height = 180;
  const recentSamples = samples.filter((sample) => Date.now() - sample.at <= 90_000);
  const direct = recentSamples.filter((sample) => sample.angle !== null);
  const left = recentSamples.filter((sample) => sample.leftAngle !== null);
  const right = recentSamples.filter((sample) => sample.rightAngle !== null);
  const angleValues = [...direct.map((sample) => sample.angle!), ...left.map((sample) => sample.leftAngle!), ...right.map((sample) => sample.rightAngle!)];
  const angleMin = angleValues.length ? Math.min(...angleValues) : 0;
  const angleMax = angleValues.length ? Math.max(...angleValues) : 0;
  const angleLabel = direct.at(-1)?.angleLabel ?? left.at(-1)?.angleLabel ?? right.at(-1)?.angleLabel ?? "Movement angle";
  const yLabel = `${angleLabel} (°)`;
  const timeline = [...new Map(recentSamples
    .filter((sample) => sample.repCompleted && sample.repDuration !== null)
    .map((sample, index) => [sample.repCount ?? `${sample.at}-${index}`, sample])).values()];
  const progress = mode === "reps"
    ? finite(data?.rep_count)
    : finite(data?.hold_seconds);
  const good = finite(mode === "reps" ? data?.good_reps : data?.good_seconds);
  const flawed = finite(mode === "reps" ? data?.flawed_reps : data?.flawed_seconds);
  const historical = history.filter((session) => session.total !== null && Number.isFinite(session.total));
  const historicalValues = [
    ...historical.map((session) => session.total!),
    ...historical.flatMap((session) => session.good === null ? [] : [session.good]),
  ];
  const historyMin = historicalValues.length ? Math.min(...historicalValues) : 0;
  const historyMax = historicalValues.length ? Math.max(...historicalValues) : 0;

  return <section className="analytics-screen" aria-label="Fullscreen workout analytics">
    <header className="flex items-center justify-between border-b border-white/[.08] px-5 py-4 md:px-8">
      <div className="flex items-center gap-3">
        <div className="grid h-10 w-10 place-items-center rounded-xl border border-primary/20 bg-primary/[.08] text-primary"><Activity size={19}/></div>
        <div><p className="text-[10px] font-bold uppercase tracking-[.2em] text-primary">Live analytics</p><h2 className="font-display text-lg font-bold text-slate-100">{exerciseName}</h2></div>
      </div>
      <button type="button" aria-label="Close fullscreen analytics" data-testid="button-close-analytics" onClick={onClose} className="flex items-center gap-2 rounded-xl border border-white/10 bg-white/[.04] px-3 py-2 text-xs font-bold text-slate-300 transition hover:bg-white/[.08]">
        <X size={16}/><span className="hidden sm:inline">Close analytics</span>
      </button>
    </header>
    <div className="analytics-content">
      <div className="analytics-details">
        <div className="grid grid-cols-2 gap-2.5">
          <Metric label={mode === "reps" ? "Repetitions" : "Hold duration"} value={mode === "reps" ? `${finite(data?.rep_count) ?? 0} / ${finite(data?.target_reps) ?? target}` : `${formatTime(finite(data?.hold_seconds) ?? 0)} / ${formatTime(finite(data?.target_seconds) ?? target)}`}/>
          <Metric label="Set" value={`${Math.min(currentSet, targetSets)} / ${targetSets}`}/>
          <Metric label={mode === "reps" ? "Good reps" : "Good time"} value={good === null ? "—" : mode === "reps" ? good : formatTime(good)}/>
          <Metric label={mode === "reps" ? "Flawed reps" : "Flawed time"} value={flawed === null ? "—" : mode === "reps" ? flawed : formatTime(flawed)}/>
        </div>
        <section className="analytics-card">
          <div className="mb-4 flex items-start justify-between gap-3">
            <div><p className="text-[10px] font-bold uppercase tracking-[.17em] text-slate-500">Movement trace</p><h3 className="mt-1 font-display text-base font-bold text-slate-100">{direct.length || left.length || right.length ? yLabel : "Waiting for angle telemetry"}</h3></div>
            <span className="rounded-lg border border-white/[.08] bg-white/[.03] px-2.5 py-1.5 font-mono text-xs text-slate-400">{elapsedLabel} elapsed</span>
          </div>
          {direct.length || left.length || right.length ? <>
            <div className="h-48 w-full overflow-hidden rounded-lg bg-[#0c1219]">
              <svg viewBox={`0 0 ${width} ${height}`} className="h-full w-full" role="img" aria-label="Live angle measurements over sample time">
                {[0, 1, 2, 3].map((i) => <line key={i} x1="8" x2={width-8} y1={20+i*45} y2={20+i*45} stroke="rgba(255,255,255,.07)" strokeDasharray="3 6"/> )}
                {direct.length > 1 && <path d={polyline(direct.map((s) => s.angle!), width, height, angleMin, angleMax)} fill="none" stroke="#d5f66f" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><title>{`${angleLabel}: ${direct.at(-1)!.angle!.toFixed(1)}° at ${new Date(direct.at(-1)!.at).toLocaleTimeString([], { minute: "2-digit", second: "2-digit" })}`}</title></path>}
                {left.length > 1 && <path d={polyline(left.map((s) => s.leftAngle!), width, height, angleMin, angleMax)} fill="none" stroke="#86c7d4" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><title>{`Left ${angleLabel}: ${left.at(-1)!.leftAngle!.toFixed(1)}° at ${new Date(left.at(-1)!.at).toLocaleTimeString([], { minute: "2-digit", second: "2-digit" })}`}</title></path>}
                {right.length > 1 && <path d={polyline(right.map((s) => s.rightAngle!), width, height, angleMin, angleMax)} fill="none" stroke="#d7a9ef" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><title>{`Right ${angleLabel}: ${right.at(-1)!.rightAngle!.toFixed(1)}° at ${new Date(right.at(-1)!.at).toLocaleTimeString([], { minute: "2-digit", second: "2-digit" })}`}</title></path>}
              </svg>
            </div>
            <div className="mt-3 flex flex-wrap gap-x-4 gap-y-2 text-[11px] text-slate-400">
              <span className="font-mono text-[10px] text-slate-500">{angleMin.toFixed(1)}° — {angleMax.toFixed(1)}°</span>
              {direct.length > 0 && <span className="flex items-center gap-2"><i className="h-2 w-2 rounded-full bg-primary"/>Measured angle (degrees)</span>}
              {left.length > 0 && <span className="flex items-center gap-2"><i className="h-2 w-2 rounded-full bg-[#86c7d4]"/>Left series (degrees)</span>}
              {right.length > 0 && <span className="flex items-center gap-2"><i className="h-2 w-2 rounded-full bg-[#d7a9ef]"/>Right series (degrees)</span>}
              <span className="ml-auto">Samples: {recentSamples.length} / 450 · recent window</span>
            </div>
            {recentSamples.length > 1 && <div className="mt-2 flex justify-between font-mono text-[10px] text-slate-600"><span>{new Date(recentSamples[0].at).toLocaleTimeString([], { minute: "2-digit", second: "2-digit" })}</span><span>{new Date(recentSamples[recentSamples.length-1].at).toLocaleTimeString([], { minute: "2-digit", second: "2-digit" })}</span></div>}
          </> : <div className="grid h-48 place-items-center rounded-lg border border-dashed border-white/10 bg-[#0c1219] px-6 text-center text-sm text-slate-500">No angle samples have been supplied by this exercise yet.</div>}
        </section>
        <section className="grid gap-3 md:grid-cols-2">
          <div className="analytics-card">
            <p className="text-[10px] font-bold uppercase tracking-[.17em] text-slate-500">Current movement</p>
            <p className="mt-2 text-xl font-bold capitalize text-slate-100">{data?.stage?.replace(/_/g, " ") ?? data?.hold_state?.replace(/_/g, " ") ?? "Waiting for movement"}</p>
            <div className="mt-4 flex flex-wrap gap-2 text-xs text-slate-400">
              {data?.alignment_ok !== undefined && <span className="rounded-lg bg-white/[.04] px-2.5 py-1.5">Alignment: {data.alignment_ok ? "OK" : data.alignment_issue ?? "Needs attention"}</span>}
              {finite(data?.rep_avg_speed) !== null && <span className="rounded-lg bg-white/[.04] px-2.5 py-1.5">Avg speed: {finite(data.rep_avg_speed)!.toFixed(2)}</span>}
              {finite(data?.form_score) !== null && <span className="rounded-lg bg-white/[.04] px-2.5 py-1.5">Form score: {finite(data.form_score)!.toFixed(0)}</span>}
              {finite(data?.best_streak_seconds) !== null && <span className="rounded-lg bg-white/[.04] px-2.5 py-1.5">Best streak: {formatTime(finite(data.best_streak_seconds)!)}</span>}
              {finite(data?.break_count) !== null && <span className="rounded-lg bg-white/[.04] px-2.5 py-1.5">Breaks: {finite(data.break_count)}</span>}
            </div>
            {(data?.feedback || data?.framing_message || data?.position_message) && <p className="mt-4 border-t border-white/[.07] pt-3 text-sm leading-relaxed text-slate-300">{data.feedback ?? data.framing_message ?? data.position_message}</p>}
          </div>
          <div className="analytics-card">
            <p className="text-[10px] font-bold uppercase tracking-[.17em] text-slate-500">Session timing</p>
            <p className="mt-2 font-mono text-3xl font-bold tabular-nums text-slate-100">{elapsedLabel}</p>
            <p className="mt-1 text-xs text-slate-500">{data?.elapsed_time != null ? "Elapsed from live telemetry" : "Session elapsed"}</p>
            <div className="mt-5 h-1.5 overflow-hidden rounded-full bg-white/[.08]"><div className="h-full rounded-full bg-primary transition-[width] duration-500" style={{ width: `${Math.min(100, Math.max(0, ((progress ?? 0) / Math.max(1, finite(mode === "reps" ? data?.target_reps : data?.target_seconds) ?? target)) * 100))}%` }}/></div>
          </div>
        </section>
        {mode === "reps" && timeline.length > 0 && <section className="analytics-card">
          <p className="text-[10px] font-bold uppercase tracking-[.17em] text-slate-500">Rep timeline</p>
          <div className="mt-3 flex flex-wrap gap-2">{timeline.slice(-24).map((sample, index) => <div key={`${sample.at}-${index}`} className="rounded-lg border border-white/[.08] bg-[#111821] px-3 py-2"><span className="block text-[9px] uppercase tracking-wider text-slate-500">Rep {sample.repCount ?? index + 1}</span><span className="mt-1 block font-mono text-sm text-slate-200">{sample.repDuration!.toFixed(2)}s</span></div>)}</div>
        </section>}
        <section className="analytics-card">
          <div className="flex items-center gap-2 text-primary"><TrendingUp size={15}/><p className="text-[10px] font-bold uppercase tracking-[.17em]">Historical comparison</p></div>
          {previous ? <div className="mt-3 grid grid-cols-2 gap-3">
            <Metric label="Previous session" value={new Date(previous.completedAt).toLocaleDateString()}/>
            <Metric label={mode === "reps" ? "Prior reps" : "Prior hold"} value={previous.total === null ? "—" : mode === "reps" ? previous.total : formatTime(previous.total)}/>
            <Metric label={mode === "reps" ? "Prior good reps" : "Prior good time"} value={previous.good === null ? "—" : mode === "reps" ? previous.good : formatTime(previous.good)}/>
            <Metric label={mode === "reps" ? "Prior flawed reps" : "Prior flawed time"} value={previous.flawed === null ? "—" : mode === "reps" ? previous.flawed : formatTime(previous.flawed)}/>
          </div> : <p className="mt-3 text-sm text-slate-400">No completed session history is available for this exercise yet.</p>}
          {historical.length > 1 ? <>
            <div className="mt-4 h-36 overflow-hidden rounded-lg bg-[#0c1219]">
              <svg viewBox={`0 0 ${width} 132`} className="h-full w-full" role="img" aria-label={`Completed ${mode === "reps" ? "repetitions" : "hold duration"} and good-form history`}>
                {[0, 1, 2].map((index) => <line key={index} x1="8" x2={width - 8} y1={18 + index * 48} y2={18 + index * 48} stroke="rgba(255,255,255,.07)" strokeDasharray="3 6" />)}
                {historical.length > 1 && <path d={polyline(historical.map((session) => session.total!), width, 132, historyMin, historyMax)} fill="none" stroke="#86c7d4" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><title>{mode === "reps" ? "Completed reps" : "Completed hold seconds"} across saved sessions</title></path>}
                {historical.filter((session) => session.good !== null).length > 1 && <path d={polyline(historical.filter((session) => session.good !== null).map((session) => session.good!), width, 132, historyMin, historyMax)} fill="none" stroke="#d5f66f" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><title>{mode === "reps" ? "Good reps" : "Good hold seconds"} across saved sessions</title></path>}
              </svg>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[10px] text-slate-400">
              <span>{mode === "reps" ? "Repetitions" : "Hold duration"} and good-form values from completed sessions only</span>
              {mode === "reps" ? <span>{historyMin}–{historyMax} reps</span> : <span>{formatTime(historyMin)}–{formatTime(historyMax)}</span>}
            </div>
            <div className="mt-1 flex justify-between font-mono text-[9px] text-slate-600">
              <span>{new Date(historical[0].completedAt).toLocaleDateString()}</span>
              <span>{new Date(historical.at(-1)!.completedAt).toLocaleDateString()}</span>
            </div>
          </> : <p className="mt-3 text-xs text-slate-500">A trend line appears after two completed sessions have been saved.</p>}
        </section>
      </div>
    </div>
  </section>;
}

export function LiveAngleChart({
  samples,
  exerciseName,
}: {
  samples: TelemetrySample[];
  exerciseName: string;
}) {
  const width = 700;
  const height = 132;
  const direct = samples.filter((sample) => sample.angle !== null);
  const left = samples.filter((sample) => sample.leftAngle !== null);
  const right = samples.filter((sample) => sample.rightAngle !== null);
  const values = [
    ...direct.map((sample) => sample.angle!),
    ...left.map((sample) => sample.leftAngle!),
    ...right.map((sample) => sample.rightAngle!),
  ];
  const min = values.length ? Math.min(...values) : 0;
  const max = values.length ? Math.max(...values) : 0;
  const label =
    direct.at(-1)?.angleLabel ??
    left.at(-1)?.angleLabel ??
    right.at(-1)?.angleLabel ??
    "Movement angle";
  const hasSamples = values.length > 0;

  return (
    <section
      className="shrink-0 rounded-[1.25rem] border border-white/[.08] bg-[#151c25] p-4"
      aria-label={`${exerciseName} live movement chart`}
    >
      <div className="mb-3 flex items-start justify-between gap-3">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-[.18em] text-slate-500">Live movement</p>
          <h2 className="mt-1 text-sm font-bold text-slate-100">{hasSamples ? `${label} · degrees` : "Waiting for movement data"}</h2>
        </div>
        {hasSamples && <span className="font-mono text-[10px] text-slate-500">{min.toFixed(0)}° — {max.toFixed(0)}°</span>}
      </div>
      {hasSamples ? (
        <>
          <div className="h-24 overflow-hidden rounded-lg bg-[#0c1219]">
            <svg viewBox={`0 0 ${width} ${height}`} className="h-full w-full" role="img" aria-label={`${label} angle measurements over time`}>
              {[0, 1, 2].map((index) => (
                <line key={index} x1="8" x2={width - 8} y1={18 + index * 48} y2={18 + index * 48} stroke="rgba(255,255,255,.07)" strokeDasharray="3 6" />
              ))}
              {direct.length > 1 && <path d={polyline(direct.map((sample) => sample.angle!), width, height, min, max)} fill="none" stroke="#d5f66f" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><title>{`${label}: ${direct.at(-1)!.angle!.toFixed(1)}° at ${new Date(direct.at(-1)!.at).toLocaleTimeString([], { minute: "2-digit", second: "2-digit" })}`}</title></path>}
              {left.length > 1 && <path d={polyline(left.map((sample) => sample.leftAngle!), width, height, min, max)} fill="none" stroke="#86c7d4" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><title>{`Left ${label}: ${left.at(-1)!.leftAngle!.toFixed(1)}° at ${new Date(left.at(-1)!.at).toLocaleTimeString([], { minute: "2-digit", second: "2-digit" })}`}</title></path>}
              {right.length > 1 && <path d={polyline(right.map((sample) => sample.rightAngle!), width, height, min, max)} fill="none" stroke="#d7a9ef" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><title>{`Right ${label}: ${right.at(-1)!.rightAngle!.toFixed(1)}° at ${new Date(right.at(-1)!.at).toLocaleTimeString([], { minute: "2-digit", second: "2-digit" })}`}</title></path>}
              {direct.length === 1 && <circle cx={width / 2} cy={height / 2} r="4" fill="#d5f66f" />}
              {left.length === 1 && <circle cx={width / 2} cy={height / 2} r="4" fill="#86c7d4" />}
              {right.length === 1 && <circle cx={width / 2} cy={height / 2} r="4" fill="#d7a9ef" />}
            </svg>
          </div>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[10px] text-slate-400">
            {direct.length > 0 && <span className="inline-flex items-center gap-1.5"><i className="h-1.5 w-1.5 rounded-full bg-primary" />Measured</span>}
            {left.length > 0 && <span className="inline-flex items-center gap-1.5"><i className="h-1.5 w-1.5 rounded-full bg-[#86c7d4]" />Left</span>}
            {right.length > 0 && <span className="inline-flex items-center gap-1.5"><i className="h-1.5 w-1.5 rounded-full bg-[#d7a9ef]" />Right</span>}
            <span className="ml-auto text-slate-500">{samples.length} recent samples</span>
          </div>
          {samples.length > 1 && (
            <div className="mt-1 flex justify-between font-mono text-[9px] text-slate-600" aria-label="Chart sample times">
              <span>{new Date(samples[0].at).toLocaleTimeString([], { minute: "2-digit", second: "2-digit" })}</span>
              <span>{new Date(samples[samples.length - 1].at).toLocaleTimeString([], { minute: "2-digit", second: "2-digit" })}</span>
            </div>
          )}
        </>
      ) : (
        <div className="grid h-24 place-items-center rounded-lg border border-dashed border-white/10 bg-[#0c1219] px-4 text-center text-xs text-slate-500">
          No angle measurement has been supplied by this exercise yet.
        </div>
      )}
    </section>
  );
}

export function toTelemetrySample(value: any): TelemetrySample | null {
  if (!value || typeof value !== "object") return null;
  const elapsed = finite(value.elapsed_time);
  const primaryAngle = getPrimaryAngle(value);
  const angleValue = [
    value.smoothed_angle, value.angle, value.smoothed_tuck_angle,
    value.tuck_angle, value.elbow_angle, value.knee_angle, value.hip_angle,
    value.alignment_angle, value.lean_angle, value.torso_angle,
  ].map(finite).find((angle) => angle !== null) ?? null;
  const sample: TelemetrySample = {
    at: Date.now(),
    elapsed,
    repCount: finite(value.rep_count),
    holdSeconds: finite(value.hold_seconds),
    angle: primaryAngle?.value ?? angleValue,
    angleLabel: primaryAngle?.label ?? null,
    leftAngle: finite(value.left_elbow_angle) ?? finite(value.left_knee_angle) ?? finite(value.left_hip_angle) ?? finite(value.left_angle) ?? finite(value.left_thigh_angle) ?? finite(value.left_arm_reach_angle) ?? finite(value.left_leg_reach_angle),
    rightAngle: finite(value.right_elbow_angle) ?? finite(value.right_knee_angle) ?? finite(value.right_hip_angle) ?? finite(value.right_angle) ?? finite(value.right_thigh_angle) ?? finite(value.right_arm_reach_angle) ?? finite(value.right_leg_reach_angle),
    good: finite(value.good_reps) ?? finite(value.good_seconds),
    flawed: finite(value.flawed_reps) ?? finite(value.flawed_seconds),
    stage: typeof value.stage === "string" ? value.stage : typeof value.hold_state === "string" ? value.hold_state : null,
    feedback: typeof value.feedback === "string" ? value.feedback : null,
    repCompleted: value.rep_completed === true,
    repDuration: finite(value.rep_duration),
  };
  return sample;
}
