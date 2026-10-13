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
    <header className="flex items-center justify-between border-b border-white/8 px-5 py-4 md:px-8">
      <div className="flex items-center gap-3">
        <div className="grid h-10 w-10 place-items-center rounded-xl border border-primary/20 bg-primary/8 text-primary"><Activity size={19}/></div>
        <div><p className="text-[10px] font-bold uppercase tracking-[.2em] text-primary">Live analytics</p><h2 className="font-display text-lg font-bold text-slate-100">{exerciseName}</h2></div>
      </div>
      <button type="button" aria-label="Close fullscreen analytics" data-testid="button-close-analytics" onClick={onClose} className="flex items-center gap-2 rounded-xl border border-white/10 bg-white/4 px-3 py-2 text-xs font-bold text-slate-300 transition hover:bg-white/8">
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
            <span className="rounded-lg border border-white/8 bg-white/3 px-2.5 py-1.5 font-mono text-xs text-slate-400">{elapsedLabel} elapsed</span>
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
              {data?.alignment_ok !== undefined && <span className="rounded-lg bg-white/4 px-2.5 py-1.5">Alignment: {data.alignment_ok ? "OK" : data.alignment_issue ?? "Needs attention"}</span>}
              {finite(data?.rep_avg_speed) !== null && <span className="rounded-lg bg-white/4 px-2.5 py-1.5">Avg speed: {finite(data.rep_avg_speed)!.toFixed(2)}</span>}
              {finite(data?.form_score) !== null && <span className="rounded-lg bg-white/4 px-2.5 py-1.5">Form score: {finite(data.form_score)!.toFixed(0)}</span>}
              {finite(data?.best_streak_seconds) !== null && <span className="rounded-lg bg-white/4 px-2.5 py-1.5">Best streak: {formatTime(finite(data.best_streak_seconds)!)}</span>}
              {finite(data?.break_count) !== null && <span className="rounded-lg bg-white/4 px-2.5 py-1.5">Breaks: {finite(data.break_count)}</span>}
            </div>
            {(data?.feedback || data?.framing_message || data?.position_message) && <p className="mt-4 border-t border-white/[.07] pt-3 text-sm leading-relaxed text-slate-300">{data.feedback ?? data.framing_message ?? data.position_message}</p>}
          </div>
          <div className="analytics-card">
            <p className="text-[10px] font-bold uppercase tracking-[.17em] text-slate-500">Session timing</p>
            <p className="mt-2 font-mono text-3xl font-bold tabular-nums text-slate-100">{elapsedLabel}</p>
            <p className="mt-1 text-xs text-slate-500">{data?.elapsed_time != null ? "Elapsed from live telemetry" : "Session elapsed"}</p>
            <div className="mt-5 h-1.5 overflow-hidden rounded-full bg-white/8"><div className="h-full rounded-full bg-primary transition-[width] duration-500" style={{ width: `${Math.min(100, Math.max(0, ((progress ?? 0) / Math.max(1, finite(mode === "reps" ? data?.target_reps : data?.target_seconds) ?? target)) * 100))}%` }}/></div>
          </div>
        </section>
        {mode === "reps" && timeline.length > 0 && <section className="analytics-card">
          <p className="text-[10px] font-bold uppercase tracking-[.17em] text-slate-500">Rep timeline</p>
          <div className="mt-3 flex flex-wrap gap-2">{timeline.slice(-24).map((sample, index) => <div key={`${sample.at}-${index}`} className="rounded-lg border border-white/8 bg-[#111821] px-3 py-2"><span className="block text-[9px] uppercase tracking-wider text-slate-500">Rep {sample.repCount ?? index + 1}</span><span className="mt-1 block font-mono text-sm text-slate-200">{sample.repDuration!.toFixed(2)}s</span></div>)}</div>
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
  const width = 760;
  const height = 188;
  const plot = { left: 48, right: 748, top: 16, bottom: 148 };
  const orderedSamples = samples
    .filter((sample) => Number.isFinite(sample.at))
    .slice(-450)
    .sort((a, b) => a.at - b.at);
  const direct = orderedSamples.filter((sample) => sample.angle !== null);
  const left = orderedSamples.filter((sample) => sample.leftAngle !== null);
  const right = orderedSamples.filter((sample) => sample.rightAngle !== null);
  const values = [...direct, ...left, ...right];
  const label =
    direct.at(-1)?.angleLabel ??
    left.at(-1)?.angleLabel ??
    right.at(-1)?.angleLabel ??
    "Movement angle";
  const hasSamples = values.length > 0;
  const firstAt = orderedSamples[0]?.at ?? 0;
  const lastAt = orderedSamples.at(-1)?.at ?? firstAt;
  const timeSpan = Math.max(1, lastAt - firstAt);
  const plotWidth = plot.right - plot.left;
  const plotHeight = plot.bottom - plot.top;
  const xForSample = (sample: TelemetrySample, index: number) =>
    firstAt === lastAt
      ? plot.left + (index / Math.max(1, orderedSamples.length - 1)) * plotWidth
      : plot.left + ((sample.at - firstAt) / timeSpan) * plotWidth;
  const yForAngle = (value: number) =>
    plot.bottom - (Math.max(0, Math.min(180, value)) / 180) * plotHeight;
  const pathFor = (getValue: (sample: TelemetrySample) => number | null) => {
    let drawing = false;
    return orderedSamples
      .map((sample, index) => {
        const value = getValue(sample);
        if (value === null || !Number.isFinite(value)) {
          drawing = false;
          return "";
        }
        const command = drawing ? "L" : "M";
        drawing = true;
        return `${command}${xForSample(sample, index).toFixed(1)},${yForAngle(value).toFixed(1)}`;
      })
      .filter(Boolean)
      .join(" ");
  };
  const reverseSamples = [...orderedSamples].reverse();
  const latestSample = reverseSamples.find((sample) =>
    sample.angle !== null || sample.leftAngle !== null || sample.rightAngle !== null
  );
  const latestValue = latestSample?.angle ?? latestSample?.leftAngle ?? latestSample?.rightAngle ?? null;
  const formatSampleTime = (timestamp: number) =>
    new Date(timestamp).toLocaleTimeString([], { minute: "2-digit", second: "2-digit" });
  const series = [
    { key: "overall", label, color: "#d5f66f", accessor: (sample: TelemetrySample) => sample.angle },
    { key: "left", label: "Left side", color: "#86c7d4", accessor: (sample: TelemetrySample) => sample.leftAngle },
    { key: "right", label: "Right side", color: "#d7a9ef", accessor: (sample: TelemetrySample) => sample.rightAngle },
  ].filter(({ accessor }) => orderedSamples.some((sample) => accessor(sample) !== null));

  return (
    <section
      className="shrink-0 rounded-[1.25rem] border border-white/8 bg-[#151c25] p-4 sm:p-5"
      aria-label={`${exerciseName} live movement chart`}
    >
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-[.18em] text-slate-500">Movement over time</p>
          <h2 className="mt-1 text-sm font-bold text-slate-100">{hasSamples ? label : "Waiting for movement data"}</h2>
          <p className="mt-1 text-xs text-slate-500">Joint angle, measured in degrees</p>
        </div>
        <div className="flex items-center gap-2">
          {latestValue !== null && (
            <span className="rounded-lg border border-primary/20 bg-primary/8 px-2.5 py-1.5 font-mono text-xs font-bold tabular-nums text-primary">
              {latestValue.toFixed(1)}°
              <span className="ml-1.5 font-sans text-[10px] font-semibold text-slate-400">latest</span>
            </span>
          )}
          <span className="rounded-lg border border-white/8 bg-white/3 px-2.5 py-1.5 font-mono text-[10px] text-slate-400">
            Scale 0–180°
          </span>
        </div>
      </div>
      {hasSamples ? (
        <>
          <div className="overflow-hidden rounded-xl border border-white/5 bg-[#0c1219]">
            <svg viewBox={`0 0 ${width} ${height}`} className="h-36 w-full sm:h-40" role="img" aria-label={`${label} in degrees over session time, on a fixed 0 to 180 degree scale`}>
              {[180, 90, 0].map((tick) => {
                const y = yForAngle(tick);
                return (
                  <g key={tick}>
                    <text x="8" y={y + 4} fill="#748091" fontSize="11" fontFamily="monospace">{tick}°</text>
                    <line x1={plot.left} x2={plot.right} y1={y} y2={y} stroke="rgba(255,255,255,.09)" strokeDasharray={tick === 90 ? "3 5" : "0"} />
                  </g>
                );
              })}
              {series.map(({ key, label: seriesLabel, color, accessor }) => {
                const seriesSamples = orderedSamples.filter((sample) => accessor(sample) !== null);
                const latestSample = seriesSamples.at(-1);
                const latestIndex = latestSample ? orderedSamples.indexOf(latestSample) : -1;
                return (
                  <g key={key}>
                    {seriesSamples.length > 1 && (
                      <path d={pathFor(accessor)} fill="none" stroke={color} strokeWidth={key === "overall" ? 2.8 : 2.2} strokeLinecap="round" strokeLinejoin="round" opacity={key === "overall" ? 1 : 0.9}>
                        <title>{seriesLabel} angle measurements</title>
                      </path>
                    )}
                    {latestSample && latestIndex >= 0 && (
                      <circle cx={xForSample(latestSample, latestIndex)} cy={yForAngle(accessor(latestSample)!)} r="3.5" fill={color} stroke="#0c1219" strokeWidth="1.5">
                        <title>{`${seriesLabel}: ${accessor(latestSample)!.toFixed(1)}°`}</title>
                      </circle>
                    )}
                  </g>
                );
              })}
              <text x={plot.left} y="178" fill="#748091" fontSize="10" fontFamily="monospace">{formatSampleTime(firstAt)}</text>
              <text x={plot.right} y="178" fill="#748091" fontSize="10" textAnchor="end" fontFamily="monospace">{formatSampleTime(lastAt)}</text>
              <text x={(plot.left + plot.right) / 2} y="178" fill="#596575" fontSize="10" textAnchor="middle">SESSION TIME</text>
            </svg>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2" aria-label="Chart legend">
            {series.map(({ key, label: seriesLabel, color }) => (
              <span key={key} className="inline-flex items-center gap-2 text-xs text-slate-300">
                <i className="h-0.5 w-4 rounded-full" style={{ backgroundColor: color }} />
                {seriesLabel}
              </span>
            ))}
            <span className="ml-auto text-[10px] text-slate-500">{orderedSamples.length} samples · latest 90 seconds</span>
          </div>
          <p className="mt-2 text-[10px] leading-relaxed text-slate-500">
            Read the angle from the vertical scale and follow the line from left (earlier) to right (later).
          </p>
        </>
      ) : (
        <div className="grid min-h-36 place-items-center rounded-xl border border-dashed border-white/10 bg-[#0c1219] px-5 text-center">
          <div>
            <p className="text-sm font-semibold text-slate-300">No angle data yet</p>
            <p className="mt-1 text-xs text-slate-500">The chart will appear when movement tracking starts.</p>
          </div>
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
