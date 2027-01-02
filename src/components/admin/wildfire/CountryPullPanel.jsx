import React, { useMemo, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Check, ChevronsUpDown, Download, Globe, RefreshCw, AlertCircle, Clock } from "lucide-react";
import { ALL_COUNTRIES, COUNTRY_NAMES, isEffisCountry } from "@/lib/wildfireCountries";
import { AUDIT_YEARS, auditCoverageOf, coverageStatus, runCountryAudit } from "@/lib/wildfireAuditPull";

// Manual, country-by-country wildfire audit.
//
// Pull now runs the same pipeline the 2016–2026 pilot used: queue every
// country-year, research it in resumable batches (duplicates against the
// existing dataset are skipped), then screen what came back so a human can
// review it. Nothing is imported here.

function timeAgo(d) {
  if (!d) return "never";
  const diff = Date.now() - new Date(d).getTime();
  if (isNaN(diff)) return "never";
  const hrs = Math.floor(diff / 3600000);
  if (hrs < 1) return "just now";
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

export default function CountryPullPanel({ stats, audit, onPulled }) {
  const [country, setCountry] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");

  const byCountry = stats?.by_country || {};

  const summary = useMemo(() => {
    const counts = { covered: 0, partial: 0, missing: 0 };
    for (const c of ALL_COUNTRIES) {
      counts[coverageStatus(c.code, byCountry[c.code], audit).key]++;
    }
    return counts;
  }, [byCountry, audit]);

  const selected = country ? { code: country, name: COUNTRY_NAMES[country] } : null;
  const selectedStatus = country ? coverageStatus(country, byCountry[country], audit) : null;
  const selectedAudit = country ? auditCoverageOf(country, audit) : null;
  const selectedLastRefresh = country ? stats?.last_refresh?.[country] : null;
  const feed = country ? (isEffisCountry(country) ? "EFFIS (Copernicus)" : "Global research feed") : null;

  const runPull = async () => {
    if (!country) return;
    setBusy(true);
    setResult(null);
    setError("");
    try {
      const out = await runCountryAudit({ code: country, onProgress: setProgress });
      setResult(out);
      await onPulled?.();
    } catch (e) {
      setError(e?.response?.data?.error || e?.message || "The audit could not be completed");
    } finally {
      setProgress("");
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm flex items-center gap-2">
          <Download className="w-4 h-4" /> Audit wildfire data by country
        </CardTitle>
        <p className="text-xs text-gray-500">
          Pulls all eleven years from 2016 to 2026: queues each country-year, researches it, skips anything already in
          the dataset, then screens the findings. Nothing enters the dataset until you approve it in the Audits tab.
        </p>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
            <PopoverTrigger asChild>
              <Button variant="outline" size="sm" role="combobox" className="justify-between w-[220px] font-normal">
                <span className="truncate">{selected ? selected.name : "Select a country…"}</span>
                <ChevronsUpDown className="w-3.5 h-3.5 ml-2 opacity-50 flex-shrink-0" />
              </Button>
            </PopoverTrigger>
            <PopoverContent className="p-0 w-[260px]" align="start">
              <Command>
                <CommandInput placeholder="Search 192 countries…" />
                <CommandList>
                  <CommandEmpty>No country found.</CommandEmpty>
                  <CommandGroup>
                    {ALL_COUNTRIES.map((c) => (
                      <CommandItem
                        key={c.code}
                        value={`${c.name} ${c.code}`}
                        onSelect={() => {
                          setCountry(c.code);
                          setPickerOpen(false);
                          setResult(null);
                          setError("");
                        }}
                      >
                        <Check className={`w-3.5 h-3.5 mr-2 ${country === c.code ? "opacity-100" : "opacity-0"}`} />
                        <span className="flex-1 truncate">{c.name}</span>
                        <span className={`text-[10px] px-1.5 py-0.5 rounded ${coverageStatus(c.code, byCountry[c.code], audit).className}`}>
                          {auditCoverageOf(c.code, audit).audited}/{AUDIT_YEARS.length}
                        </span>
                      </CommandItem>
                    ))}
                  </CommandGroup>
                </CommandList>
              </Command>
            </PopoverContent>
          </Popover>

          <Button size="sm" onClick={runPull} disabled={!country || busy}>
            {busy ? <><RefreshCw className="w-4 h-4 mr-1 animate-spin" /> Auditing…</> : <><Download className="w-4 h-4 mr-1" /> Pull 2016–2026</>}
          </Button>
        </div>

        {selected && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-gray-600">
            <span className="flex items-center gap-1.5">
              <Globe className="w-3.5 h-3.5 text-gray-400" /> {feed}
            </span>
            <span className="flex items-center gap-1.5">
              Status:
              <Badge variant="secondary" className={`${selectedStatus.className} text-[10px]`}>{selectedStatus.label}</Badge>
            </span>
            <span title={selectedAudit.missing.length ? `Not audited: ${selectedAudit.missing.join(", ")}` : "All years researched"}>
              {selectedAudit.audited}/{AUDIT_YEARS.length} years audited
            </span>
            <span>{byCountry[country]?.count || 0} incidents recorded</span>
            <span className="flex items-center gap-1">
              <Clock className="w-3 h-3 text-gray-400" /> last pull {timeAgo(selectedLastRefresh)}
            </span>
          </div>
        )}

        {progress && (
          <div className="text-xs text-blue-700 bg-blue-50 border border-blue-200 rounded px-3 py-2 flex items-center gap-2">
            <RefreshCw className="w-3.5 h-3.5 animate-spin" /> {progress}
          </div>
        )}

        {error && (
          <div className="text-xs rounded px-3 py-2 border bg-red-50 border-red-200 text-red-800 flex items-start gap-2">
            <AlertCircle className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" /> <span>{error}</span>
          </div>
        )}

        {result && (
          <div className="rounded border border-green-200 bg-green-50 px-3 py-2 space-y-1.5 text-xs text-green-900">
            <div className="flex items-center gap-2 font-medium">
              <Check className="w-3.5 h-3.5 flex-shrink-0" />
              {result.tasksCreated > 0
                ? `${result.name}: ${result.tasksCreated} country-years researched, ${result.candidateTotal} candidates found`
                : `${result.name}: every year 2016–2026 was already researched — no new country-years queued`}
            </div>
            {result.byYear.length > 0 && (
              <div className="flex flex-wrap gap-x-3 gap-y-1 text-green-800">
                {result.byYear.map((y) => (
                  <span key={y.year}>{y.year}: {y.found}</span>
                ))}
              </div>
            )}
            {result.candidateTotal > 0 && (
              <div className="text-green-800">
                Screened: {result.sourced}/{result.candidateTotal} sourced, {result.withHectares} with a burned area,{" "}
                {result.withRegion} with a region.
              </div>
            )}
            {result.failedYears.length > 0 && (
              <div className="text-amber-800 flex items-start gap-1.5">
                <AlertCircle className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
                Years that failed and can be pulled again: {result.failedYears.join(", ")}
              </div>
            )}
            {result.candidateTotal > 0 && (
              <div className="text-green-700">
                Review these in the Audits tab — approving a candidate is what creates the incident.
              </div>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3 pt-2 border-t text-xs">
          <span className="font-medium text-gray-600">Coverage across {ALL_COUNTRIES.length} countries:</span>
          <span className="flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-green-500" /> {summary.covered} covered
          </span>
          <span className="flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-amber-500" /> {summary.partial} partial
          </span>
          <span className="flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-red-500" /> {summary.missing} missing
          </span>
          <span className="text-gray-400">Covered = all {AUDIT_YEARS.length} years audited</span>
        </div>
      </CardContent>
    </Card>
  );
}