import React from "react";

function fmt(n) {
  return new Intl.NumberFormat("en-US").format(Math.round(n || 0));
}

function Delta({ value, invert = false }) {
  if (value === null || value === undefined) return <span className="text-muted-foreground">—</span>;
  if (value === 0) return <span className="text-muted-foreground">0%</span>;
  const up = value > 0;
  // For burned area a rise is not "good", so the color marks direction only.
  const tone = up ? "text-crimson" : "text-sage";
  return (
    <span className={tone}>
      {up ? "+" : ""}{value}%
    </span>
  );
}

// Year-by-year comparison: change against the previous year and against the
// window average, so "this year was high" is a measurement, not an impression.
export default function YearComparisonTable({ yearComparison }) {
  const rows = (yearComparison || []).slice().sort((a, b) => b.year - a.year);
  if (!rows.length) return null;

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs sm:text-sm">
        <thead>
          <tr className="border-b border-border text-left text-[11px] uppercase tracking-wider text-muted-foreground">
            <th className="py-2 pr-3 font-sans font-semibold">Year</th>
            <th className="py-2 px-2 text-right font-sans font-semibold">Fires</th>
            <th className="py-2 px-2 text-right font-sans font-semibold">vs prior yr</th>
            <th className="py-2 px-2 text-right font-sans font-semibold">Hectares</th>
            <th className="py-2 px-2 text-right font-sans font-semibold">vs prior yr</th>
            <th className="py-2 px-2 text-right font-sans font-semibold">Ha / fire</th>
            <th className="py-2 pl-2 text-right font-sans font-semibold">vs avg</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.year} className="border-b border-border/60">
              <td className="py-2 pr-3 font-sans font-semibold text-foreground">{r.year}</td>
              <td className="py-2 px-2 text-right text-foreground">{fmt(r.count)}</td>
              <td className="py-2 px-2 text-right"><Delta value={r.count_change_pct} /></td>
              <td className="py-2 px-2 text-right text-foreground">{fmt(r.hectares)}</td>
              <td className="py-2 px-2 text-right"><Delta value={r.hectares_change_pct} /></td>
              <td className="py-2 px-2 text-right text-muted-foreground">{fmt(r.hectares_per_fire)}</td>
              <td className="py-2 pl-2 text-right"><Delta value={r.count_vs_avg_pct} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}