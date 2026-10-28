import React, { useEffect, useRef, useState } from "react";
import { exercises, ExerciseConfig } from "@/config/exercises";
import { Navbar } from "@/components/Navbar";
import { cn } from "@/lib/utils";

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
/*  Page                                                                       */
/* -------------------------------------------------------------------------- */

export function StatsPage() {
  const simRef = useRef<Sim | null>(null);
  if (simRef.current === null) simRef.current = makeSim();
  const sim = simRef.current;

  const [, setFrame] = useState(0);
  const [logRef, { h: logH }] = useSize<HTMLDivElement>();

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
            <span>
              train.py{" "}
              <span className="text-muted-foreground/60">— {slug(job.ex)}</span>
            </span>
            <span className="tabular-nums">
              epoch {job.epoch}/{EPOCHS} · {fmtTime(job.epoch * 2.4)} elapsed ·{" "}
              {DEPLOYED} deployed · {IN_PIPELINE} in pipeline
            </span>
          </div>

          <div className="flex min-h-0 flex-1">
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
        </div>
      </main>
    </div>
  );
}

export default StatsPage;
