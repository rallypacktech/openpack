import { base44 } from "@/api/base44Client";
import { COUNTRY_NAMES } from "@/lib/wildfireCountries";

// The reporting window every coverage claim is measured against.
export const AUDIT_YEARS = [2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026];

// How much of 2016–2026 an audit run has actually researched for a country.
export function auditCoverageOf(code, audit) {
  const entry = audit?.countries?.[code];
  const done = entry?.done_years || [];
  const missing = AUDIT_YEARS.filter((y) => !done.includes(y));
  return {
    done,
    missing,
    audited: done.length,
    complete: missing.length === 0,
    lastPullAt: entry?.last_pulled_at || null,
  };
}

// Covered means every one of the 11 years has been researched — incident
// counts no longer decide it. A country with records but unaudited years is
// partial, because its silence for those years is unverified.
export function coverageStatus(code, incidentsEntry, audit) {
  const { audited, complete } = auditCoverageOf(code, audit);
  if (complete) return { key: "covered", label: "Covered", className: "bg-green-100 text-green-800" };
  const hasIncidents = (incidentsEntry?.count || 0) > 0;
  if (audited === 0 && !hasIncidents) {
    return { key: "missing", label: "Missing", className: "bg-red-100 text-red-800" };
  }
  return { key: "partial", label: "Partial", className: "bg-amber-100 text-amber-800" };
}

// The whole pilot pipeline for one country: queue its 2016–2026 country-years,
// research them in resumable batches (duplicates against the existing dataset
// are skipped by the function), then screen what came back so a human can
// review it. Nothing is imported here.
export async function runCountryAudit({ code, onProgress }) {
  const name = COUNTRY_NAMES[code] || code;

  onProgress?.(`Queuing 2016–2026 research for ${name}…`);
  const startRes = await base44.functions.invoke("runWildfireAudit", {
    action: "start",
    scope: "multi_year",
    stage: "expand",
    countries: [code],
    label: `2016–2026 country audit — ${name}`,
  });
  const started = startRes.data || {};
  if (!started.run_id) throw new Error(started.error || "The audit run could not be created");

  let finished = false;
  for (let pass = 1; pass <= 8 && !finished; pass++) {
    onProgress?.(`${name} — researching country-years (pass ${pass})…`);
    const res = await base44.functions.invoke("runWildfireAudit", {
      action: "process",
      run_id: started.run_id,
      batch_size: 4,
    });
    finished = !!(res.data || {}).done;
  }

  onProgress?.(`Validating the ${name} findings…`);
  const [candRes, failedRes] = await Promise.all([
    base44.entities.WildfireAuditCandidate.filter({ run_id: started.run_id }, { limit: 300 }),
    base44.entities.WildfireAuditTask.filter({ run_id: started.run_id, status: "failed" }, { limit: 50 }),
  ]);
  const rows = candRes.items || [];
  const byYear = {};
  for (const c of rows) byYear[c.year] = (byYear[c.year] || 0) + 1;

  return {
    runId: started.run_id,
    name,
    tasksCreated: started.tasks_created ?? 0,
    candidateTotal: rows.length,
    byYear: Object.keys(byYear)
      .map(Number)
      .sort((a, b) => a - b)
      .map((year) => ({ year, found: byYear[year] })),
    sourced: rows.filter((c) => !!c.source_url).length,
    withHectares: rows.filter((c) => Number(c.hectares_burned) > 0).length,
    withRegion: rows.filter((c) => !!c.admin1_name).length,
    failedYears: (failedRes.items || []).map((t) => t.year),
  };
}