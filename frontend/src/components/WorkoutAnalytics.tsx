import type { SessionLoad } from "@/config/equipment";
import React from "react";
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

export interface AngleSample {
  /** Seconds since the current session began. */
  elapsed: number;
  value: number | null;
  left: number | null;
  right: number | null;
  /** Only classified when the server explicitly reports a form status. */
  status: "good" | "bad" | "unknown";
}

export interface SessionSummary {
  id: string;
  exerciseId: string;
  exerciseName: string;
  completedAt: string;
  mode: "reps" | "hold";
  good: number;
  flawed: number;
  duration: number;
  holdSeconds: number | null;
  formScore: number | null;
}

const axisStyle = { fill: "#85908b", fontSize: 10 };
const gridStyle = { stroke: "rgba(255,255,255,.07)", strokeDasharray: "3 5" };

function SampleDot(props: any) {
  const { cx, cy, payload } = props;
  if (!Number.isFinite(cx) || !Number.isFinite(cy)) return null;
  const fill = payload?.status === "bad" ? "#fb625d" : payload?.status === "good" ? "#d6ff34" : "#8e9a93";
  return <circle cx={cx} cy={cy} r={2.6} fill={fill} stroke="#111411" strokeWidth={1} />;
}

export function LiveAngleChart({ samples, title = "Movement telemetry" }: { samples: AngleSample[]; title?: string }) {
  const hasLeftRight = samples.some((sample) => sample.left !== null || sample.right !== null);
  const hasPrimary = samples.some((sample) => sample.value !== null);
  const chartData = samples.filter((sample) =>
    hasLeftRight ? sample.left !== null || sample.right !== null : sample.value !== null,
  );

  return (
    <section className="workout-card min-w-0 rounded-2xl border border-white/[.08] bg-[#171a17] p-4">
      <div className="mb-3 flex items-start justify-between gap-4">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-[.2em] text-primary">Live analysis</p>
          <h3 className="mt-1 text-sm font-bold text-slate-100">{title}</h3>
        </div>
        <span className="rounded-full border border-white/10 bg-black/20 px-2.5 py-1 text-[9px] font-bold uppercase tracking-wider text-slate-400">{chartData.length ? "Live samples" : "Awaiting data"}</span>
      </div>
      {chartData.length === 0 ? (
        <div className="flex h-36 flex-col items-center justify-center rounded-xl border border-dashed border-white/10 bg-black/10 px-4 text-center">
          <p className="text-xs font-semibold text-slate-300">Angle telemetry unavailable</p>
          <p className="mt-1 max-w-xs text-[11px] leading-relaxed text-slate-500">A movement graph appears as soon as this exercise supplies valid angle measurements.</p>
        </div>
      ) : (
        <div className="h-40 w-full min-w-0" role="img" aria-label={`${title} over elapsed session time`}>
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={chartData} margin={{ top: 6, right: 8, bottom: 0, left: -18 }}>
              <CartesianGrid vertical={false} {...gridStyle} />
              <XAxis dataKey="elapsed" type="number" domain={["dataMin", "dataMax"]} tickFormatter={(value) => `${Math.floor(Number(value))}s`} tick={axisStyle} axisLine={false} tickLine={false} minTickGap={24} />
              <YAxis domain={["auto", "auto"]} tickFormatter={(value) => `${Math.round(Number(value))}°`} tick={axisStyle} axisLine={false} tickLine={false} width={42} />
              <Tooltip
                contentStyle={{ background: "#111511", border: "1px solid rgba(255,255,255,.12)", borderRadius: 12, color: "#f1f5ed", fontSize: 11 }}
                labelFormatter={(value) => `Elapsed ${Number(value).toFixed(1)}s`}
                formatter={(value: any, name: any, item: any) => [Number(value).toFixed(1) + "°", name, item.payload?.status === "good" ? " · valid" : item.payload?.status === "bad" ? " · flagged" : ""]}
              />
              {hasLeftRight ? (
                <>
                  {samples.some((sample) => sample.left !== null) && <Line type="monotone" dataKey="left" name="Left" stroke="#d6ff34" strokeWidth={2} dot={<SampleDot />} activeDot={{ r: 4 }} connectNulls isAnimationActive={false} />}
                  {samples.some((sample) => sample.right !== null) && <Line type="monotone" dataKey="right" name="Right" stroke="#68d8b0" strokeWidth={2} dot={<SampleDot />} activeDot={{ r: 4 }} connectNulls isAnimationActive={false} />}
                  <Legend wrapperStyle={{ fontSize: 10, color: "#a3aea7" }} />
                </>
              ) : hasPrimary ? (
                <Line type="monotone" dataKey="value" name="Angle" stroke="#d6ff34" strokeWidth={2.2} dot={<SampleDot />} activeDot={{ r: 4 }} connectNulls isAnimationActive={false} />
              ) : null}
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-white/[.06] pt-3 text-[9px] text-slate-500">
        <span className="inline-flex items-center gap-1.5"><i className="h-1.5 w-1.5 rounded-full bg-primary" /> Measurement received</span>
        <span className="inline-flex items-center gap-1.5"><i className="h-1.5 w-1.5 rounded-full bg-red-400" /> Explicitly flagged by detector</span>
        <span className="ml-auto">No target range unless supplied by detector</span>
      </div>
    </section>
  );
}

export function SessionHistoryChart({ summaries, exerciseId, mode }: { summaries: SessionSummary[]; exerciseId: string; mode: "reps" | "hold" }) {
  const rows = summaries
    .filter((item) => item.exerciseId === exerciseId)
    .slice(0, 8)
    .reverse()
    .map((item) => ({
      ...item,
      session: new Date(item.completedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" }),
      goodValue: mode === "reps" ? item.good : item.good,
      flawedValue: item.flawed,
      total: mode === "hold" ? (item.holdSeconds ?? 0) : item.good + item.flawed,
    }));

  return (
    <section className="workout-card min-w-0 rounded-2xl border border-white/[.08] bg-[#171a17] p-4">
      <div className="mb-3">
        <p className="text-[10px] font-bold uppercase tracking-[.2em] text-primary">Your history</p>
        <h3 className="mt-1 text-sm font-bold text-slate-100">Session-to-session progress</h3>
      </div>
      {rows.length < 2 ? (
        <div className="flex min-h-32 flex-col justify-center rounded-xl border border-dashed border-white/10 bg-black/10 px-4 py-5">
          <p className="text-xs font-semibold text-slate-200">Build your baseline</p>
          <p className="mt-1 text-[11px] leading-relaxed text-slate-500">Complete another {mode === "reps" ? "repetition" : "hold"} session for {rows.length === 0 ? "this exercise" : "a real comparison"}. Past sessions are saved on this device.</p>
        </div>
      ) : (
        <div className="h-36 w-full min-w-0" role="img" aria-label="Historical session performance">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={rows} margin={{ top: 6, right: 8, bottom: 0, left: -18 }}>
              <CartesianGrid vertical={false} {...gridStyle} />
              <XAxis dataKey="session" tick={axisStyle} axisLine={false} tickLine={false} />
              <YAxis tick={axisStyle} axisLine={false} tickLine={false} width={42} />
              <Tooltip contentStyle={{ background: "#111511", border: "1px solid rgba(255,255,255,.12)", borderRadius: 12, color: "#f1f5ed", fontSize: 11 }} />
              <Line type="monotone" dataKey="goodValue" name={mode === "reps" ? "Good reps" : "Good seconds"} stroke="#d6ff34" strokeWidth={2} dot={{ r: 3 }} isAnimationActive={false} />
              <Line type="monotone" dataKey="flawedValue" name={mode === "reps" ? "Flawed reps" : "Flawed seconds"} stroke="#fb625d" strokeWidth={2} dot={{ r: 3 }} isAnimationActive={false} />
              <Legend wrapperStyle={{ fontSize: 10, color: "#a3aea7" }} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
    </section>
  );
}
