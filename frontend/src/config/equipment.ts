/**
 * Equipment model for every exercise.
 *
 * - `EQUIPMENT` describes each kind of kit (and, for weighted kit, the weight
 *   range the user may pick).
 * - `EXERCISE_EQUIPMENT` maps an exercise id to what it needs. Exercises that
 *   are not listed are bodyweight-only.
 * - Weights are always stored and transmitted in **kilograms**; the UI converts
 *   to the user's preferred unit for display and input only.
 *
 * This file is intentionally React-free so it can be used from pages, hooks,
 * the report and the export layout alike.
 */

export type EquipmentId =
  | "dumbbell"
  | "cable"
  | "bench"
  | "parallel_bars"
  | "battle_rope"
  | "jump_rope"
  | "wall"
  | "wall_or_chair"
  | "mat";

export type WeightUnit = "kg" | "lb";

export interface WeightSpec {
  /** Field label, e.g. "Weight per dumbbell". */
  label: string;
  minKg: number;
  maxKg: number;
  stepKg: number;
  stepLb: number;
  defaultKg: number;
  /** Quick-pick chips, expressed in the unit they are shown in. */
  presets: Record<WeightUnit, number[]>;
}

export interface EquipmentDefinition {
  id: EquipmentId;
  name: string;
  /** Singular noun used in sentences such as "2 × 8 kg dumbbells". */
  noun: string;
  weight?: WeightSpec;
}

export const KG_PER_LB = 0.45359237;

export const EQUIPMENT: Record<EquipmentId, EquipmentDefinition> = {
  dumbbell: {
    id: "dumbbell",
    name: "Dumbbells",
    noun: "dumbbell",
    weight: {
      label: "Weight per dumbbell",
      minKg: 0.5,
      maxKg: 60,
      stepKg: 0.5,
      stepLb: 1,
      defaultKg: 8,
      presets: {
        kg: [2, 4, 6, 8, 10, 12, 16, 20],
        lb: [5, 10, 15, 20, 25, 30, 40, 50],
      },
    },
  },
  cable: {
    id: "cable",
    name: "Cable machine",
    noun: "cable stack",
    weight: {
      label: "Weight stack setting",
      minKg: 2.5,
      maxKg: 150,
      stepKg: 2.5,
      stepLb: 5,
      defaultKg: 15,
      presets: {
        kg: [5, 10, 15, 20, 25, 30, 40, 50],
        lb: [10, 20, 30, 40, 50, 60, 80, 100],
      },
    },
  },
  bench: { id: "bench", name: "Flat bench", noun: "bench" },
  parallel_bars: {
    id: "parallel_bars",
    name: "Parallel bars",
    noun: "parallel bars",
  },
  battle_rope: { id: "battle_rope", name: "Battle rope", noun: "battle rope" },
  jump_rope: { id: "jump_rope", name: "Skipping rope", noun: "skipping rope" },
  wall: { id: "wall", name: "Wall", noun: "wall" },
  wall_or_chair: {
    id: "wall_or_chair",
    name: "Wall or sturdy chair",
    noun: "wall or chair",
  },
  mat: { id: "mat", name: "Exercise mat", noun: "mat" },
};

export interface EquipmentRequirement {
  equipment: EquipmentId;
  /** Optional kit can be skipped; optional weighted kit may be 0 (bodyweight). */
  optional?: boolean;
  /** How many weighted implements are lifted together (2 dumbbells → 2). */
  count?: number;
  /** Exercise-specific instruction shown on the setup screen. */
  usage: string;
  /** The detection backend only counts reps while this kit is visible. */
  cameraVerified?: boolean;
}

const DB2 = (
  usage: string,
  extra: Partial<EquipmentRequirement> = {},
): EquipmentRequirement => ({
  equipment: "dumbbell",
  count: 2,
  usage,
  ...extra,
});

const BENCH = (usage: string): EquipmentRequirement => ({
  equipment: "bench",
  usage,
});

const CABLE = (usage: string): EquipmentRequirement => ({
  equipment: "cable",
  count: 1,
  usage,
});

export const EXERCISE_EQUIPMENT: Record<string, EquipmentRequirement[]> = {
  // ── Dumbbell work ────────────────────────────────────────────────────────
  bicep_curl_both: [
    DB2(
      "Hold one dumbbell in each hand. Keep them visible to the camera — curls only count while a dumbbell is detected in your hand.",
      { cameraVerified: true },
    ),
  ],
  shoulder_press: [DB2("Hold one dumbbell in each hand at shoulder height.")],
  arnold_press: [
    DB2(
      "Hold one dumbbell in each hand in front of your shoulders, palms facing you.",
    ),
  ],
  lateral_raise: [
    DB2(
      "Light dumbbells, one in each hand. Choose “No weight” to practise the movement first.",
      { optional: true },
    ),
  ],
  front_raise: [
    DB2(
      "Light dumbbells, one in each hand. Choose “No weight” to practise the movement first.",
      { optional: true },
    ),
  ],
  bent_over_row: [
    DB2(
      "Hold one dumbbell in each hand. Choose “No weight” to practise the hinge first.",
      { optional: true },
    ),
  ],
  dumbbell_reverse_fly: [
    DB2("Hold one dumbbell in each hand while you hinge forward."),
  ],
  lying_chest_fly: [
    DB2("Hold one dumbbell in each hand above your chest."),
    BENCH("Lie on it with your feet planted on the floor."),
  ],
  lying_chest_press: [
    DB2("Hold one dumbbell in each hand at chest level."),
    BENCH("Lie on it with your feet planted on the floor."),
  ],
  dumbbell_pull_over: [
    {
      equipment: "dumbbell",
      count: 1,
      usage: "Hold one dumbbell with both hands over your chest.",
    },
    BENCH("Lie across it with your upper back supported and feet flat."),
  ],
  overhead_triceps_extension: [
    {
      equipment: "dumbbell",
      count: 1,
      usage: "Hold one dumbbell with both hands, gripping one end.",
    },
  ],

  // ── Cable machine ────────────────────────────────────────────────────────
  seated_cable_shrug: [
    CABLE(
      "Set the pulley low and attach a V-bar or straight bar. Pick the weight on the stack.",
    ),
  ],
  single_arm_cable_lateral_raise_crossbody: [
    CABLE(
      "Set the pulley to its lowest position with a single handle. Pick the weight on the stack.",
    ),
  ],
  cable_upright_row: [
    CABLE(
      "Attach a straight bar or rope to a low pulley. Pick the weight on the stack.",
    ),
  ],
  rope_tricep_pushdown: [
    CABLE("Attach a rope to a high pulley. Pick the weight on the stack."),
  ],

  // ── Bars, benches, ropes ─────────────────────────────────────────────────
  tricep_dip: [
    {
      equipment: "parallel_bars",
      usage: "Grip the bars shoulder-width apart with your arms straight.",
    },
  ],
  bulgarian_split_squat: [
    BENCH("Stand in front of it and rest the top of your back foot on it."),
  ],
  battle_rope_cardio: [
    { equipment: "battle_rope", usage: "Hold one rope end in each hand." },
  ],
  skipping: [
    {
      equipment: "jump_rope",
      usage: "Use a rope that clears your head when it swings.",
    },
  ],

  // ── Supports ─────────────────────────────────────────────────────────────
  wall_sit: [
    {
      equipment: "wall",
      usage: "A clear stretch of wall to rest your back against.",
    },
  ],
  front_leg_swing: [
    { equipment: "wall", usage: "Hold the wall with one hand for balance." },
  ],
  side_leg_swing: [
    { equipment: "wall", usage: "Hold the wall with one hand for balance." },
  ],
  standing_side_leg_raise: [
    {
      equipment: "wall_or_chair",
      optional: true,
      usage: "Hold it for balance if you need to.",
    },
  ],
  hamstring_curl: [
    {
      equipment: "wall_or_chair",
      optional: true,
      usage: "Hold it for balance if you need to.",
    },
  ],
  standing_hamstring_curl: [
    {
      equipment: "wall_or_chair",
      optional: true,
      usage: "Hold it for balance if you need to.",
    },
  ],
  childs_pose: [
    { equipment: "mat", optional: true, usage: "Kneel on it for comfort." },
  ],
};

/* ────────────────────────────────────────────────────────────────────────── */
/*  Lookups                                                                   */
/* ────────────────────────────────────────────────────────────────────────── */

export function getEquipmentRequirements(
  exerciseId: string,
): EquipmentRequirement[] {
  return EXERCISE_EQUIPMENT[exerciseId] ?? [];
}

export function isWeighted(req: EquipmentRequirement): boolean {
  return Boolean(EQUIPMENT[req.equipment].weight);
}

export function getWeightedRequirements(
  exerciseId: string,
): EquipmentRequirement[] {
  return getEquipmentRequirements(exerciseId).filter(isWeighted);
}

export function hasEquipment(exerciseId: string): boolean {
  return getEquipmentRequirements(exerciseId).length > 0;
}

/** Short label list for cards, e.g. ["Dumbbells", "Flat bench"]. Optional kit is excluded. */
export function requiredEquipmentNames(exerciseId: string): string[] {
  return getEquipmentRequirements(exerciseId)
    .filter((r) => !r.optional)
    .map((r) => EQUIPMENT[r.equipment].name);
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Units & formatting                                                        */
/* ────────────────────────────────────────────────────────────────────────── */

const round = (v: number, dp: number) => {
  const f = 10 ** dp;
  return Math.round(v * f) / f;
};

export function kgToUnit(kg: number, unit: WeightUnit): number {
  return unit === "kg" ? round(kg, 2) : round(kg / KG_PER_LB, 1);
}

export function unitToKg(value: number, unit: WeightUnit): number {
  return unit === "kg" ? round(value, 2) : round(value * KG_PER_LB, 2);
}

export function formatWeight(kg: number, unit: WeightUnit): string {
  return `${round(kgToUnit(kg, unit), 1)} ${unit}`;
}

export interface SessionLoad {
  equipment: EquipmentId;
  /** Weight per implement, in kg. 0 = bodyweight (optional kit used without weight). */
  kg: number;
  /** Implements lifted together. */
  count: number;
}

/** "2 × 8 kg" / "15 kg" / "No weight". */
export function describeLoad(load: SessionLoad, unit: WeightUnit): string {
  if (load.kg <= 0) return "No weight";
  const w = formatWeight(load.kg, unit);
  return load.count > 1 ? `${load.count} × ${w}` : w;
}

export function totalLoadKg(load: SessionLoad): number {
  return Math.max(0, load.kg) * Math.max(1, load.count);
}

/** Volume load = reps × total weight moved per rep. Hold exercises have none. */
export function volumeLiftedKg(
  reps: number,
  load: SessionLoad | null,
): number | null {
  if (!load || load.kg <= 0 || !Number.isFinite(reps) || reps <= 0) return null;
  return Math.round(reps * totalLoadKg(load));
}

export function primaryLoad(
  loads: SessionLoad[] | null | undefined,
): SessionLoad | null {
  return loads?.find((l) => EQUIPMENT[l.equipment]?.weight) ?? null;
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Loadout (what the user selected on the setup screen)                      */
/* ────────────────────────────────────────────────────────────────────────── */

/** kg per implement for each weighted piece of equipment. */
export type Loadout = Partial<Record<EquipmentId, number>>;

export function weightRangeInUnit(spec: WeightSpec, unit: WeightUnit) {
  if (unit === "kg")
    return { min: spec.minKg, max: spec.maxKg, step: spec.stepKg };
  return {
    min: Math.max(1, Math.ceil(spec.minKg / KG_PER_LB)),
    max: Math.floor(spec.maxKg / KG_PER_LB),
    step: spec.stepLb,
  };
}

/** Returns a human message, or null when the weight is acceptable. */
export function validateWeight(
  req: EquipmentRequirement,
  kg: number | null | undefined,
  unit: WeightUnit,
): string | null {
  const spec = EQUIPMENT[req.equipment].weight;
  if (!spec) return null;
  if (kg === null || kg === undefined || !Number.isFinite(kg)) {
    return req.optional
      ? "Enter a weight, or choose “No weight”."
      : "Enter the weight you’ll use.";
  }
  if (kg === 0) return req.optional ? null : "Enter the weight you’ll use.";
  const range = weightRangeInUnit(spec, unit);
  const shown = kgToUnit(kg, unit);
  if (shown < range.min - 1e-6) return `Minimum is ${range.min} ${unit}.`;
  if (shown > range.max + 1e-6) return `Maximum is ${range.max} ${unit}.`;
  return null;
}

export function validateLoadout(
  exerciseId: string,
  loadout: Partial<Record<EquipmentId, number | null>>,
  unit: WeightUnit,
): Partial<Record<EquipmentId, string>> {
  const errors: Partial<Record<EquipmentId, string>> = {};
  for (const req of getWeightedRequirements(exerciseId)) {
    const message = validateWeight(req, loadout[req.equipment], unit);
    if (message) errors[req.equipment] = message;
  }
  return errors;
}

/** Turns a loadout into the list stored with a session summary. */
export function buildSessionLoads(
  exerciseId: string,
  loadout: Loadout,
): SessionLoad[] {
  return getWeightedRequirements(exerciseId).map((req) => ({
    equipment: req.equipment,
    kg: Math.max(0, loadout[req.equipment] ?? 0),
    count: req.count ?? 1,
  }));
}

/** One line per piece of kit worth showing: required kit, plus optional kit the user actually loaded. */
export function equipmentSummary(
  exerciseId: string,
  loadout: Loadout,
  unit: WeightUnit,
): string[] {
  const lines: string[] = [];
  for (const req of getEquipmentRequirements(exerciseId)) {
    const def = EQUIPMENT[req.equipment];
    if (!def.weight) {
      if (!req.optional) lines.push(def.name);
      continue;
    }
    const kg = loadout[req.equipment] ?? 0;
    if (req.optional && kg <= 0) continue;
    lines.push(
      `${def.name} · ${describeLoad({ equipment: req.equipment, kg, count: req.count ?? 1 }, unit)}`,
    );
  }
  return lines;
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  URL + storage                                                             */
/* ────────────────────────────────────────────────────────────────────────── */

const UNIT_KEY = "knyt_weight_unit";
const LOADS_KEY = "knyt_equipment_loads_v1";

export function readWeightUnit(): WeightUnit {
  try {
    return window.localStorage.getItem(UNIT_KEY) === "lb" ? "lb" : "kg";
  } catch {
    return "kg";
  }
}

export function saveWeightUnit(unit: WeightUnit): void {
  try {
    window.localStorage.setItem(UNIT_KEY, unit);
  } catch {
    /* storage unavailable */
  }
}

function readAllStoredLoads(): Record<string, Loadout> {
  try {
    const raw = JSON.parse(window.localStorage.getItem(LOADS_KEY) || "{}");
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  } catch {
    return {};
  }
}

export function saveLoadout(exerciseId: string, loadout: Loadout): void {
  try {
    const all = readAllStoredLoads();
    const clean: Loadout = {};
    for (const req of getWeightedRequirements(exerciseId)) {
      const v = loadout[req.equipment];
      if (typeof v === "number" && Number.isFinite(v) && v >= 0)
        clean[req.equipment] = v;
    }
    all[exerciseId] = clean;
    window.localStorage.setItem(LOADS_KEY, JSON.stringify(all));
  } catch {
    /* storage unavailable */
  }
}

function acceptable(
  req: EquipmentRequirement,
  value: unknown,
): value is number {
  if (typeof value !== "number" || !Number.isFinite(value)) return false;
  const spec = EQUIPMENT[req.equipment].weight;
  if (!spec) return false;
  if (value === 0) return Boolean(req.optional);
  return value >= spec.minKg - 1e-6 && value <= spec.maxKg + 1e-6;
}

/** `dumbbell:8.5,cable:25` (kg). */
export function serializeLoadout(exerciseId: string, loadout: Loadout): string {
  return getWeightedRequirements(exerciseId)
    .map((req) => [req.equipment, loadout[req.equipment]] as const)
    .filter(([, v]) => typeof v === "number" && Number.isFinite(v))
    .map(([id, v]) => `${id}:${round(v as number, 2)}`)
    .join(",");
}

function parseLoadParam(param: string | null): Loadout {
  const out: Loadout = {};
  if (!param) return out;
  for (const part of param.split(",")) {
    const [id, raw] = part.split(":");
    const value = Number(raw);
    if (
      id &&
      raw !== undefined &&
      raw.trim() !== "" &&
      Number.isFinite(value)
    ) {
      out[id as EquipmentId] = value;
    }
  }
  return out;
}

/** Default for a field when nothing else is known. */
export function defaultWeightKg(req: EquipmentRequirement): number {
  const spec = EQUIPMENT[req.equipment].weight;
  if (!spec) return 0;
  return req.optional ? 0 : spec.defaultKg;
}

/**
 * Resolves the weight for every weighted piece of kit in an exercise.
 * Priority: valid URL value → last value used for this exercise → default.
 * It never throws and never blocks, so old links and page refreshes keep working.
 */
export function resolveLoadout(
  exerciseId: string,
  loadParam: string | null,
): Loadout {
  const fromUrl = parseLoadParam(loadParam);
  const stored = readAllStoredLoads()[exerciseId] ?? {};
  const out: Loadout = {};
  for (const req of getWeightedRequirements(exerciseId)) {
    const id = req.equipment;
    if (acceptable(req, fromUrl[id])) out[id] = fromUrl[id];
    else if (acceptable(req, stored[id])) out[id] = stored[id];
    else out[id] = defaultWeightKg(req);
  }
  return out;
}

/** Appends `&load=…` when the exercise has weighted kit; empty string otherwise. */
export function loadQuery(exerciseId: string, loadout: Loadout): string {
  const value = serializeLoadout(exerciseId, loadout);
  return value ? `&load=${encodeURIComponent(value)}` : "";
}
