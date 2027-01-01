import React from "react";
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend } from "recharts";
import { CAUSE_BUCKETS, CAUSE_COLORS } from "@/lib/causeColors";

function fmt(n) {
  return new Intl.NumberFormat("en-US").format(Math.round(n || 0));
}

function CauseTooltip({ active, payload, label }) {
  if (!active || !payload?.length) return null;
  const rows = payload.filter((p) => p.value > 0);
  const total = rows.reduce((s, p) => s + p.value, 0);
  return (
    <div className="bg-card border border-border rounded shadow-lg p-3 text-xs max-w-[220px]">
      <div className="font-bold text-foreground mb-1">{label} — {fmt(total)} fires</div>
      {rows.map((p) => (
        <div key={p.dataKey} className="flex items-center gap-1.5 text-muted-foreground">
          <span className="w-2 h-2 rounded-sm flex-shrink-0" style={{ background: p.color }} />
          <span className="flex-1 truncate">{p.dataKey}</span>
          <span className="text-foreground font-medium">{fmt(p.value)}</span>
        </div>
      ))}
    </div>
  );
}

// How the cause mix moves across the years — the stacked companion to the pie,
// which can only ever show one aggregate.
export default function CauseByYearChart({ causeByYear }) {
  const data = (causeByYear || []).slice().sort((a, b) => a.year - b.year);
  if (!data.length) return null;
  const buckets = CAUSE_BUCKETS.filter((b) => data.some((d) => d[b] > 0));

  return (
    <div className="w-full h-[360px]">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 4 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
          <XAxis dataKey="year" tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} />
          <YAxis tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} tickFormatter={fmt} />
          <Tooltip content={<CauseTooltip />} cursor={{ fill: "rgba(0,0,0,0.03)" }} />
          <Legend wrapperStyle={{ fontSize: 11, lineHeight: "16px" }} />
          {buckets.map((b, i) => (
            <Bar
              key={b}
              dataKey={b}
              stackId="causes"
              fill={CAUSE_COLORS[b]}
              radius={i === buckets.length - 1 ? [3, 3, 0, 0] : undefined}
            />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}