interface AngleProgressProps {
  value: number;
  label?: string;
}

export function AngleProgress({
  value,
  label = "Movement angle",
}: AngleProgressProps) {
  const has = Number.isFinite(value);

  return (
    <div
      className="mt-3 flex h-[34px] items-center justify-between gap-3 border-t border-white/[.07]"
      aria-label={`${label}: ${has ? value.toFixed(1) : "no reading"} degrees`}
    >
      <span className="min-w-0 truncate text-[10px] font-bold uppercase tracking-[.14em] text-slate-500">{label}</span>
      <span
        data-testid="text-measured-angle"
        className="w-[64px] shrink-0 text-right font-mono text-sm font-bold tabular-nums text-slate-200"
      >
        {has ? `${value.toFixed(1)}°` : "—"}
      </span>
    </div>
  );
}
