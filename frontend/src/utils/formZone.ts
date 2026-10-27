/**
 * Live form-guide model (green / yellow / red).
 *
 *   green  = correct: target reached with clean form
 *   yellow = in progress, or a form flaw was detected
 *   red    = wrong: the rep is NOT counted
 *
 * The detection backend emits a `form_guide` object (see
 * detection-backend/.../bicep_curl.py). Both-arm exercises nest one guide per
 * arm under `form_guide.arms`. Any other detector can opt in by emitting the
 * same shape - nothing here is bicep-specific.
 */

export type FormZone = "idle" | "ready" | "yellow" | "green" | "red";

export interface FormEvent {
  seq: number;
  kind: "counted" | "counted_flawed" | "rejected";
  reason: string | null;
  rep: number;
  peak_progress: number;
  peak_angle?: number | null;
}

export interface FormGuide {
  zone: FormZone;
  progress?: number;
  angle?: number | null;
  target_angle?: number;
  start_angle?: number;
  degrees_to_target?: number | null;
  target_reached?: boolean;
  peak_progress?: number;
  phase?: string;
  flaws?: string[];
  reason?: string | null;
  event?: FormEvent | null;
  arms?: { left?: FormGuide; right?: FormGuide };
}

export interface FormArmView {
  key: "left" | "right" | "single";
  label: string;
  guide: FormGuide;
}

export interface FormView {
  zone: FormZone;
  arms: FormArmView[];
  primary: FormGuide;
  primaryLabel: string | null;
  event: FormEvent | null;
}

const PRIORITY: Record<FormZone, number> = { red: 4, yellow: 3, green: 2, ready: 1, idle: 0 };

export function getFormView(data: unknown): FormView | null {
  if (!data || typeof data !== "object") return null;
  const guide = (data as { form_guide?: FormGuide }).form_guide;
  if (!guide || typeof guide !== "object" || !guide.zone) return null;

  const arms: FormArmView[] = [];
  if (guide.arms?.left) arms.push({ key: "left", label: "L", guide: guide.arms.left });
  if (guide.arms?.right) arms.push({ key: "right", label: "R", guide: guide.arms.right });
  if (arms.length === 0) arms.push({ key: "single", label: "", guide });

  // Arm that needs the most attention drives the headline: worst zone first,
  // then whichever is furthest from the target.
  const primary = [...arms].sort((a, b) => {
    const diff = PRIORITY[b.guide.zone] - PRIORITY[a.guide.zone];
    if (diff !== 0) return diff;
    return (a.guide.progress ?? 0) - (b.guide.progress ?? 0);
  })[0];

  const differs = arms.length > 1 && arms[0].guide.zone !== arms[1].guide.zone;
  return {
    zone: guide.zone,
    arms,
    primary: primary.guide,
    primaryLabel: differs ? (primary.key === "left" ? "Left arm" : "Right arm") : null,
    event: guide.event ?? null,
  };
}

export interface ZoneStyle {
  label: string;
  meaning: string;
  text: string;
  bg: string;
  border: string;
  fill: string;
  solid: string; // rgb for inline glow
}

export const ZONE_STYLE: Record<FormZone, ZoneStyle> = {
  green: {
    label: "Correct",
    meaning: "Target reached with clean form",
    text: "text-emerald-300",
    bg: "bg-emerald-500/15",
    border: "border-emerald-400/50",
    fill: "bg-emerald-400",
    solid: "52,211,153",
  },
  yellow: {
    label: "Adjust",
    meaning: "In progress, or a form flaw",
    text: "text-amber-300",
    bg: "bg-amber-500/15",
    border: "border-amber-400/50",
    fill: "bg-amber-400",
    solid: "251,191,36",
  },
  red: {
    label: "Not counted",
    meaning: "Wrong movement, rep not counted",
    text: "text-red-300",
    bg: "bg-red-500/15",
    border: "border-red-400/55",
    fill: "bg-red-500",
    solid: "239,68,68",
  },
  ready: {
    label: "Ready",
    meaning: "Start your curl",
    text: "text-sky-300",
    bg: "bg-sky-500/10",
    border: "border-sky-400/30",
    fill: "bg-sky-400",
    solid: "56,189,248",
  },
  idle: {
    label: "Waiting",
    meaning: "Waiting for you",
    text: "text-slate-300",
    bg: "bg-white/5",
    border: "border-white/15",
    fill: "bg-slate-500",
    solid: "100,116,139",
  },
};

export const FLAW_TEXT: Record<string, string> = {
  elbow_flare: "Elbow drifting out. Pin it to your side",
  torso_sway: "Swinging. Keep your torso still",
  shoulder_shrug: "Shoulder rising. Keep it relaxed",
};

const REJECT_TEXT: Record<string, { title: string; detail: (pct: number) => string }> = {
  partial: {
    title: "Not counted: curl higher",
    detail: (pct) => `You reached ${pct}% of the range. Bring it up until the bar turns green.`,
  },
  range: {
    title: "Not counted: use the full range",
    detail: () => "Start with the arm straight, finish with the elbow fully bent.",
  },
  dumbbell: {
    title: "Not counted: dumbbell not seen",
    detail: () => "Keep the dumbbell visible in your hand.",
  },
  dumbbell_lost: {
    title: "Not counted: dumbbell lost",
    detail: () => "Keep the dumbbell visible in your hand.",
  },
};

export function describeEvent(event: FormEvent): string {
  const pct = Math.round(event.peak_progress * 100);
  if (event.kind === "rejected") {
    return `${REJECT_TEXT[event.reason ?? ""]?.title ?? "Not counted"} (${pct}% reach)`;
  }
  if (event.kind === "counted_flawed") {
    return `Rep ${event.rep} counted with a flaw: ${FLAW_TEXT[event.reason ?? ""] ?? "check your form"}`;
  }
  return `Rep ${event.rep} counted, clean form`;
}

export function describeGuide(view: FormView): { title: string; detail: string } {
  const g = view.primary;
  const prefix = view.primaryLabel ? `${view.primaryLabel}: ` : "";
  const flash = g.event && g.zone !== "ready" && g.zone !== "idle" ? g.event : null;
  const reached = Boolean(g.target_reached);
  const toGo = g.degrees_to_target != null ? Math.ceil(g.degrees_to_target) : null;

  if (g.zone === "red") {
    const reason = g.event?.reason ?? g.reason ?? "partial";
    const t = REJECT_TEXT[reason] ?? REJECT_TEXT.partial;
    const pct = Math.round((g.event?.peak_progress ?? 0) * 100);
    return { title: prefix + t.title, detail: t.detail(pct) };
  }

  if (g.zone === "green") {
    if (flash && flash.kind === "counted" && g.phase === "down") {
      return { title: `Rep ${flash.rep} counted`, detail: "Perfect form. Go again." };
    }
    if (g.phase === "returning_down") {
      return { title: prefix + "Good: lower with control", detail: "Don't drop it. Take 2 seconds going down." };
    }
    if (g.phase === "top") {
      return { title: prefix + "Perfect: now lower slowly", detail: "Target reached with clean form." };
    }
    return { title: prefix + "Target reached", detail: "Squeeze at the top, then lower." };
  }

  if (g.zone === "yellow") {
    const flaw = g.flaws?.[0] ?? (flash?.kind === "counted_flawed" ? flash.reason ?? undefined : undefined);
    if (flash?.kind === "counted_flawed" && g.phase === "down") {
      return {
        title: `Rep ${flash.rep} counted with a flaw`,
        detail: FLAW_TEXT[flash.reason ?? ""] ?? "Check your form next rep.",
      };
    }
    if (flaw) {
      return {
        title: prefix + (reached ? "Height is good, fix your form" : "Fix your form"),
        detail: FLAW_TEXT[flaw] ?? "Check your posture.",
      };
    }
    return {
      title: prefix + (toGo ? `Curl higher: ${toGo}° to go` : "Keep curling"),
      detail: "Keep going until the bar turns green.",
    };
  }

  if (g.zone === "ready") {
    return { title: "Ready", detail: "Curl up until the bar turns green." };
  }

  if (g.reason === "no_dumbbell") {
    return { title: "Pick up your dumbbell", detail: "Counting starts once it is seen in your hand." };
  }
  if (g.reason === "low_visibility") {
    return { title: "Arm not visible", detail: "Keep your arm inside the camera view." };
  }
  if (g.reason === "no_pose") {
    return { title: "Step into frame", detail: "Show your upper body to the camera." };
  }
  return { title: "Waiting", detail: "Get into position." };
}
