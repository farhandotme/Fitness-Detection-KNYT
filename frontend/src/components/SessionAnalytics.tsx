import { useRef } from "react";
import type { SessionLoad } from "@/config/equipment";
import { X, Activity, TrendingUp } from "lucide-react";
import { formatTime } from "@/utils/formatTime";
import type { ExerciseMode } from "@/config/exercises";
import { getPrimaryAngle, getArmAngle } from "@/utils/angleTelemetry";
import { cn } from "@/lib/utils";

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
  /** Equipment weight used in this session (kg per implement), when the exercise has any. */
  loads?: SessionLoad[];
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
  return <div className="min-w-0 rounded-xl border border-white/[.08] bg-[#111821] px-3.5 py-2.5">
    <p className="truncate text-[10px] font-bold uppercase tracking-[.16em] text-slate-500">{label}</p>
    <p className="mt-1 truncate font-mono text-lg font-bold leading-tight tabular-nums text-slate-100">{value}</p>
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

  const hasTrace = direct.length > 0 || left.length > 0 || right.length > 0;
  const fmtClock = (at: number) => new Date(at).toLocaleTimeString([], { minute: "2-digit", second: "2-digit" });
  const goalValue = Math.max(1, finite(mode === "reps" ? data?.target_reps : data?.target_seconds) ?? target);
  const progressPct = Math.min(100, Math.max(0, ((progress ?? 0) / goalValue) * 100));
  const stageText = data?.stage?.replace(/_/g, " ") ?? data?.hold_state?.replace(/_/g, " ") ?? "Waiting for movement";
  const coachLine = data?.feedback ?? data?.framing_message ?? data?.position_message;

  return <section className="analytics-screen" aria-label="Fullscreen workout analytics">
    <header className="flex items-center justify-between border-b border-white/8 px-5 py-3 md:px-6 [@media(max-height:760px)]:py-2">
      <div className="flex items-center gap-3">
        <div className="grid h-9 w-9 place-items-center rounded-xl border border-primary/20 bg-primary/8 text-primary"><Activity size={18}/></div>
        <div><p className="text-[10px] font-bold uppercase tracking-[.2em] text-primary">Live analytics</p><h2 className="font-display text-lg font-bold leading-tight text-slate-100">{exerciseName}</h2></div>
      </div>
      <button type="button" aria-label="Close fullscreen analytics" data-testid="button-close-analytics" onClick={onClose} className="flex items-center gap-2 rounded-xl border border-white/10 bg-white/4 px-3 py-2 text-xs font-bold text-slate-300 transition hover:bg-white/8">
        <X size={16}/><span className="hidden sm:inline">Close analytics</span>
      </button>
    </header>
    <div className="analytics-content">
      <div className="analytics-details">
        {/* Headline numbers: always one row on desktop */}
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          <Metric label={mode === "reps" ? "Repetitions" : "Hold duration"} value={mode === "reps" ? `${finite(data?.rep_count) ?? 0} / ${finite(data?.target_reps) ?? target}` : `${formatTime(finite(data?.hold_seconds) ?? 0)} / ${formatTime(finite(data?.target_seconds) ?? target)}`}/>
          <Metric label="Set" value={`${Math.min(currentSet, targetSets)} / ${targetSets}`}/>
          <Metric label={mode === "reps" ? "Good reps" : "Good time"} value={good === null ? "—" : mode === "reps" ? good : formatTime(good)}/>
          <Metric label={mode === "reps" ? "Flawed reps" : "Flawed time"} value={flawed === null ? "—" : mode === "reps" ? flawed : formatTime(flawed)}/>
        </div>

        {/* Movement trace: takes whatever vertical space is left */}
        <section className="analytics-card analytics-trace">
          <div className="mb-3 flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
            <div className="min-w-0"><p className="text-[10px] font-bold uppercase tracking-[.17em] text-slate-500">Movement trace</p><h3 className="mt-0.5 truncate font-display text-base font-bold text-slate-100">{hasTrace ? yLabel : "Waiting for angle telemetry"}</h3></div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-400">
              {direct.length > 0 && <span className="flex items-center gap-2"><i className="h-2 w-2 rounded-full bg-primary"/>Measured</span>}
              {left.length > 0 && <span className="flex items-center gap-2"><i className="h-2 w-2 rounded-full bg-[#86c7d4]"/>Left</span>}
              {right.length > 0 && <span className="flex items-center gap-2"><i className="h-2 w-2 rounded-full bg-[#d7a9ef]"/>Right</span>}
              {hasTrace && <span className="font-mono text-[10px] text-slate-500">{angleMin.toFixed(0)}°–{angleMax.toFixed(0)}°</span>}
              <span className="rounded-lg border border-white/8 bg-white/3 px-2.5 py-1 font-mono text-xs text-slate-400">{elapsedLabel} elapsed</span>
            </div>
          </div>
          {hasTrace ? <>
            <div className="analytics-plot overflow-hidden rounded-lg bg-[#0c1219]">
              <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" className="h-full w-full" role="img" aria-label="Live angle measurements over sample time">
                {[0, 1, 2, 3].map((i) => <line key={i} x1="8" x2={width-8} y1={20+i*45} y2={20+i*45} stroke="rgba(255,255,255,.07)" strokeDasharray="3 6" vectorEffect="non-scaling-stroke"/> )}
                {direct.length > 1 && <path d={polyline(direct.map((s) => s.angle!), width, height, angleMin, angleMax)} fill="none" stroke="#d5f66f" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke"><title>{`${angleLabel}: ${direct.at(-1)!.angle!.toFixed(1)}° at ${fmtClock(direct.at(-1)!.at)}`}</title></path>}
                {left.length > 1 && <path d={polyline(left.map((s) => s.leftAngle!), width, height, angleMin, angleMax)} fill="none" stroke="#86c7d4" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke"><title>{`Left ${angleLabel}: ${left.at(-1)!.leftAngle!.toFixed(1)}° at ${fmtClock(left.at(-1)!.at)}`}</title></path>}
                {right.length > 1 && <path d={polyline(right.map((s) => s.rightAngle!), width, height, angleMin, angleMax)} fill="none" stroke="#d7a9ef" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke"><title>{`Right ${angleLabel}: ${right.at(-1)!.rightAngle!.toFixed(1)}° at ${fmtClock(right.at(-1)!.at)}`}</title></path>}
              </svg>
            </div>
            <div className="mt-1.5 flex shrink-0 justify-between font-mono text-[10px] text-slate-600">
              <span>{recentSamples.length > 1 ? fmtClock(recentSamples[0].at) : ""}</span>
              <span className="text-slate-500">Samples: {recentSamples.length} / 450 · recent window</span>
              <span>{recentSamples.length > 1 ? fmtClock(recentSamples[recentSamples.length-1].at) : ""}</span>
            </div>
          </> : <div className="analytics-plot grid place-items-center rounded-lg border border-dashed border-white/10 bg-[#0c1219] px-6 text-center text-sm text-slate-500">No angle samples have been supplied by this exercise yet.</div>}
        </section>

        {/* Current movement + timing share one row */}
        <section className="grid shrink-0 gap-3 md:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
          <div className="analytics-card min-w-0">
            <div className="flex items-baseline justify-between gap-3">
              <p className="text-[10px] font-bold uppercase tracking-[.17em] text-slate-500">Current movement</p>
              <p className="truncate text-lg font-bold capitalize leading-none text-slate-100">{stageText}</p>
            </div>
            <div className="mt-2.5 flex flex-wrap gap-1.5 text-xs text-slate-400">
              {data?.alignment_ok !== undefined && <span className="rounded-lg bg-white/4 px-2.5 py-1">Alignment: {data.alignment_ok ? "OK" : data.alignment_issue ?? "Needs attention"}</span>}
              {finite(data?.rep_avg_speed) !== null && <span className="rounded-lg bg-white/4 px-2.5 py-1">Avg speed: {finite(data.rep_avg_speed)!.toFixed(2)}</span>}
              {finite(data?.form_score) !== null && <span className="rounded-lg bg-white/4 px-2.5 py-1">Form score: {finite(data.form_score)!.toFixed(0)}</span>}
              {finite(data?.best_streak_seconds) !== null && <span className="rounded-lg bg-white/4 px-2.5 py-1">Best streak: {formatTime(finite(data.best_streak_seconds)!)}</span>}
              {finite(data?.break_count) !== null && <span className="rounded-lg bg-white/4 px-2.5 py-1">Breaks: {finite(data.break_count)}</span>}
            </div>
            {coachLine && <p className="mt-2.5 line-clamp-2 border-t border-white/[.07] pt-2.5 text-xs leading-relaxed text-slate-300">{coachLine}</p>}
          </div>
          <div className="analytics-card min-w-0">
            <p className="text-[10px] font-bold uppercase tracking-[.17em] text-slate-500">Session timing</p>
            <p className="mt-1.5 font-mono text-3xl font-bold leading-none tabular-nums text-slate-100">{elapsedLabel}</p>
            <p className="mt-1.5 text-xs text-slate-500">{data?.elapsed_time != null ? "Elapsed from live telemetry" : "Session elapsed"}</p>
            <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-white/8"><div className="h-full rounded-full bg-primary transition-[width] duration-500" style={{ width: `${progressPct}%` }}/></div>
          </div>
        </section>

        {mode === "reps" && timeline.length > 0 && <section className="analytics-card flex shrink-0 items-center gap-4">
          <p className="shrink-0 text-[10px] font-bold uppercase tracking-[.17em] text-slate-500">Rep timeline</p>
          <div className="flex min-w-0 flex-1 gap-2 overflow-hidden">{timeline.slice(-10).map((sample, index) => <div key={`${sample.at}-${index}`} className="shrink-0 rounded-lg border border-white/8 bg-[#111821] px-3 py-1"><span className="block text-[9px] uppercase tracking-wider text-slate-500">Rep {sample.repCount ?? index + 1}</span><span className="block font-mono text-sm leading-tight text-slate-200">{sample.repDuration!.toFixed(2)}s</span></div>)}</div>
        </section>}

        {/* Historical comparison: one strip, trend shown beside it when available */}
        <section className="analytics-card shrink-0">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:gap-4">
            <div className="flex shrink-0 items-center gap-2 text-primary lg:w-28 lg:flex-col lg:items-start lg:gap-1"><TrendingUp size={15}/><p className="text-[10px] font-bold uppercase leading-snug tracking-[.17em]">Historical comparison</p></div>
            {previous ? <div className="grid min-w-0 flex-1 grid-cols-2 gap-2 sm:grid-cols-4">
              <Metric label="Previous session" value={new Date(previous.completedAt).toLocaleDateString()}/>
              <Metric label={mode === "reps" ? "Prior reps" : "Prior hold"} value={previous.total === null ? "—" : mode === "reps" ? previous.total : formatTime(previous.total)}/>
              <Metric label={mode === "reps" ? "Prior good reps" : "Prior good time"} value={previous.good === null ? "—" : mode === "reps" ? previous.good : formatTime(previous.good)}/>
              <Metric label={mode === "reps" ? "Prior flawed reps" : "Prior flawed time"} value={previous.flawed === null ? "—" : mode === "reps" ? previous.flawed : formatTime(previous.flawed)}/>
            </div> : <p className="flex-1 text-sm text-slate-400">No completed session history is available for this exercise yet.</p>}
            {historical.length > 1 ? <div className="shrink-0 lg:w-44">
              <div className="h-14 overflow-hidden rounded-lg bg-[#0c1219]">
                <svg viewBox={`0 0 ${width} 132`} preserveAspectRatio="none" className="h-full w-full" role="img" aria-label={`Completed ${mode === "reps" ? "repetitions" : "hold duration"} and good-form history`}>
                  {[0, 1, 2].map((index) => <line key={index} x1="8" x2={width - 8} y1={18 + index * 48} y2={18 + index * 48} stroke="rgba(255,255,255,.07)" strokeDasharray="3 6" vectorEffect="non-scaling-stroke" />)}
                  <path d={polyline(historical.map((session) => session.total!), width, 132, historyMin, historyMax)} fill="none" stroke="#86c7d4" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke"><title>{mode === "reps" ? "Completed reps" : "Completed hold seconds"} across saved sessions</title></path>
                  {historical.filter((session) => session.good !== null).length > 1 && <path d={polyline(historical.filter((session) => session.good !== null).map((session) => session.good!), width, 132, historyMin, historyMax)} fill="none" stroke="#d5f66f" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke"><title>{mode === "reps" ? "Good reps" : "Good hold seconds"} across saved sessions</title></path>}
                </svg>
              </div>
              <div className="mt-1 flex justify-between font-mono text-[9px] text-slate-500">
                <span>{new Date(historical[0].completedAt).toLocaleDateString()}</span>
                <span>{mode === "reps" ? `${historyMin}–${historyMax}` : `${formatTime(historyMin)}–${formatTime(historyMax)}`}</span>
                <span>{new Date(historical.at(-1)!.completedAt).toLocaleDateString()}</span>
              </div>
            </div> : previous ? <p className="shrink-0 text-[11px] leading-snug text-slate-500 lg:w-44">A trend line appears after two completed sessions have been saved.</p> : null}
          </div>
        </section>
      </div>
    </div>
  </section>;
}

export function LiveAngleChart({
  samples,
  exerciseName,
  className,
}: {
  samples: TelemetrySample[];
  exerciseName: string;
  className?: string;
}) {
  // Fixed-width scrolling window. The x-axis used to be stretched between the
  // first and last sample, so the whole curve re-scaled on every update (and
  // jumped whenever old samples were pruned). Now a sample's x position only
  // depends on its age, so existing points slide left and never reshuffle.
  const WINDOW_MS = 15_000;
  const allSamples = samples
    .filter((sample) => Number.isFinite(sample.at))
    .slice(-450)
    .sort((a, b) => a.at - b.at);
  const windowEnd = allSamples.at(-1)?.at ?? 0;
  const windowStart = windowEnd - WINDOW_MS;
  const orderedSamples = allSamples.filter((sample) => sample.at >= windowStart);
  const seenSeries = useRef<Set<string>>(new Set());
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
  // Plot space is 0-100 on both axes; the svg stretches to fill its box and
  // strokes use non-scaling-stroke, so the chart adapts to any free height.
  const xPct = (sample: TelemetrySample, _index: number) =>
    Math.max(0, Math.min(100, ((sample.at - windowStart) / WINDOW_MS) * 100));
  const yPct = (value: number) =>
    100 - (Math.max(0, Math.min(180, value)) / 180) * 100;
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
        return `${command}${xPct(sample, index).toFixed(2)},${yPct(value).toFixed(2)}`;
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
  ].filter(({ key, accessor }) => {
    // Once a series has appeared it stays in the legend, so brief gaps in
    // tracking cannot make legend entries pop in and out.
    if (allSamples.some((sample) => accessor(sample) !== null)) seenSeries.current.add(key);
    return seenSeries.current.has(key);
  });

  return (
    <section
      className={cn(
        "flex h-[210px] shrink-0 flex-col overflow-hidden rounded-[1.25rem] border border-white/8 bg-[#151c25] px-4 py-3 [@media(max-height:700px)]:py-2",
        className,
      )}
      aria-label={`${exerciseName} live movement chart`}
    >
      <div className="mb-1.5 flex h-[30px] shrink-0 items-center justify-between gap-x-3 overflow-hidden">
        <div className="min-w-0 flex-1">
          <p className="truncate whitespace-nowrap text-[10px] font-bold uppercase tracking-[.18em] text-slate-500">Movement · 0–180°</p>
          <h2 className={cn("mt-0.5 truncate text-sm font-bold text-slate-100", hasSamples && "sr-only")}>{hasSamples ? label : "Waiting for movement data"}</h2>
        </div>
        <div className="flex shrink-0 flex-nowrap items-center gap-x-3 whitespace-nowrap" aria-label="Chart legend">
          {series.map(({ key, label: seriesLabel, color }) => (
            <span key={key} className="inline-flex items-center gap-1.5 text-[11px] text-slate-300">
              <i className="h-0.5 w-4 rounded-full" style={{ backgroundColor: color }} />
              {seriesLabel}
            </span>
          ))}
          {latestValue !== null && (
            <span className="inline-block min-w-[96px] rounded-lg border border-primary/20 bg-primary/8 px-2.5 py-1 text-center font-mono text-xs font-bold tabular-nums text-primary">
              {latestValue.toFixed(1)}°
              <span className="ml-1.5 font-sans text-[10px] font-semibold text-slate-400">latest</span>
            </span>
          )}
        </div>
      </div>
      {hasSamples ? (
        <>
          <div className="flex min-h-[64px] flex-1 gap-2 rounded-xl border border-white/5 bg-[#0c1219] px-2 py-2">
            <div className="relative w-8 shrink-0 font-mono text-[10px] text-[#748091]" aria-hidden="true">
              {[180, 90, 0].map((tick) => (
                <span
                  key={tick}
                  className="absolute right-0 -translate-y-1/2"
                  style={{ top: `${yPct(tick)}%` }}
                >
                  {tick}°
                </span>
              ))}
            </div>
            <div className="relative min-w-0 flex-1">
              <svg
                viewBox="0 0 100 100"
                preserveAspectRatio="none"
                className="absolute inset-0 h-full w-full overflow-visible"
                role="img"
                aria-label={`${label} in degrees over session time, on a fixed 0 to 180 degree scale`}
              >
                {[180, 90, 0].map((tick) => (
                  <line
                    key={tick}
                    x1="0" x2="100" y1={yPct(tick)} y2={yPct(tick)}
                    stroke="rgba(255,255,255,.09)"
                    strokeDasharray={tick === 90 ? "3 5" : undefined}
                    vectorEffect="non-scaling-stroke"
                  />
                ))}
                {series.map(({ key, label: seriesLabel, color, accessor }) => {
                  const seriesSamples = orderedSamples.filter((sample) => accessor(sample) !== null);
                  return seriesSamples.length > 1 ? (
                    <path key={key} d={pathFor(accessor)} fill="none" stroke={color} strokeWidth={key === "overall" ? 2.8 : 2.2} strokeLinecap="round" strokeLinejoin="round" opacity={key === "overall" ? 1 : 0.9} vectorEffect="non-scaling-stroke">
                      <title>{seriesLabel} angle measurements</title>
                    </path>
                  ) : null;
                })}
              </svg>
              {series.map(({ key, label: seriesLabel, color, accessor }) => {
                const seriesSamples = orderedSamples.filter((sample) => accessor(sample) !== null);
                const latest = seriesSamples.at(-1);
                const latestIndex = latest ? orderedSamples.indexOf(latest) : -1;
                if (!latest || latestIndex < 0) return null;
                return (
                  <span
                    key={key}
                    title={`${seriesLabel}: ${accessor(latest)!.toFixed(1)}°`}
                    className="absolute h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[#0c1219]"
                    style={{ left: `${xPct(latest, latestIndex)}%`, top: `${yPct(accessor(latest)!)}%`, backgroundColor: color }}
                  />
                );
              })}
            </div>
          </div>
          <div className="mt-1 flex shrink-0 items-center justify-between pl-10 font-mono text-[10px] text-slate-500">
            <span>−{WINDOW_MS / 1000}s</span>
            <span className="text-slate-600">LAST {WINDOW_MS / 1000} SECONDS</span>
            <span>now</span>
          </div>
        </>
      ) : (
        <div className="grid min-h-[80px] flex-1 place-items-center rounded-xl border border-dashed border-white/10 bg-[#0c1219] px-5 text-center">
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
    leftAngle: finite(value.left_elbow_angle) ?? getArmAngle(value.left_arm) ?? finite(value.left_knee_angle) ?? finite(value.left_hip_angle) ?? finite(value.left_angle) ?? finite(value.left_thigh_angle) ?? finite(value.left_arm_reach_angle) ?? finite(value.left_leg_reach_angle),
    rightAngle: finite(value.right_elbow_angle) ?? getArmAngle(value.right_arm) ?? finite(value.right_knee_angle) ?? finite(value.right_hip_angle) ?? finite(value.right_angle) ?? finite(value.right_thigh_angle) ?? finite(value.right_arm_reach_angle) ?? finite(value.right_leg_reach_angle),
    good: finite(value.good_reps) ?? finite(value.good_seconds),
    flawed: finite(value.flawed_reps) ?? finite(value.flawed_seconds),
    stage: typeof value.stage === "string" ? value.stage : typeof value.hold_state === "string" ? value.hold_state : null,
    feedback: typeof value.feedback === "string" ? value.feedback : null,
    repCompleted: value.rep_completed === true,
    repDuration: finite(value.rep_duration),
  };
  return sample;
}
