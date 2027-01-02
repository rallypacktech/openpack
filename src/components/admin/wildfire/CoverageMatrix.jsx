import React, { useMemo, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Calendar, Clock, RefreshCw } from "lucide-react";
import { ALL_COUNTRIES, SOURCE_LABELS } from "@/lib/wildfireCountries";
import { AUDIT_YEARS, auditCoverageOf, coverageStatus } from "@/lib/wildfireAuditPull";

const FILTERS = [
  { key: "all", label: "All" },
  { key: "missing", label: "Missing" },
  { key: "partial", label: "Partial" },
  { key: "covered", label: "Covered" },
];

function timeAgo(d) {
  if (!d) return "never";
  const diff = Date.now() - new Date(d).getTime();
  if (isNaN(diff)) return "never";
  const hrs = Math.floor(diff / 3600000);
  if (hrs < 1) return "just now";
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

// The later of two ISO timestamps (either may be missing).
function latestPull(a, b) {
  if (!a) return b || null;
  if (!b) return a;
  return new Date(b) > new Date(a) ? b : a;
}

const STATUS_CLASS = {
  missing: "bg-red-100 text-red-800",
  partial: "bg-amber-100 text-amber-800",
  covered: "bg-green-100 text-green-800",
};

const SOURCE_CLASS = {
  COPERNICUS_EFFIS: "bg-blue-100 text-blue-800",
  NIFC: "bg-amber-100 text-amber-800",
  NASA_FIRMS: "bg-purple-100 text-purple-800",
  CAL_FIRE: "bg-red-100 text-red-800",
  INCIWEB: "bg-green-100 text-green-800",
  GFW: "bg-emerald-100 text-emerald-800",
  MANUAL: "bg-fuchsia-100 text-fuchsia-800",
};

// Per-country coverage: what is recorded year by year, when it was last
// pulled, and which country-years are still empty — the state an operator
// needs before deciding what to pull next.
export default function CoverageMatrix({ stats, audit, onPullCountry, busy }) {
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");

  const coverageYears = stats?.coverage_years || [];
  const byCountry = stats?.by_country || {};

  const rows = useMemo(() => {
    return ALL_COUNTRIES.map((c) => {
      const entry = byCountry[c.code];
      const auditInfo = auditCoverageOf(c.code, audit);
      return {
        code: c.code,
        name: c.name,
        count: entry?.count || 0,
        coverage: entry?.coverage || {},
        sources: entry?.sources || [],
        // Whichever happened later: an incident import or an audit pull. An audit
        // that only produced candidates used to leave this blank ("never") right
        // after the operator had pulled the country.
        last_refresh: latestPull(stats?.last_refresh?.[c.code], auditInfo.lastPullAt),
        audited: auditInfo.audited,
        missingYears: auditInfo.missing,
        status: coverageStatus(c.code, entry, audit).key,
      };
    });
  }, [byCountry, coverageYears, stats, audit]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter((r) => {
      if (filter !== "all" && r.status !== filter) return false;
      if (q && !r.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [rows, filter, query]);

  const auditTitle = (row) =>
    row.missingYears.length === 0
      ? `All ${AUDIT_YEARS.length} years researched`
      : `Not yet audited: ${row.missingYears.join(", ")}`;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm flex items-center gap-2">
          <Calendar className="w-4 h-4" /> Country coverage
        </CardTitle>
        <p className="text-xs text-gray-500">
          A country is Covered only when every year from 2016 to 2026 has been researched by an audit run. Incident
          counts alone no longer decide status — a country with records but unaudited years is Partial.
        </p>
        <div className="flex flex-wrap items-center gap-2 pt-2">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              onClick={() => setFilter(f.key)}
              className={`px-2.5 py-1 rounded text-xs font-medium transition-colors ${
                filter === f.key ? "bg-gray-900 text-white" : "bg-gray-100 text-gray-600 hover:bg-gray-200"
              }`}
            >
              {f.label}
            </button>
          ))}
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter by country…"
            className="h-7 text-xs w-[180px] ml-auto"
          />
          <span className="text-xs text-gray-400">{visible.length} shown</span>
        </div>
      </CardHeader>
      <CardContent>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b text-left text-gray-500">
                <th className="py-2 pr-3 sticky left-0 bg-white">Country</th>
                <th className="py-2 px-2">Status</th>
                <th className="py-2 px-2 text-center">Audited</th>
                {coverageYears.map((y) => <th key={y} className="py-2 px-1.5 text-center">{y}</th>)}
                <th className="py-2 px-2 text-right">Total</th>
                <th className="py-2 px-2">Source</th>
                <th className="py-2 pl-3 pr-2">Last pull</th>
                <th className="py-2 px-2"></th>
              </tr>
            </thead>
            <tbody>
              {visible.map((row) => (
                <tr key={row.code} className="border-b hover:bg-gray-50">
                  <td className="py-1.5 pr-3 font-medium text-gray-900 sticky left-0 bg-white whitespace-nowrap">{row.name}</td>
                  <td className="py-1.5 px-2">
                    <span className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${STATUS_CLASS[row.status]}`}>
                      {row.status}
                    </span>
                  </td>
                  <td
                    className={`py-1.5 px-2 text-center whitespace-nowrap ${
                      row.missingYears.length === 0 ? "text-green-700 font-medium" : row.audited > 0 ? "text-amber-700" : "text-red-400"
                    }`}
                    title={auditTitle(row)}
                  >
                    {row.audited}/{AUDIT_YEARS.length}
                  </td>
                  {coverageYears.map((y) => {
                    const v = row.coverage[y] || 0;
                    return (
                      <td key={y} className={`py-1.5 px-1.5 text-center ${v === 0 ? "text-red-300" : "text-gray-700"}`}>
                        {v === 0 ? "0" : v}
                      </td>
                    );
                  })}
                  <td className="py-1.5 px-2 text-right text-gray-900 font-medium">{row.count}</td>
                  <td className="py-1.5 px-2">
                    <div className="flex flex-wrap gap-0.5 max-w-[140px]">
                      {row.sources.length === 0 ? (
                        <span className="text-gray-300 text-[10px]">—</span>
                      ) : row.sources.map((src) => (
                        <span
                          key={src}
                          className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${SOURCE_CLASS[src] || "bg-gray-100 text-gray-600"}`}
                          title={SOURCE_LABELS[src] || src}
                        >
                          {SOURCE_LABELS[src] || src}
                        </span>
                      ))}
                    </div>
                  </td>
                  <td className="py-1.5 pl-3 pr-2 text-gray-500 whitespace-nowrap" title={row.last_refresh || "Never pulled"}>
                    <Clock className="w-3 h-3 inline mr-1 text-gray-400" />
                    {timeAgo(row.last_refresh)}
                  </td>
                  <td className="py-1.5 px-2">
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 px-2 text-xs"
                      disabled={!!busy}
                      onClick={() => onPullCountry?.(row.code)}
                      title={
                        row.missingYears.length > 0
                          ? `Audit the ${row.missingYears.length} missing years (2016–2026)`
                          : "Re-audit 2016–2026"
                      }
                    >
                      {busy === `row-${row.code}` ? <RefreshCw className="w-3 h-3 animate-spin" /> : "Pull"}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}