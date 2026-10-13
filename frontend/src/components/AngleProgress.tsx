interface AngleProgressProps {
  value: number;
  label?: string;
}

export function AngleProgress({
  value,
  label = "Movement angle",
}: AngleProgressProps) {
  const angle = value;

  return (
    <div className="mt-3 flex items-center justify-between gap-3 border-t border-white/[.07] pt-3" aria-label={`${label}: ${angle.toFixed(1)} degrees`}>
      <span className="text-[10px] font-bold uppercase tracking-[.14em] text-slate-500">{label}</span>
      <span data-testid="text-measured-angle" className="font-mono text-sm font-bold tabular-nums text-slate-200">{angle.toFixed(1)}°</span>
    </div>
  );
}
