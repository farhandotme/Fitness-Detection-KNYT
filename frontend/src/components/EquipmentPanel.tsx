import { useEffect, useState, type ComponentType } from "react";
import {
  Armchair,
  BrickWall,
  Cable,
  Check,
  Dumbbell,
  Grip,
  Link2,
  Minus,
  Plus,
  Ruler,
  Scale,
  Waypoints,
  Camera,
} from "lucide-react";
import {
  EQUIPMENT,
  formatWeight,
  isWeighted,
  kgToUnit,
  unitToKg,
  weightRangeInUnit,
  type EquipmentId,
  type EquipmentRequirement,
  type WeightUnit,
} from "@/config/equipment";
import { cn } from "@/lib/utils";

const ICONS: Record<EquipmentId, ComponentType<{ className?: string }>> = {
  dumbbell: Dumbbell,
  cable: Cable,
  bench: Armchair,
  parallel_bars: Grip,
  battle_rope: Waypoints,
  jump_rope: Link2,
  wall: BrickWall,
  wall_or_chair: BrickWall,
  mat: Ruler,
};

export function EquipmentIcon({ id, className }: { id: EquipmentId; className?: string }) {
  const Icon = ICONS[id] ?? Dumbbell;
  return <Icon className={className} />;
}

/** Compact chips for exercise cards. Optional kit is left out on purpose. */
export function EquipmentChips({ names, className }: { names: string[]; className?: string }) {
  if (!names.length) return null;
  return (
    <>
      {names.map((name) => (
        <span
          key={name}
          className={cn(
            "inline-flex items-center gap-1 rounded-md bg-primary/10 px-2.5 py-1 text-xs font-semibold uppercase tracking-wider text-primary",
            className,
          )}
        >
          <Dumbbell className="h-3 w-3" />
          {name}
        </span>
      ))}
    </>
  );
}

/* ────────────────────────────────────────────────────────────────────────── */

function UnitToggle({ unit, onChange }: { unit: WeightUnit; onChange: (u: WeightUnit) => void }) {
  return (
    <div role="group" aria-label="Weight unit" className="inline-flex rounded-lg border border-border bg-background/60 p-0.5">
      {(["kg", "lb"] as const).map((u) => (
        <button
          key={u}
          type="button"
          onClick={() => onChange(u)}
          aria-pressed={unit === u}
          data-testid={`button-unit-${u}`}
          className={cn(
            "rounded-md px-3 py-1 font-mono text-xs font-bold uppercase tracking-widest transition",
            unit === u ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {u}
        </button>
      ))}
    </div>
  );
}

function WeightField({
  req,
  kg,
  unit,
  error,
  onChange,
}: {
  req: EquipmentRequirement;
  kg: number | null;
  unit: WeightUnit;
  error: string | null;
  onChange: (kg: number | null) => void;
}) {
  const def = EQUIPMENT[req.equipment];
  const spec = def.weight!;
  const range = weightRangeInUnit(spec, unit);
  const count = req.count ?? 1;
  const bodyweight = kg === 0;

  // The input keeps its own text so partial typing ("1." / "") never fights the stored number.
  const shownFromKg = kg === null || bodyweight ? "" : String(kgToUnit(kg, unit));
  const [draft, setDraft] = useState<string>(shownFromKg);
  useEffect(() => {
    // Re-sync only when the value changed from outside the field (chips, steppers, unit toggle).
    // Typing "8." or "8.50" must not be rewritten while the number it represents is unchanged.
    const text = draft.trim().replace(",", ".");
    const parsed = Number(text);
    const draftKg = text === "" || !Number.isFinite(parsed) ? null : unitToKg(parsed, unit);
    const same = draftKg === null ? kg === null || kg === 0 : kg !== null && Math.abs(draftKg - kg) < 0.006;
    if (!same) setDraft(shownFromKg);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kg, unit]);

  const commit = (text: string) => {
    setDraft(text);
    const trimmed = text.trim().replace(",", ".");
    if (trimmed === "") return onChange(null);
    const parsed = Number(trimmed);
    onChange(Number.isFinite(parsed) && parsed >= 0 ? unitToKg(parsed, unit) : null);
  };

  const stepBy = (dir: 1 | -1) => {
    const current = kg === null || bodyweight ? (dir === 1 ? range.min - range.step : range.min) : kgToUnit(kg, unit);
    const next = Math.min(range.max, Math.max(range.min, Math.round((current + dir * range.step) * 100) / 100));
    onChange(unitToKg(next, unit));
  };

  const total = kg !== null && kg > 0 && count > 1 ? kg * count : null;

  return (
    <div className="mt-4 space-y-3">
      <div className="flex items-center justify-between">
        <label htmlFor={`weight-${req.equipment}`} className="flex items-center gap-2 text-xs font-bold uppercase tracking-[.16em] text-muted-foreground">
          <Scale className="h-4 w-4" />
          {spec.label}
        </label>
        <span className="font-mono text-[10px] uppercase tracking-widest text-primary/70">
          {range.min}–{range.max} {unit}
        </span>
      </div>

      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-label={`Decrease ${spec.label}`}
          onClick={() => stepBy(-1)}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-border bg-secondary text-muted-foreground transition hover:border-primary/45 hover:text-primary"
        >
          <Minus className="h-4 w-4" />
        </button>
        <div className="relative flex-1">
          <input
            id={`weight-${req.equipment}`}
            data-testid={`input-weight-${req.equipment}`}
            type="text"
            inputMode="decimal"
            autoComplete="off"
            value={draft}
            placeholder={bodyweight ? "No weight" : "0"}
            aria-invalid={Boolean(error)}
            aria-describedby={error ? `weight-error-${req.equipment}` : undefined}
            onChange={(e) => {
              const text = e.target.value;
              if (/^[0-9]*[.,]?[0-9]{0,2}$/.test(text)) commit(text);
            }}
            className={cn(
              "h-12 w-full rounded-xl border bg-card px-4 pr-14 text-center font-mono text-xl font-bold text-foreground outline-none transition focus:ring-2",
              error ? "border-destructive focus:border-destructive focus:ring-destructive/20" : "border-input focus:border-primary focus:ring-primary/15",
            )}
          />
          <span className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2 font-mono text-xs uppercase tracking-widest text-muted-foreground">
            {unit}
          </span>
        </div>
        <button
          type="button"
          aria-label={`Increase ${spec.label}`}
          onClick={() => stepBy(1)}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-border bg-secondary text-muted-foreground transition hover:border-primary/45 hover:text-primary"
        >
          <Plus className="h-4 w-4" />
        </button>
      </div>

      <div className="flex flex-wrap gap-2">
        {req.optional && (
          <button
            type="button"
            onClick={() => onChange(0)}
            aria-pressed={bodyweight}
            data-testid={`chip-no-weight-${req.equipment}`}
            className={cn(
              "rounded-full border px-3 py-1 text-xs font-bold transition",
              bodyweight ? "border-primary bg-primary/15 text-primary" : "border-border bg-secondary/60 text-muted-foreground hover:border-primary/40 hover:text-primary",
            )}
          >
            No weight
          </button>
        )}
        {spec.presets[unit].map((preset) => {
          const presetKg = unitToKg(preset, unit);
          const active = kg !== null && Math.abs(kg - presetKg) < 0.011;
          return (
            <button
              key={preset}
              type="button"
              onClick={() => onChange(presetKg)}
              aria-pressed={active}
              className={cn(
                "rounded-full border px-3 py-1 font-mono text-xs font-bold transition",
                active ? "border-primary bg-primary/15 text-primary" : "border-border bg-secondary/60 text-muted-foreground hover:border-primary/40 hover:text-primary",
              )}
            >
              {preset}
            </button>
          );
        })}
      </div>

      {error ? (
        <p id={`weight-error-${req.equipment}`} role="alert" className="text-xs font-semibold text-destructive">
          {error}
        </p>
      ) : total !== null ? (
        <p className="text-xs text-muted-foreground">
          Total load: <span className="font-mono font-bold text-foreground">{count} × {formatWeight(kg!, unit)} = {formatWeight(total, unit)}</span>
        </p>
      ) : bodyweight ? (
        <p className="text-xs text-muted-foreground">Bodyweight only — you can add weight later.</p>
      ) : null}
    </div>
  );
}

export function EquipmentPanel({
  requirements,
  loadout,
  unit,
  errors,
  onUnitChange,
  onWeightChange,
}: {
  requirements: EquipmentRequirement[];
  loadout: Partial<Record<EquipmentId, number | null>>;
  unit: WeightUnit;
  errors: Partial<Record<EquipmentId, string>>;
  onUnitChange: (u: WeightUnit) => void;
  onWeightChange: (id: EquipmentId, kg: number | null) => void;
}) {
  if (!requirements.length) return null;
  const anyWeighted = requirements.some(isWeighted);
  const required = requirements.filter((r) => !r.optional).length;

  return (
    <section
      data-testid="panel-equipment"
      aria-labelledby="equipment-heading"
      className="mb-6 rounded-3xl border border-card-border bg-card p-6 shadow-sm md:p-8"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
        <div>
          <h3 id="equipment-heading" className="flex items-center gap-2.5 text-xl font-bold tracking-tight">
            <Dumbbell className="h-5 w-5 text-primary" />
            Equipment
          </h3>
          <p className="mt-1 text-sm text-muted-foreground">
            {required === 0
              ? "Nothing here is required — these just make the exercise easier."
              : required === requirements.length
                ? `You'll need ${required} item${required === 1 ? "" : "s"} for this exercise.`
                : `${required} required item${required === 1 ? "" : "s"}; the rest are optional.`}
          </p>
        </div>
        {anyWeighted && <UnitToggle unit={unit} onChange={onUnitChange} />}
      </div>

      <ul className="mt-5 space-y-4">
        {requirements.map((req) => {
          const def = EQUIPMENT[req.equipment];
          return (
            <li key={req.equipment} data-testid={`equipment-${req.equipment}`} className="rounded-2xl border border-border bg-background/60 p-4">
              <div className="flex items-start gap-3.5">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                  <EquipmentIcon id={req.equipment} className="h-5 w-5" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h4 className="font-display text-base font-extrabold tracking-tight">
                      {req.count && req.count > 1 ? `${req.count} × ` : ""}
                      {def.name}
                    </h4>
                    <span
                      className={cn(
                        "rounded-full px-2 py-0.5 text-[10px] font-black uppercase tracking-widest",
                        req.optional ? "bg-secondary text-muted-foreground" : "bg-accent/15 text-accent",
                      )}
                    >
                      {req.optional ? "Optional" : "Required"}
                    </span>
                  </div>
                  <p className="mt-1 text-sm leading-snug text-muted-foreground">{req.usage}</p>
                  {req.cameraVerified && (
                    <p className="mt-2 inline-flex items-center gap-1.5 text-xs font-semibold text-primary">
                      <Camera className="h-3.5 w-3.5" /> Verified by the camera during your session
                    </p>
                  )}
                </div>
                {!isWeighted(req) && <Check className="mt-1 h-4 w-4 shrink-0 text-primary/60" aria-hidden />}
              </div>
              {isWeighted(req) && (
                <WeightField
                  req={req}
                  kg={loadout[req.equipment] ?? null}
                  unit={unit}
                  error={errors[req.equipment] ?? null}
                  onChange={(kg) => onWeightChange(req.equipment, kg)}
                />
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
