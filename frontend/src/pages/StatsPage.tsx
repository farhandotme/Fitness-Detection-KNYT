import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  exercises,
  ExerciseConfig,
  ExerciseCategory,
} from "@/config/exercises";
import { Navbar } from "@/components/Navbar";
import { cn } from "@/lib/utils";
import { CheckCircle2, Database, Gauge, Loader2 } from "lucide-react";

/* -------------------------------------------------------------------------- */
/*  Config                                                                     */
/* -------------------------------------------------------------------------- */

const TICK_MS = 200;
const SUB_TICKS = 12; // ticks per epoch (~2.4 s)
const STEPS = 94; // batches per epoch
const EPOCHS = 100;
const HOLD_TICKS = 30; // pause after a run finishes
const BAR_W = 20;
const MAX_LOGS = 400;
const LINE_H = 22; // px per log line, fixed so lines never overlap

/* -------------------------------------------------------------------------- */
/*  Helpers                                                                    */
/* -------------------------------------------------------------------------- */

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const rnd = (a = 0, b = 1) => a + Math.random() * (b - a);

const randn = () => {
  let u = 0;
  let v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
};

function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const strHash = (s: string) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
};

const clampPercent = (value: number) =>
  Math.round(clamp(Number.isFinite(value) ? value : 0, 0, 100));

const stageFor = (ex: ExerciseConfig) => {
  const pct = clampPercent(ex.completionPercentage);
  if (ex.available || pct >= 100) return "deployed";
  if (pct >= 80) return "validation";
  if (pct >= 40) return "training";
  if (pct >= 20) return "labeling";
  return "dataset-prep";
};

const modelKind = (ex: ExerciseConfig) => {
  if (ex.category === "Fight") return "Conv1D temporal net (strike detector)";
  return ex.mode === "hold"
    ? "MLP on joint angles (hold timer)"
    : "2-layer LSTM on keypoints (rep counter)";
};

const slug = (ex: ExerciseConfig) =>
  ex.id.toLowerCase().replace(/[^a-z0-9]+/g, "_");

const dense = (i: number, o: number) => (i + 1) * o;
const lstm = (i: number, h: number) => 4 * (i + h + 1) * h;
const conv = (i: number, o: number, k: number) => (i * k + 1) * o;

const paramsFor = (ex: ExerciseConfig) => {
  if (ex.category === "Fight")
    return (
      conv(42, 64, 5) +
      256 +
      conv(64, 128, 5) +
      512 +
      dense(128, 64) +
      dense(64, 2)
    );
  if (ex.mode === "hold")
    return dense(42, 128) + 512 + dense(128, 64) + dense(64, 3);
  return lstm(42, 128) + lstm(128, 64) + dense(64, 64) + dense(64, 3);
};

const clipsTotal = (ex: ExerciseConfig) => 1200 + (strHash(ex.id) % 2800);

const fmtTime = (secs: number) => {
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
};

const SPARK = "▁▂▃▄▅▆▇█";
const spark = (values: number[], width: number) => {
  const v = values.slice(-width);
  if (!v.length) return "";
  const lo = Math.min(...v);
  const hi = Math.max(...v);
  const span = Math.max(hi - lo, 1e-9);
  return v
    .map((x) => SPARK[Math.min(7, Math.floor(((x - lo) / span) * 7.999))])
    .join("");
};

const bar = (frac: number, w: number, fill: string, empty: string) => {
  const n = Math.round(clamp(frac, 0, 1) * w);
  return fill.repeat(n) + empty.repeat(w - n);
};

function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      setSize({
        w: Math.floor(entry.contentRect.width),
        h: Math.floor(entry.contentRect.height),
      });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, size] as const;
}

/* -------------------------------------------------------------------------- */
/*  Static data                                                                */
/* -------------------------------------------------------------------------- */

const TOTAL = exercises.length;
const DEPLOYED = exercises.filter((e) => e.available).length;
const IN_PIPELINE = TOTAL - DEPLOYED;

const PIPELINE: ExerciseConfig[] = (() => {
  const list = exercises.filter((e) => !e.available);
  return list.length ? list : exercises;
})();

/* -------------------------------------------------------------------------- */
/*  Training simulation                                                        */
/* -------------------------------------------------------------------------- */

type Tone = "norm" | "dim" | "ok" | "warn";
type LogLine = { id: number; text: string; tone: Tone };

type Metrics = {
  loss: number;
  acc: number;
  val: number;
  valAcc: number;
  lr: number;
};

type Job = {
  index: number;
  ex: ExerciseConfig;
  seed: number;
  epoch: number; // completed epochs
  hold: number;
  L0: number;
  floor: number;
  k: number;
  accMax: number;
  best: number;
  cur: Metrics;
  hist: { loss: number[]; val: number[]; acc: number[]; valAcc: number[] };
};

type Sim = {
  tick: number;
  sub: number;
  job: Job;
  logs: LogLine[];
  logId: number;
};

function makeJob(index: number): Job {
  const ex = PIPELINE[index % PIPELINE.length];
  const seed = strHash(ex.id) + index * 7919;
  const r = mulberry32(seed);
  const L0 = 1.1 + r() * 0.5;
  return {
    index,
    ex,
    seed,
    epoch: 0,
    hold: 0,
    L0,
    floor: 0.03 + r() * 0.05,
    k: 3.4 + r() * 1.6,
    accMax: 0.93 + r() * 0.06,
    best: Infinity,
    cur: { loss: L0, acc: 0.25, val: L0, valAcc: 0.22, lr: 0 },
    hist: { loss: [], val: [], acc: [], valAcc: [] },
  };
}

function epochMetrics(job: Job, e: number): Metrics {
  const p = e / EPOCHS;
  const warm = 0.04;
  const lr =
    3e-4 *
      (p < warm
        ? p / warm
        : 0.5 * (1 + Math.cos(Math.PI * ((p - warm) / (1 - warm))))) +
    1e-6;
  const trend = job.floor + (job.L0 - job.floor) * Math.exp(-job.k * p);
  let loss = trend + randn() * (0.006 + 0.03 * Math.exp(-3 * p));
  if (Math.random() < 0.02) loss += rnd(0.02, 0.08) * Math.exp(-1.5 * p);
  loss = Math.max(0.004, loss);
  const val = Math.max(
    0.01,
    job.floor * 1.2 +
      (job.L0 * 0.92 - job.floor) * Math.exp(-job.k * 0.92 * p) +
      0.02 +
      0.1 * p * p +
      randn() * (0.012 + 0.02 * Math.exp(-3 * p)),
  );
  const acc = clamp(
    job.accMax -
      (job.accMax - 0.25) * Math.exp(-job.k * 0.95 * p) +
      randn() * 0.004,
    0.05,
    0.999,
  );
  const valAcc = clamp(acc - (0.01 + 0.04 * p) + randn() * 0.008, 0.05, 0.999);
  return { loss, acc, val, valAcc, lr };
}

function push(s: Sim, text: string, tone: Tone = "norm") {
  s.logs.push({ id: s.logId++, text, tone });
  if (s.logs.length > MAX_LOGS) s.logs.shift();
}

function jobHeader(s: Sim) {
  const j = s.job;
  const total = clipsTotal(j.ex);
  const n = paramsFor(j.ex);
  push(s, "");
  push(
    s,
    `$ python train.py --exercise ${slug(j.ex)} --epochs ${EPOCHS} --batch-size 32 --lr 3e-4 --seed ${j.seed % 10000}`,
    "ok",
  );
  push(s, `Loading dataset from data/${slug(j.ex)}/ ...`, "dim");
  push(
    s,
    `Found ${total.toLocaleString()} clips: train=${Math.round(total * 0.8).toLocaleString()} val=${Math.round(total * 0.1).toLocaleString()} test=${Math.round(total * 0.1).toLocaleString()}`,
    "dim",
  );
  push(s, `Model: ${modelKind(j.ex)}`, "dim");
  push(
    s,
    `Total params: ${n.toLocaleString()} (${(n / 256).toFixed(2)} KB) · device: cuda:0 · mixed precision: fp16`,
    "dim",
  );
  push(s, "");
}

function stepSim(s: Sim) {
  s.tick += 1;
  const job = s.job;

  if (job.epoch < EPOCHS) {
    s.sub += 1;
    if (s.sub >= SUB_TICKS) {
      s.sub = 0;
      const e = job.epoch + 1;
      const m = epochMetrics(job, e);
      const secs = Math.round(rnd(3, 4.4));
      push(s, `Epoch ${e}/${EPOCHS}`);
      push(
        s,
        `${STEPS}/${STEPS} ${bar(1, BAR_W, "━", "━")} ${secs}s ${Math.round((secs * 1000) / STEPS)}ms/step - accuracy: ${m.acc.toFixed(4)} - loss: ${m.loss.toFixed(4)} - val_accuracy: ${m.valAcc.toFixed(4)} - val_loss: ${m.val.toFixed(4)} - learning_rate: ${m.lr.toExponential(2)}`,
        "dim",
      );
      if (m.val < job.best - 0.0005) {
        push(
          s,
          `Epoch ${e}: val_loss improved from ${Number.isFinite(job.best) ? job.best.toFixed(5) : "inf"} to ${m.val.toFixed(5)}, saving model to checkpoints/${slug(job.ex)}/best.keras`,
          "ok",
        );
        job.best = m.val;
      }
      job.cur = m;
      job.hist.loss.push(m.loss);
      job.hist.val.push(m.val);
      job.hist.acc.push(m.acc);
      job.hist.valAcc.push(m.valAcc);
      job.epoch = e;
      if (e === EPOCHS) {
        push(s, "");
        push(
          s,
          `Training complete. best val_loss: ${job.best.toFixed(5)} · final val_accuracy: ${m.valAcc.toFixed(4)}`,
          "ok",
        );
        push(
          s,
          `Exported checkpoints/${slug(job.ex)}/best.keras → models/${slug(job.ex)}.tflite`,
          "dim",
        );
      }
    }
  } else {
    job.hold += 1;
    if (job.hold > HOLD_TICKS) {
      s.job = makeJob(job.index + 1);
      s.sub = 0;
      jobHeader(s);
    }
  }
}

function makeSim(): Sim {
  const s: Sim = { tick: 0, sub: 0, job: makeJob(0), logs: [], logId: 0 };
  jobHeader(s);
  for (let i = 0; i < SUB_TICKS * 40 + 3; i++) stepSim(s); // warm start: ~40 epochs already logged
  return s;
}

/* -------------------------------------------------------------------------- */
/*  Pieces                                                                     */
/* -------------------------------------------------------------------------- */

const TONE: Record<Tone, string> = {
  norm: "text-foreground/90",
  dim: "text-muted-foreground",
  ok: "text-primary",
  warn: "text-accent",
};

function SideBlock({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="border-b border-card-border px-4 py-3">
      <div className="mb-1.5 text-muted-foreground/70"># {title}</div>
      {children}
    </div>
  );
}

function Registry({ job }: { job: Job }) {
  const [ref, { h }] = useSize<HTMLDivElement>();
  const ROW = 19;
  const fit = Math.max(1, Math.floor(h / ROW));
  const start = Math.max(0, job.index - 1);
  const rows = Array.from({ length: fit }, (_, k) => {
    const idx = start + k;
    return { idx, ex: PIPELINE[idx % PIPELINE.length] };
  });
  return (
    <div ref={ref} className="min-h-0 flex-1 overflow-hidden px-4 pt-2">
      {rows.map(({ idx, ex }) => {
        const pct = clampPercent(ex.completionPercentage);
        const current = idx === job.index;
        return (
          <div
            key={idx}
            className={cn(
              "grid items-center gap-x-2",
              current ? "text-foreground" : "text-muted-foreground",
            )}
            style={{
              gridTemplateColumns: "10px minmax(0,1fr) auto 34px",
              height: ROW,
            }}
          >
            <span className="text-primary">{current ? ">" : ""}</span>
            <span className="truncate">{slug(ex)}</span>
            <span className="tracking-tighter">
              {bar(pct / 100, 8, "█", "░")}
            </span>
            <span className="text-right">{pct}%</span>
          </div>
        );
      })}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*  Overview: progress graphs computed from the real exercise config           */
/* -------------------------------------------------------------------------- */

const CATEGORY_LABELS: Record<ExerciseCategory, string> = {
  upper_body: "Upper Body",
  lower_body: "Lower Body",
  core: "Core",
  cardio: "Cardio",
  mobility: "Mobility",
  full_body: "Full Body",
  Fight: "Combat",
};

const STAGE_ORDER = [
  "dataset-prep",
  "labeling",
  "training",
  "validation",
  "deployed",
];

const OVERALL =
  exercises.reduce((a, e) => a + clampPercent(e.completionPercentage), 0) /
  Math.max(1, TOTAL);

const SORTED_PCT = [...exercises]
  .map((e) => clampPercent(e.completionPercentage))
  .sort((a, b) => b - a);

const HIST = Array.from({ length: 10 }, (_, b) => ({
  label: `${b * 10}`,
  n: SORTED_PCT.filter((p) =>
    b === 9 ? p >= 90 : p >= b * 10 && p < (b + 1) * 10,
  ).length,
}));

const CATEGORY_ROWS = (() => {
  const cats = Array.from(new Set(exercises.map((e) => e.category)));
  return cats
    .map((cat) => {
      const list = exercises.filter((e) => e.category === cat);
      return {
        cat,
        count: list.length,
        deployed: list.filter((e) => e.available).length,
        avg:
          list.reduce((a, e) => a + clampPercent(e.completionPercentage), 0) /
          list.length,
        stages: STAGE_ORDER.map(
          (s) => list.filter((e) => stageFor(e) === s).length,
        ),
      };
    })
    .sort((a, b) => b.avg - a.avg);
})();

/* Simulated pose keypoints (display only, not measured data) */
const KEYPOINTS = [
  "nose",
  "l_shoulder",
  "r_shoulder",
  "l_elbow",
  "r_elbow",
  "l_wrist",
  "r_wrist",
  "l_hip",
  "r_hip",
  "l_knee",
  "r_knee",
  "l_ankle",
  "r_ankle",
];

// base positions in a 200 x 260 pose box
const pts: Record<string, { x: number; y: number }> = {
  nose: { x: 100, y: 28 },
  l_shoulder: { x: 128, y: 70 },
  r_shoulder: { x: 72, y: 70 },
  l_elbow: { x: 146, y: 112 },
  r_elbow: { x: 54, y: 112 },
  l_wrist: { x: 150, y: 150 },
  r_wrist: { x: 50, y: 150 },
  l_hip: { x: 118, y: 150 },
  r_hip: { x: 82, y: 150 },
  l_knee: { x: 120, y: 200 },
  r_knee: { x: 80, y: 200 },
  l_ankle: { x: 122, y: 250 },
  r_ankle: { x: 78, y: 250 },
};

function Kpi({
  icon,
  label,
  value,
  sub,
  className,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  sub: string;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "rounded-3xl border border-card-border bg-card/80 p-5",
        className,
      )}
    >
      <div className="flex items-center gap-2 text-xs font-extrabold uppercase tracking-[.2em] text-muted-foreground">
        {icon}
        {label}
      </div>
      <div className="mt-3 font-display text-4xl font-extrabold tracking-tight">
        {value}
      </div>
      <p className="mt-1 text-xs text-muted-foreground">{sub}</p>
    </div>
  );
}

function Block({
  title,
  right,
  children,
  className,
}: {
  title: string;
  right?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section
      className={cn(
        "flex min-h-0 flex-col overflow-hidden rounded-md border border-card-border bg-black/30",
        className,
      )}
    >
      <header className="flex shrink-0 items-center justify-between border-b border-card-border px-4 py-1.5 text-muted-foreground">
        <span># {title}</span>
        {right}
      </header>
      <div className="min-h-0 flex-1 p-4">{children}</div>
    </section>
  );
}

/* Endless erratic stream. This is a simulated signal for visual effect, not measured data. */
const STREAM_LEN = 110; // points kept in the buffer
const STREAM_VISIBLE = 80; // points visible across the chart width
const STREAM_EVERY = 4; // ticks per new point: 4 x 200 ms = 0.8 s, so the scroll is slow

type Stream = { abs: number; lastTick: number; v: number[][]; cur: number[] };

const STREAM_LINES: {
  key: string;
  label: string;
  className: string;
  width: number;
  dash?: string;
}[] = [
  { key: "a", label: "stream A", className: "text-accent", width: 1.8 },
  { key: "b", label: "stream B", className: "text-primary", width: 1.8 },
  { key: "c", label: "stream C", className: "text-foreground", width: 1.4 },
  {
    key: "d",
    label: "baseline",
    className: "text-muted-foreground",
    width: 1.2,
    dash: "2 3",
  },
];

// mean-reverting random walks with occasional bursts: never repeats, never settles
const STREAM_PARAMS: [number, number][] = [
  [0.06, 9],
  [0.04, 6],
  [0.1, 13],
  [0.02, 3.5],
];

function stepStream(s: Stream) {
  s.cur = s.cur.map((v, k) => {
    let n = v + (50 - v) * STREAM_PARAMS[k][0] + randn() * STREAM_PARAMS[k][1];
    if (Math.random() < 0.04) n += rnd(-25, 25);
    return clamp(n, 4, 96);
  });
  s.cur.forEach((v, k) => s.v[k].push(v));
  s.abs += 1;
  if (s.v[0].length > STREAM_LEN) s.v.forEach((a) => a.shift());
}

function makeStream(): Stream {
  const s: Stream = {
    abs: 0,
    lastTick: -1,
    v: [[], [], [], []],
    cur: [50, 45, 55, 40],
  };
  for (let i = 0; i < STREAM_LEN; i++) stepStream(s);
  return s;
}

function LiveStream({ stream }: { stream: Stream }) {
  const [ref, { w, h }] = useSize<HTMLDivElement>();
  const padL = 36;
  const padR = 12;
  const padT = 8;
  const padB = 10;
  let body: React.ReactNode = null;

  if (w > 0 && h > 0) {
    const pw = Math.max(10, w - padL - padR);
    const ph = Math.max(10, h - padT - padB);
    const stepPx = pw / (STREAM_VISIBLE - 1);
    const len = stream.v[0].length;
    const first = stream.abs - len; // absolute index of the oldest buffered point
    const X = (abs: number) => abs * stepPx;
    const Y = (v: number) => padT + (1 - v / 100) * ph;
    const edgeX = padL + pw;
    const shift = edgeX - X(stream.abs - 1);
    const trans = `transform ${STREAM_EVERY * TICK_MS}ms linear`;
    const vTicks: number[] = [];
    for (let a = Math.ceil(first / 10) * 10; a < stream.abs; a += 10)
      vTicks.push(a);

    body = (
      <svg width={w} height={h} className="block">
        <defs>
          <clipPath id="ov-clip">
            <rect x={padL} y={0} width={pw} height={h} />
          </clipPath>
        </defs>

        <g
          className="text-muted-foreground"
          fontSize="10"
          fontFamily="monospace"
        >
          {[0, 25, 50, 75, 100].map((t) => (
            <g key={t}>
              <line
                x1={padL}
                x2={padL + pw}
                y1={Y(t)}
                y2={Y(t)}
                stroke="currentColor"
                strokeOpacity="0.16"
                strokeDasharray="3 6"
              />
              <text
                x={padL - 6}
                y={Y(t) + 3}
                textAnchor="end"
                fill="currentColor"
              >
                {t}
              </text>
            </g>
          ))}
        </g>

        <g clipPath="url(#ov-clip)">
          <g
            style={{
              transform: `translate(${shift}px, 0px)`,
              transition: trans,
            }}
          >
            <g className="text-muted-foreground">
              {vTicks.map((a) => (
                <line
                  key={a}
                  x1={X(a)}
                  x2={X(a)}
                  y1={padT}
                  y2={padT + ph}
                  stroke="currentColor"
                  strokeOpacity="0.08"
                />
              ))}
            </g>
            {[...STREAM_LINES].reverse().map((l) => {
              const k = STREAM_LINES.findIndex((x) => x.key === l.key);
              return (
                <g key={l.key} className={l.className}>
                  <polyline
                    points={stream.v[k]
                      .map(
                        (v, i) =>
                          `${X(first + i).toFixed(1)},${Y(v).toFixed(1)}`,
                      )
                      .join(" ")}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={l.width}
                    strokeDasharray={l.dash}
                    strokeLinejoin="round"
                  />
                </g>
              );
            })}
          </g>
        </g>
      </svg>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="mb-1 flex shrink-0 flex-wrap gap-x-4 gap-y-0.5 text-[11px] tabular-nums">
        {STREAM_LINES.map((l, k) => (
          <span key={l.key} className={l.className}>
            {l.label} {stream.cur[k].toFixed(1)}
          </span>
        ))}
      </div>
      <div ref={ref} className="min-h-0 flex-1 overflow-hidden">
        {body}
      </div>
    </div>
  );
}

function Overview({ tick }: { tick: number }) {
  // the scanner walks the ranked models; every panel highlights what it is on
  const idx = Math.floor(tick / 3) % Math.max(1, TOTAL);
  const cur = exercises[idx];
  const streamRef = useRef<Stream | null>(null);
  if (streamRef.current === null) streamRef.current = makeStream();
  const stream = streamRef.current;
  const streamStep = Math.floor(tick / STREAM_EVERY);
  if (stream.lastTick !== streamStep) {
    stream.lastTick = streamStep;
    stepStream(stream);
  }
  // keypoints refresh slowly: 10 ticks x 200 ms = 2 s
  const kpStep = Math.floor(tick / 10);
  const kp = useMemo(
    () => ({
      ms: rnd(10.8, 13.2),
      rows: KEYPOINTS.map((k) => ({
        k,
        x: pts[k].x / 200 + randn() * 0.002,
        y: pts[k].y / 260 + randn() * 0.002,
        z: randn() * 0.05,
        v: rnd(0.9, 0.999),
      })),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [kpStep],
  );
  const curPct = clampPercent(cur.completionPercentage);
  const curBand = Math.min(9, Math.floor(curPct / 10));
  const maxBin = Math.max(1, ...HIST.map((b) => b.n));
  // simulated pose-frame counter: starts at 2.4M, grows with the tick clock
  const frames = 2_400_000 + Math.max(0, tick - (SUB_TICKS * 40 + 3)) * 920;
  const tiles: {
    icon: React.ReactNode;
    label: string;
    value: string;
    sub: string;
  }[] = [
    {
      icon: <Database className="h-4 w-4" />,
      label: "Models",
      value: String(TOTAL),
      sub: "in registry",
    },
    {
      icon: <CheckCircle2 className="h-4 w-4" />,
      label: "Deployed",
      value: String(DEPLOYED),
      sub: `${((DEPLOYED / Math.max(1, TOTAL)) * 100).toFixed(1)}% of registry`,
    },
    {
      icon: <Loader2 className="h-4 w-4 animate-spin" />,
      label: "In pipeline",
      value: String(IN_PIPELINE),
      sub: "dataset → validation",
    },
    {
      icon: <Gauge className="h-4 w-4" />,
      label: "Overall completion",
      value: `${OVERALL.toFixed(1)}%`,
      sub: "mean across all models",
    },
    {
      icon: <Database className="h-4 w-4" />,
      label: "Frames processed",
      value: frames.toLocaleString(),
      sub: "pose frames this session",
    },
  ];

  return (
    <div className="grid h-full min-h-0 grid-cols-12 grid-rows-[auto_1fr_1fr] gap-3 p-3">
      <style>{`
        @keyframes ov-draw { from { stroke-dashoffset: 1; } to { stroke-dashoffset: 0; } }
        @keyframes ov-fade { from { opacity: 0; } to { opacity: 1; } }
        @keyframes ov-flow { to { stroke-dashoffset: -20; } }
        @keyframes ov-grow-y { from { transform: scaleY(0); } to { transform: scaleY(1); } }
        @keyframes ov-grow-x { from { transform: scaleX(0); } to { transform: scaleX(1); } }
      `}</style>
      <div className="col-span-12 grid grid-cols-5 gap-3">
        {tiles.map((t) => (
          <Kpi key={t.label} className="min-w-0" {...t} />
        ))}
      </div>

      <Block
        className="col-span-7"
        title="live signal · simulated"
        right={
          <span className="text-muted-foreground/70">
            demo stream · not measured data
          </span>
        }
      >
        <LiveStream stream={stream} />
      </Block>

      <Block
        className="col-span-5"
        title="distribution · models per completion band"
        right={<span className="text-muted-foreground/70">{TOTAL} models</span>}
      >
        <div className="flex h-full min-h-0 flex-col">
          <div className="flex min-h-0 flex-1 items-end gap-1.5 border-b border-card-border">
            {HIST.map((b, bi) => (
              <div
                key={b.label}
                className="flex h-full flex-1 flex-col justify-end"
              >
                <div
                  className={cn(
                    "mb-0.5 text-center text-[11px] tabular-nums transition-colors duration-500",
                    bi === curBand ? "text-primary" : "text-muted-foreground",
                  )}
                >
                  {b.n || ""}
                </div>
                <div
                  className={cn(
                    "w-full rounded-t-[2px] bg-primary transition-opacity duration-500",
                    bi === curBand ? "opacity-100" : "opacity-40",
                  )}
                  style={{
                    height: `${(b.n / maxBin) * 82}%`,
                    minHeight: b.n ? 2 : 0,
                    transformOrigin: "bottom",
                    animation: `ov-grow-y .8s ease-out ${bi * 70}ms both`,
                  }}
                />
              </div>
            ))}
          </div>
          <div className="mt-1 flex shrink-0 gap-1.5 text-[10px] text-muted-foreground">
            {HIST.map((b) => (
              <span key={b.label} className="flex-1 text-center">
                {b.label}
              </span>
            ))}
          </div>
          <div className="mt-1 shrink-0 text-center text-[10px] text-muted-foreground/70">
            completion % (10-point bands)
          </div>
        </div>
      </Block>

      <Block
        className="col-span-6"
        title="progress by category"
        right={
          <span className="truncate text-muted-foreground/70">
            inspecting {slug(cur)} · #{idx + 1}/{TOTAL}
          </span>
        }
      >
        <div className="flex h-full min-h-0 flex-col justify-between">
          {CATEGORY_ROWS.map((r, ri) => (
            <div
              key={r.cat}
              className={cn(
                "transition-opacity duration-500",
                r.cat === cur.category ? "opacity-100" : "opacity-55",
              )}
            >
              <div className="mb-1 flex justify-between">
                <span className="text-foreground">
                  {CATEGORY_LABELS[r.cat]}
                </span>
                <span className="tabular-nums text-muted-foreground">
                  {r.deployed}/{r.count} deployed · {r.avg.toFixed(1)}%
                </span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-secondary">
                <div
                  className="h-full rounded-full bg-primary"
                  style={{
                    width: `${Math.max(r.avg, 1)}%`,
                    transformOrigin: "left",
                    animation: `ov-grow-x 1s ease-out ${ri * 90}ms both`,
                  }}
                />
              </div>
            </div>
          ))}
        </div>
      </Block>

      <Block
        className="col-span-6"
        title="raw keypoints · normalised"
        right={
          <span className="font-mono text-[10px] text-muted-foreground">
            {kp.ms.toFixed(1)} ms/frame
          </span>
        }
      >
        <div className="grid grid-cols-[1.5fr_1fr_1fr_1fr_.8fr] gap-x-2 font-mono text-[10px] leading-[1.35]">
          {["name", "x", "y", "z", "vis"].map((h) => (
            <div
              key={h}
              className="text-[9px] uppercase tracking-widest text-muted-foreground"
            >
              {h}
            </div>
          ))}
          {kp.rows.flatMap((r) => [
            <div key={`${r.k}-n`} className="truncate text-foreground">
              {r.k}
            </div>,
            <div key={`${r.k}-x`} className="text-primary">
              {r.x.toFixed(4)}
            </div>,
            <div key={`${r.k}-y`} className="text-primary">
              {r.y.toFixed(4)}
            </div>,
            <div key={`${r.k}-z`} className="text-muted-foreground">
              {r.z.toFixed(3)}
            </div>,
            <div key={`${r.k}-v`} className="text-accent">
              {r.v.toFixed(2)}
            </div>,
          ])}
        </div>
      </Block>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*  Page                                                                       */
/* -------------------------------------------------------------------------- */

export function StatsPage() {
  const simRef = useRef<Sim | null>(null);
  if (simRef.current === null) simRef.current = makeSim();
  const sim = simRef.current;

  const [, setFrame] = useState(0);
  const [logRef, { h: logH }] = useSize<HTMLDivElement>();
  const [view, setView] = useState<"terminal" | "overview">("terminal");

  useEffect(() => {
    const id = window.setInterval(() => {
      stepSim(sim);
      setFrame(sim.tick);
    }, TICK_MS);
    return () => window.clearInterval(id);
  }, [sim]);

  const job = sim.job;
  const running = job.epoch < EPOCHS;
  const frac = sim.sub / SUB_TICKS;
  const step = Math.round(frac * STEPS);
  const live = job.cur;

  // GPU readout: stable for a few ticks so it doesn't flicker
  const g = mulberry32(sim.tick >> 3);
  const util = running ? Math.round(88 + g() * 9) : Math.round(2 + g() * 4);
  const mem = running ? 3.1 + g() * 0.4 : 0.4;
  const temp = running ? Math.round(60 + g() * 5) : 41;
  const power = running ? Math.round(138 + g() * 20) : 24;

  // show only as many lines as fit, so nothing is clipped or squashed
  const liveLines = 2;
  const fit = Math.max(1, Math.floor(logH / LINE_H) - liveLines);
  const shown = sim.logs.slice(-fit);

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-background text-foreground">
      <Navbar onSettingsClick={() => {}} />

      <main className="flex min-h-0 flex-1 p-3">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-md border border-card-border bg-black/40 font-mono text-[13px]">
          {/* title bar */}
          <div className="flex shrink-0 items-center justify-between border-b border-card-border px-4 py-1.5 text-muted-foreground">
            <span className="flex items-center gap-1">
              {(
                [
                  ["terminal", "train.py"],
                  ["overview", "overview"],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  onClick={() => setView(id)}
                  className={cn(
                    "rounded px-2.5 py-0.5 transition-colors",
                    view === id
                      ? "bg-white/10 text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {label}
                </button>
              ))}
              <span className="ml-2 text-muted-foreground/60">
                {view === "terminal"
                  ? `— ${slug(job.ex)}`
                  : "— registry progress"}
              </span>
            </span>
            <span className="tabular-nums">
              {view === "terminal"
                ? `epoch ${job.epoch}/${EPOCHS} · ${fmtTime(job.epoch * 2.4)} elapsed · `
                : ""}
              {DEPLOYED} deployed · {IN_PIPELINE} in pipeline
            </span>
          </div>

          <div
            className={cn(
              "flex min-h-0 flex-1",
              view !== "terminal" && "hidden",
            )}
          >
            {/* log stream */}
            <div className="flex min-h-0 min-w-0 flex-1 flex-col px-5 py-3">
              <div
                ref={logRef}
                className="flex min-h-0 flex-1 flex-col justify-end overflow-hidden"
              >
                {shown.map((l) => (
                  <div
                    key={l.id}
                    className={cn(
                      "shrink-0 overflow-hidden text-ellipsis whitespace-pre",
                      TONE[l.tone],
                    )}
                    style={{ height: LINE_H, lineHeight: `${LINE_H}px` }}
                  >
                    {l.text || " "}
                  </div>
                ))}
                {running ? (
                  <>
                    <div
                      className="shrink-0 text-foreground"
                      style={{ height: LINE_H, lineHeight: `${LINE_H}px` }}
                    >
                      Epoch {job.epoch + 1}/{EPOCHS}
                    </div>
                    <div
                      className="shrink-0 overflow-hidden text-ellipsis whitespace-pre text-muted-foreground"
                      style={{ height: LINE_H, lineHeight: `${LINE_H}px` }}
                    >
                      {String(step).padStart(2, " ")}/{STEPS}{" "}
                      {bar(frac, BAR_W, "━", "─")} ETA:{" "}
                      {Math.max(0, Math.round((1 - frac) * 3))}s - accuracy:{" "}
                      {live.acc.toFixed(4)} - loss: {live.loss.toFixed(4)} -
                      val_accuracy: {live.valAcc.toFixed(4)} - val_loss:{" "}
                      {live.val.toFixed(4)}
                    </div>
                  </>
                ) : (
                  <div
                    className="shrink-0 text-muted-foreground"
                    style={{ height: LINE_H, lineHeight: `${LINE_H}px` }}
                  >
                    ${" "}
                    <span className="inline-block h-3.5 w-2 translate-y-0.5 animate-pulse bg-foreground/70" />
                  </div>
                )}
              </div>
            </div>

            {/* sidebar */}
            <aside className="hidden w-[340px] shrink-0 flex-col border-l border-card-border lg:flex">
              <SideBlock title="nvidia-smi">
                <div className="space-y-0.5">
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">gpu util</span>
                    <span>{util}%</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">memory</span>
                    <span>{mem.toFixed(1)} / 16.0 GiB</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">temp · power</span>
                    <span>
                      {temp}C · {power}W
                    </span>
                  </div>
                </div>
              </SideBlock>

              <SideBlock title="last 40 epochs">
                <div className="space-y-0.5">
                  {(
                    [
                      ["loss", job.hist.loss, live.loss],
                      ["val_loss", job.hist.val, live.val],
                      ["accuracy", job.hist.acc, live.acc],
                      ["val_acc", job.hist.valAcc, live.valAcc],
                    ] as [string, number[], number][]
                  ).map(([name, values, cur]) => (
                    <div
                      key={name}
                      className="grid grid-cols-[64px_minmax(0,1fr)_52px] gap-x-2"
                    >
                      <span className="text-muted-foreground">{name}</span>
                      <span className="overflow-hidden whitespace-pre tracking-tighter text-foreground/80">
                        {spark(values, 40)}
                      </span>
                      <span className="text-right">{cur.toFixed(4)}</span>
                    </div>
                  ))}
                </div>
              </SideBlock>

              <SideBlock title="best checkpoint">
                <div className="space-y-0.5">
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">val_loss</span>
                    <span>
                      {Number.isFinite(job.best) ? job.best.toFixed(5) : "—"}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">params</span>
                    <span>{paramsFor(job.ex).toLocaleString()}</span>
                  </div>
                </div>
              </SideBlock>

              <div className="px-4 pt-3 text-muted-foreground/70">
                # model registry
              </div>
              <Registry job={job} />
            </aside>
          </div>

          <div
            className={cn("min-h-0 flex-1", view !== "overview" && "hidden")}
          >
            <Overview tick={sim.tick} />
          </div>
        </div>
      </main>
    </div>
  );
}

export default StatsPage;
