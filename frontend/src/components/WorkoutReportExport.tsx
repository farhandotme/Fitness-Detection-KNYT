import { forwardRef, type CSSProperties, type ReactNode } from "react";
import type { RepRecord, SetRecord, TracePoint, IssueRecord } from "@/hooks/useWorkoutRecorder";

/**
 * Static, light-theme version of the workout report. It is rendered off-screen
 * at a fixed width and captured to PNG / PDF. Plain inline styles on purpose:
 * no animations, no Tailwind theme variables, so the capture is pixel-stable.
 */

export interface MuscleBar { name: string; weight: number }

export interface ExportData {
  exerciseName: string;
  isReps: boolean;
  unit: string;
  dateLabel: string;
  accuracy: number | null;
  verdictHeadline: string | null;
  verdictDetail: string;
  verdictLevel: "ready" | "almost" | "other";
  totalReps: number;
  targetTotal: number;
  setsDone: number;
  targetSets: number;
  good: number;
  flawed: number;
  totalTime: string;
  restTime: string | null;
  avgTempo: string | null;
  kcal: number;
  fatGrams: number;
  weightKg: number;
  met: number;
  volumeLine: string;
  sets: SetRecord[];
  setTargetFallback: number;
  reps: RepRecord[];
  trace: TracePoint[];
  muscles: MuscleBar[];
  issues: IssueRecord[];
  prevAccuracy: number | null;
  /** One line per piece of equipment used, e.g. "Dumbbells · 2 × 8 kg". */
  equipment: string[];
  loadLabel: string | null;
  volumeLifted: string | null;
  holdBest: string | null;
  fastest: string | null;
  slowest: string | null;
  angleStats: { min: number | null; max: number | null; rom: number | null; gap: number | null } | null;
}

const C = {
  ink: "#0f172a",
  sub: "#64748b",
  faint: "#94a3b8",
  line: "#e2e8f0",
  green: "#22c55e",
  greenDark: "#15803d",
  greenSoft: "#dcfce7",
  amber: "#f59e0b",
  coral: "#fb7185",
  coralSoft: "#ffe4e6",
  blue: "#3b82f6",
  blueSoft: "#dbeafe",
  violet: "#a78bfa",
  orange: "#fb923c",
  orangeSoft: "#ffedd5",
};

const FONT = `"DM Sans", "Inter", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
const DISPLAY = `"Manrope", "DM Sans", "Inter", system-ui, sans-serif`;

const card: CSSProperties = {
  background: "rgba(255,255,255,.92)",
  border: `1px solid ${C.line}`,
  borderRadius: 22,
  padding: 22,
  boxShadow: "0 8px 24px -16px rgba(15,23,42,.18)",
};

const label: CSSProperties = {
  fontSize: 11,
  fontWeight: 700,
  letterSpacing: ".16em",
  textTransform: "uppercase",
  color: C.sub,
};

function splitName(name: string): { main: string; sub: string | null } {
  const m = name.match(/^(.*?)\s*\((.*)\)\s*$/);
  return m ? { main: m[1], sub: m[2] } : { main: name, sub: null };
}

function Title({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 16 }}>
      <span
        style={{
          width: 38, height: 38, borderRadius: 12, background: C.blueSoft, color: C.blue,
          display: "flex", alignItems: "center", justifyContent: "center",
        }}
      >
        {icon}
      </span>
      <h2 style={{ margin: 0, fontFamily: DISPLAY, fontSize: 15, fontWeight: 800, letterSpacing: ".14em", textTransform: "uppercase", color: C.ink }}>
        {children}
      </h2>
    </div>
  );
}

const Ico = {
  bars: (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><path d="M5 20V10M12 20V4M19 20v-7" /></svg>
  ),
  pulse: (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M3 12h4l3-8 4 16 3-8h4" /></svg>
  ),
  dumbbell: (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M6.5 6.5v11M17.5 6.5v11M3.5 9v6M20.5 9v6M6.5 12h11" /></svg>
  ),
  flame: (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 22c4 0 7-2.7 7-6.7 0-3-2-5-3.2-6.3-.4 1.6-1.3 2.5-2.3 2.8.4-3-.9-6.2-3.7-8.8.3 3-1.6 4.4-3 6.3C5.7 11 5 12.5 5 14.5 5 19 8 22 12 22z" /></svg>
  ),
  target: (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2"><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="5" /><circle cx="12" cy="12" r="1.2" fill="currentColor" /></svg>
  ),
  note: (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M7 3h8l4 4v14H7z" /><path d="M10 12h6M10 16h6" /></svg>
  ),
  layers: (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3 3 8l9 5 9-5-9-5z" /><path d="m3 13 9 5 9-5" /></svg>
  ),
  clock: (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><circle cx="12" cy="13" r="8" /><path d="M12 9v4l2.5 2M9 2h6" /></svg>
  ),
  check: (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>
  ),
};

function Kpi({ icon, tint, bg, name, value, sub }: { icon: ReactNode; tint: string; bg: string; name: string; value: ReactNode; sub: string }) {
  return (
    <div style={{ ...card, background: bg, padding: 18, display: "flex", gap: 14, alignItems: "center" }}>
      <span style={{ width: 52, height: 52, borderRadius: 16, background: "#fff", color: tint, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
        {icon}
      </span>
      <div style={{ minWidth: 0 }}>
        <div style={label}>{name}</div>
        <div style={{ fontFamily: DISPLAY, fontSize: 30, fontWeight: 800, color: C.ink, lineHeight: 1.15, marginTop: 2 }}>{value}</div>
        <div style={{ fontSize: 12.5, color: C.sub, marginTop: 1 }}>{sub}</div>
      </div>
    </div>
  );
}

function Ring({ percent }: { percent: number | null }) {
  const size = 230;
  const stroke = 18;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const pct = percent === null ? 0 : Math.max(0, Math.min(100, percent));
  return (
    <div style={{ position: "relative", width: size, height: size, flexShrink: 0 }}>
      <svg viewBox={`0 0 ${size} ${size}`} width={size} height={size} style={{ transform: "rotate(-90deg)" }}>
        <defs>
          <linearGradient id="exRing" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#86efac" />
            <stop offset="100%" stopColor="#16a34a" />
          </linearGradient>
        </defs>
        <circle cx={size / 2} cy={size / 2} r={r} fill="#fff" stroke="#e8eef5" strokeWidth={stroke} />
        <circle
          cx={size / 2} cy={size / 2} r={r} fill="none" stroke="url(#exRing)" strokeWidth={stroke}
          strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - pct / 100)}
        />
      </svg>
      <div style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center" }}>
        <span style={{ fontFamily: DISPLAY, fontSize: 60, fontWeight: 800, color: C.ink, lineHeight: 1 }}>
          {percent === null ? "—" : `${pct}%`}
        </span>
        <span style={{ marginTop: 8, fontSize: 12, fontWeight: 800, letterSpacing: ".2em", textTransform: "uppercase", color: C.ink }}>
          Form accuracy
        </span>
      </div>
    </div>
  );
}

function SetBars({ d }: { d: ExportData }) {
  const maxTarget = Math.max(1, ...d.sets.map((s) => Math.max(s.total, s.target ?? d.setTargetFallback)));
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {d.sets.map((s) => {
        const target = s.target ?? d.setTargetFallback;
        const rated = s.good + s.flawed;
        const acc = rated > 0 ? Math.round((s.good / rated) * 100) : null;
        const unrated = Math.max(0, s.total - rated);
        return (
          <div key={s.set} style={{ background: "#f4f8fc", borderRadius: 14, padding: "12px 14px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 8 }}>
              <span style={{ fontSize: 14, color: C.ink }}>
                <b style={{ fontWeight: 800 }}>Set {s.set}</b>
                <span style={{ color: C.sub, marginLeft: 10 }}>{s.total}/{target} {d.unit}</span>
              </span>
              {acc !== null && <b style={{ fontSize: 15, color: C.ink }}>{acc}%</b>}
            </div>
            <div style={{ position: "relative", height: 13, borderRadius: 99, background: "#e5edf5", overflow: "hidden", display: "flex" }}>
              <div style={{ width: `${(s.good / maxTarget) * 100}%`, background: C.green }} />
              <div style={{ width: `${(s.flawed / maxTarget) * 100}%`, background: C.coral }} />
              <div style={{ width: `${(unrated / maxTarget) * 100}%`, background: "#cbd5e1" }} />
              <div style={{ position: "absolute", top: 0, bottom: 0, width: 2, background: C.ink, opacity: 0.55, left: `${Math.min(100, (target / maxTarget) * 100)}%` }} />
            </div>
          </div>
        );
      })}
      <Legend items={[[C.green, "Good form"], [C.coral, "Needs work"], [C.ink, "Target"]]} />
    </div>
  );
}

function Legend({ items }: { items: Array<[string, string]> }) {
  return (
    <div style={{ display: "flex", gap: 20, flexWrap: "wrap", fontSize: 12.5, color: C.sub, marginTop: 2 }}>
      {items.map(([color, text]) => (
        <span key={text} style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
          <span style={{ width: 11, height: 11, borderRadius: 99, background: color, opacity: color === C.ink ? 0.55 : 1 }} />
          {text}
        </span>
      ))}
    </div>
  );
}

function RepBars({ d }: { d: ExportData }) {
  const reps = d.reps;
  if (!reps.length) return <p style={{ color: C.sub, fontSize: 14, textAlign: "center", padding: "40px 0" }}>No individual reps were recorded.</p>;
  const maxDur = Math.max(1, ...reps.map((r) => r.duration ?? 0));
  return (
    <div>
      <div style={{ display: "flex", alignItems: "flex-end", gap: 4, height: 150, padding: "0 2px", borderBottom: `1px solid ${C.line}` }}>
        {reps.map((r, i) => {
          const h = r.duration ? Math.max(10, (r.duration / maxDur) * 100) : 12;
          const color = r.quality === null ? "#cbd5e1" : r.quality === "needs_improvement" ? C.coral : C.green;
          return <div key={i} style={{ flex: 1, height: `${h}%`, background: color, borderRadius: "5px 5px 0 0" }} />;
        })}
      </div>
      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: C.faint, marginTop: 5 }}>
        <span>Rep 1</span><span>Rep {reps.length}</span>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(3,1fr)", gap: 10, marginTop: 14 }}>
        <Mini value={d.avgTempo ?? "—"} name="Avg rep tempo" />
        <Mini value={d.fastest ?? "—"} name="Fastest rep" />
        <Mini value={d.slowest ?? "—"} name="Slowest rep" />
      </div>
    </div>
  );
}

function Mini({ value, name }: { value: string; name: string }) {
  return (
    <div style={{ background: "#f4f8fc", borderRadius: 14, padding: "10px 14px" }}>
      <div style={{ fontFamily: DISPLAY, fontSize: 21, fontWeight: 800, color: C.ink }}>{value}</div>
      <div style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: ".14em", textTransform: "uppercase", color: C.sub, marginTop: 2 }}>{name}</div>
    </div>
  );
}

function Telemetry({ d }: { d: ExportData }) {
  const trace = d.trace;
  const W = 940, H = 240, padL = 40, padR = 10, padT = 10, padB = 26;
  if (trace.length < 3) {
    return <p style={{ color: C.sub, fontSize: 14, textAlign: "center", padding: "40px 0" }}>Not enough movement data was captured to draw the chart.</p>;
  }
  const hasDirect = trace.some((p) => p.angle !== null);
  const hasLR = trace.some((p) => p.left !== null) && trace.some((p) => p.right !== null);
  const tMin = trace[0].t;
  const tMax = trace[trace.length - 1].t;
  const span = Math.max(1, tMax - tMin);
  const x = (t: number) => padL + ((t - tMin) / span) * (W - padL - padR);
  const y = (a: number) => padT + (1 - Math.max(0, Math.min(180, a)) / 180) * (H - padT - padB);
  const path = (pick: (p: TracePoint) => number | null) => {
    let out = "";
    let lastT = -Infinity;
    let open = false;
    for (const p of trace) {
      const v = pick(p);
      if (v === null) { open = false; continue; }
      if (p.t - lastT > 4) open = false;
      out += `${open ? "L" : "M"}${x(p.t).toFixed(1)},${y(v).toFixed(1)} `;
      open = true;
      lastT = p.t;
    }
    return out;
  };
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ display: "block" }}>
        {d.sets.map((s, i) => (
          <rect
            key={s.set}
            x={x(Math.max(tMin, s.startedT))} y={padT} rx={8}
            width={Math.max(2, x(Math.min(tMax, s.endedT)) - x(Math.max(tMin, s.startedT)))}
            height={H - padT - padB}
            fill={i % 2 === 0 ? "#f1f6fb" : "#f8fafc"}
          />
        ))}
        {[0, 45, 90, 135, 180].map((g) => (
          <g key={g}>
            <line x1={padL} x2={W - padR} y1={y(g)} y2={y(g)} stroke="#dbe4ee" strokeDasharray={g === 90 ? "4 5" : undefined} />
            <text x={padL - 8} y={y(g) + 4} textAnchor="end" fontSize="11" fill={C.faint}>{g}°</text>
          </g>
        ))}
        {d.sets.map((s) => (
          <text key={`l${s.set}`} x={x(Math.max(tMin, s.startedT)) + 8} y={H - 8} fontSize="11" fontWeight="700" fill={C.sub}>SET {s.set}</text>
        ))}
        {hasLR && <path d={path((p) => p.left)} fill="none" stroke={C.blue} strokeWidth="1.8" strokeLinejoin="round" opacity=".85" />}
        {hasLR && <path d={path((p) => p.right)} fill="none" stroke={C.amber} strokeWidth="1.8" strokeLinejoin="round" opacity=".85" />}
        {hasDirect && <path d={path((p) => p.angle)} fill="none" stroke={C.green} strokeWidth="2.6" strokeLinejoin="round" strokeLinecap="round" />}
        {d.reps.map((r, i) => (
          <circle
            key={i}
            cx={x(Math.min(tMax, Math.max(tMin, r.t)))} cy={y(r.minAngle ?? 30)} r="3.6"
            fill={r.quality === "needs_improvement" ? C.coral : C.green} stroke="#fff" strokeWidth="1.5"
          />
        ))}
      </svg>
      <div style={{ marginTop: 6 }}>
        <Legend
          items={[
            ...(hasDirect ? ([[C.green, hasLR ? "Average of both sides" : "Joint angle"]] as Array<[string, string]>) : []),
            ...(hasLR ? ([[C.blue, "Left side"], [C.amber, "Right side"]] as Array<[string, string]>) : []),
          ]}
        />
      </div>
      {d.angleStats && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: 10, marginTop: 14 }}>
          <Mini value={d.angleStats.min !== null ? `${Math.round(d.angleStats.min)}°` : "—"} name="Peak contraction" />
          <Mini value={d.angleStats.max !== null ? `${Math.round(d.angleStats.max)}°` : "—"} name="Full extension" />
          <Mini value={d.angleStats.rom !== null ? `${Math.round(d.angleStats.rom)}°` : "—"} name="Avg range / rep" />
          <Mini value={d.angleStats.gap !== null ? `${Math.round(d.angleStats.gap)}° gap` : "—"} name="Left vs right" />
        </div>
      )}
    </div>
  );
}

export const WorkoutReportExport = forwardRef<HTMLDivElement, { data: ExportData }>(function WorkoutReportExport({ data: d }, ref) {
  const { main, sub } = splitName(d.exerciseName);
  const pillBg = d.verdictLevel === "ready" ? C.greenSoft : d.verdictLevel === "almost" ? "#fef3c7" : C.coralSoft;
  const pillInk = d.verdictLevel === "ready" ? C.greenDark : d.verdictLevel === "almost" ? "#b45309" : "#be123c";
  const pillDot = d.verdictLevel === "ready" ? C.green : d.verdictLevel === "almost" ? C.amber : C.coral;
  const fmt = (v: number) => (v < 10 ? v.toFixed(1) : String(Math.round(v)));
  const hasPrev = d.prevAccuracy !== null && d.accuracy !== null;

  return (
    <div
      ref={ref}
      style={{
        width: 1024, boxSizing: "border-box", padding: 28, fontFamily: FONT, color: C.ink, position: "relative", overflow: "hidden",
        background: "linear-gradient(160deg,#eaf3ff 0%,#f7fbff 38%,#f1faf3 100%)",
      }}
    >
      {/* soft background blobs */}
      <div style={{ position: "absolute", top: -120, right: -100, width: 460, height: 460, borderRadius: "50%", background: "radial-gradient(circle,#bbf7d0 0%,rgba(187,247,208,0) 68%)" }} />
      <div style={{ position: "absolute", top: 40, left: -140, width: 380, height: 380, borderRadius: "50%", background: "radial-gradient(circle,#bfdbfe 0%,rgba(191,219,254,0) 68%)" }} />

      <div style={{ position: "relative", display: "flex", flexDirection: "column", gap: 18 }}>
        {/* header */}
        <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
          <span style={{ width: 40, height: 40, borderRadius: 12, background: C.ink, color: "#fff", display: "flex", alignItems: "center", justifyContent: "center", fontFamily: DISPLAY, fontWeight: 800, fontSize: 15 }}>K</span>
          <div>
            <div style={{ fontSize: 13, fontWeight: 800, letterSpacing: ".34em", textTransform: "uppercase", color: C.ink }}>Workout report</div>
            <div style={{ fontSize: 12, letterSpacing: ".22em", textTransform: "uppercase", color: C.sub, marginTop: 3 }}>{d.dateLabel}</div>
          </div>
        </div>

        {/* hero */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 24, padding: "4px 0 6px" }}>
          <div style={{ minWidth: 0, flex: 1 }}>
            <h1 style={{ margin: 0, fontFamily: DISPLAY, fontSize: main.length > 14 ? 52 : 64, fontWeight: 800, lineHeight: 1, letterSpacing: "-.02em", textTransform: "uppercase", color: C.ink }}>
              {main}
            </h1>
            {sub && <div style={{ fontFamily: DISPLAY, fontSize: 40, fontWeight: 800, color: "#64748b", marginTop: 6, letterSpacing: "-.01em" }}>{sub}</div>}
            {d.verdictHeadline && (
              <div style={{ display: "inline-flex", alignItems: "center", gap: 12, marginTop: 22, background: pillBg, borderRadius: 99, padding: "8px 20px 8px 8px" }}>
                <span style={{ width: 34, height: 34, borderRadius: 99, background: pillDot, display: "flex", alignItems: "center", justifyContent: "center" }}>{Ico.check}</span>
                <span style={{ fontFamily: DISPLAY, fontSize: 21, fontWeight: 800, color: pillInk }}>{d.verdictHeadline}</span>
              </div>
            )}
            <p style={{ margin: "10px 0 0", maxWidth: 420, fontSize: 15, lineHeight: 1.5, color: C.sub }}>{d.verdictDetail}</p>
            {d.equipment.length > 0 && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 14, maxWidth: 440 }}>
                {d.equipment.map((line) => (
                  <span key={line} style={{ display: "inline-flex", alignItems: "center", gap: 7, background: "#fff", border: `1px solid ${C.line}`, borderRadius: 99, padding: "6px 14px", fontSize: 13, fontWeight: 700, color: C.ink }}>
                    <span style={{ color: C.blue, display: "inline-flex" }}>{Ico.dumbbell}</span>
                    {line}
                  </span>
                ))}
              </div>
            )}
          </div>
          <Ring percent={d.accuracy} />
        </div>

        {/* KPIs */}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: 14 }}>
          <Kpi icon={Ico.dumbbell} tint={C.blue} bg="#eaf2ff" name={d.isReps ? "Total reps" : "Held"} value={d.totalReps} sub={`of ${d.targetTotal} planned`} />
          <Kpi icon={Ico.layers} tint={C.green} bg="#e9f9ef" name="Sets completed" value={`${d.setsDone} / ${d.targetSets}`} sub={d.setsDone >= d.targetSets ? "All sets finished" : "Target not reached"} />
          <Kpi icon={Ico.clock} tint={C.orange} bg="#fff3e4" name="Total time" value={d.totalTime} sub={d.restTime ? `${d.restTime} resting` : "no rest"} />
          <Kpi icon={Ico.flame} tint={C.coral} bg="#ffecee" name="Calories" value={fmt(d.kcal)} sub="kcal (estimated)" />
        </div>

        {/* sets + reps */}
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
          <div style={card}>
            <Title icon={Ico.bars}>Set performance</Title>
            {d.sets.length ? <SetBars d={d} /> : <p style={{ color: C.sub, fontSize: 14 }}>No set data was captured.</p>}
          </div>
          <div style={card}>
            <Title icon={Ico.pulse}>{d.isReps ? "Rep-by-rep" : "Hold quality"}</Title>
            {d.isReps ? (
              <>
                <RepBars d={d} />
                <div style={{ marginTop: 10 }}><Legend items={[[C.green, "Good form"], [C.coral, "Needs work"]]} /></div>
                <div style={{ fontSize: 11.5, color: C.faint, marginTop: 6 }}>Bar height shows time taken per rep.</div>
              </>
            ) : (
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                <Mini value={`${d.good}s`} name="Good seconds" />
                <Mini value={`${d.flawed}s`} name="Flawed seconds" />
                <Mini value={d.holdBest ?? "—"} name="Best streak" />
              </div>
            )}
          </div>
        </div>

        {/* telemetry */}
        <div style={card}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 16 }}>
            <Title icon={Ico.pulse}>Movement telemetry</Title>
            <span style={{ fontSize: 12, color: C.sub, maxWidth: 360, textAlign: "right", lineHeight: 1.4 }}>
              Joint angle across the whole workout. Low = fully bent, high = fully extended.
            </span>
          </div>
          <Telemetry d={d} />
        </div>

        {/* muscles + body impact */}
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1.15fr", gap: 16 }}>
          <div style={card}>
            <Title icon={Ico.dumbbell}>Muscles worked</Title>
            <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
              {d.muscles.map((m) => {
                const color = m.weight >= 0.8 ? C.green : m.weight >= 0.5 ? "#60a5fa" : C.violet;
                return (
                  <div key={m.name}>
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 14, marginBottom: 6 }}>
                      <b style={{ fontWeight: 700 }}>{m.name}</b>
                      <span style={{ color: C.sub, fontSize: 13 }}>{m.weight >= 0.8 ? "Primary" : m.weight >= 0.5 ? "Secondary" : "Stabiliser"}</span>
                    </div>
                    <div style={{ height: 11, borderRadius: 99, background: "#e8eef5", overflow: "hidden" }}>
                      <div style={{ width: `${Math.round(m.weight * 100)}%`, height: "100%", background: color, borderRadius: 99 }} />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
          <div style={card}>
            <Title icon={Ico.flame}>Body impact</Title>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <div style={{ background: "#ffecee", borderRadius: 16, padding: "14px 16px" }}>
                <div style={{ fontFamily: DISPLAY, fontSize: 30, fontWeight: 800 }}>{fmt(d.kcal)} <span style={{ fontSize: 15, fontWeight: 600 }}>kcal</span></div>
                <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: ".12em", textTransform: "uppercase", color: "#e11d48", marginTop: 2 }}>Energy burned</div>
              </div>
              <div style={{ background: "#e9f9ef", borderRadius: 16, padding: "14px 16px" }}>
                <div style={{ fontFamily: DISPLAY, fontSize: 30, fontWeight: 800 }}>{fmt(d.fatGrams)} <span style={{ fontSize: 15, fontWeight: 600 }}>g</span></div>
                <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: ".12em", textTransform: "uppercase", color: C.greenDark, marginTop: 2 }}>Fat-burn equivalent</div>
              </div>
              <div style={{ gridColumn: "1 / span 2", background: "#eef3fa", borderRadius: 16, padding: "14px 16px" }}>
                <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: ".14em", textTransform: "uppercase", color: C.sub }}>Training volume</div>
                <div style={{ fontFamily: DISPLAY, fontSize: 21, fontWeight: 800, marginTop: 4 }}>{d.volumeLine}</div>
                {d.volumeLifted && (
                  <div style={{ fontSize: 13, color: C.sub, marginTop: 6 }}>
                    Volume lifted: <b style={{ color: C.ink }}>{d.volumeLifted}</b>
                  </div>
                )}
              </div>
            </div>
            <p style={{ margin: "12px 0 0", fontSize: 11.5, lineHeight: 1.5, color: C.faint }}>
              Estimates only (MET {d.met.toFixed(1)} × {d.weightKg} kg × time). Real fat loss and muscle gain build up over weeks.
            </p>
          </div>
        </div>

        {/* progress + coach notes */}
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
          <div style={card}>
            <Title icon={Ico.target}>Form accuracy</Title>
            <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: 16 }}>
              <div>
                <div style={{ fontFamily: DISPLAY, fontSize: 48, fontWeight: 800, lineHeight: 1 }}>{d.accuracy === null ? "—" : `${d.accuracy}%`}</div>
                <div style={{ fontSize: 14, color: C.sub, marginTop: 6 }}>{hasPrev ? "vs last session" : "First recorded session"}</div>
              </div>
              {hasPrev && (
                <div style={{ display: "flex", alignItems: "flex-end", gap: 22 }}>
                  {[
                    { v: d.prevAccuracy as number, name: "Last session", color: "#cbd5e1" },
                    { v: d.accuracy as number, name: "This session", color: C.green },
                  ].map((b) => (
                    <div key={b.name} style={{ textAlign: "center" }}>
                      <div style={{ height: 86, width: 62, display: "flex", alignItems: "flex-end" }}>
                        <div style={{ width: "100%", height: `${Math.max(8, b.v)}%`, background: b.color, borderRadius: "8px 8px 0 0" }} />
                      </div>
                      <div style={{ fontWeight: 800, fontSize: 15, marginTop: 6 }}>{b.v}%</div>
                      <div style={{ fontSize: 11.5, color: C.sub }}>{b.name}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
          <div style={card}>
            <Title icon={Ico.note}>Coach notes</Title>
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {d.issues.length ? (
                d.issues.slice(0, 4).map((issue) => (
                  <div key={issue.message} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, background: "#f4f8fc", borderRadius: 14, padding: "11px 14px" }}>
                    <span style={{ fontSize: 14, lineHeight: 1.35 }}>{issue.message}</span>
                    <span style={{ flexShrink: 0, background: C.coralSoft, color: "#be123c", borderRadius: 99, padding: "2px 10px", fontWeight: 800, fontSize: 12 }}>×{issue.count}</span>
                  </div>
                ))
              ) : (
                <div style={{ background: "#e9f9ef", borderRadius: 14, padding: "14px 16px", fontSize: 14, color: C.greenDark, lineHeight: 1.4 }}>
                  No form warnings were raised during this workout. Clean, controlled work.
                </div>
              )}
            </div>
          </div>
        </div>

        <div style={{ textAlign: "center", fontSize: 11, letterSpacing: ".24em", textTransform: "uppercase", color: C.faint, paddingTop: 2 }}>
          Generated by KNYT.FIT
        </div>
      </div>
    </div>
  );
});
