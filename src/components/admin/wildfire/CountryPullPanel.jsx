import React, { useMemo, useState } from "react";
import { base44 } from "@/api/base44Client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Check, ChevronsUpDown, Download, Globe, RefreshCw, AlertCircle, Clock } from "lucide-react";
import { ALL_COUNTRIES, COUNTRY_NAMES, isEffisCountry } from "@/lib/wildfireCountries";

// Manual, country-by-country wildfire pull.
//
// One country, one year window, one button — and every batch reports what it
// actually did. The previous version buried the controls in two parallel
// dropdowns that only listed countries with zero data, so re-pulling a country
// that was merely out of date was impossible.

const SCOPES = [
  { value: "10", label: "Last 10 years", batches: [1, 2, 3] },
  { value: "5", label: "Last 5 years", batches: [1, 2, 3] },
  { value: "1", label: "Current year only", batches: [1] },
];

function statusOf(entry, coverageYears) {
  if (!entry || !entry.count) return { key: "missing", label: "No data", className: "bg-red-100 text-red-800" };
  const window = (coverageYears || []).filter((y) => y >= 2016);
  const filled = window.filter((y) => (entry.coverage?.[y] || 0) > 0).length;
  if (filled >= window.length - 1) return { key: "covered", label: "Covered", className: "bg-green-100 text-green-800" };
  if (filled === 0) return { key: "missing", label: "No recent data", className: "bg-red-100 text-red-800" };
  return { key: "partial", label: "Partial", className: "bg-amber-100 text-amber-800" };
}

function timeAgo(d) {
  if (!d) return "never";
  const diff = Date.now() - new Date(d).getTime();
  if (isNaN(diff)) return "never";
  const hrs = Math.floor(diff / 3600000);
  if (hrs < 1) return "just now";
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

export default function CountryPullPanel({ stats, onPulled }) {
  const [country, setCountry] = useState("");
  const [scope, setScope] = useState("10");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [results, setResults] = useState([]);

  const coverageYears = stats?.coverage_years || [];
  const byCountry = stats?.by_country || {};

  const summary = useMemo(() => {
    const counts = { covered: 0, partial: 0, missing: 0 };
    for (const c of ALL_COUNTRIES) {
      counts[statusOf(byCountry[c.code], coverageYears).key]++;
    }
    return counts;
  }, [byCountry, coverageYears]);

  const selected = country ? { code: country, name: COUNTRY_NAMES[country] } : null;
  const selectedStatus = country ? statusOf(byCountry[country], coverageYears) : null;
  const selectedLastRefresh = country ? stats?.last_refresh?.[country] : null;
  const feed = country ? (isEffisCountry(country) ? "EFFIS (Copernicus)" : "Global research feed") : null;

  const runPull = async () => {
    if (!country) return;
    const scopeCfg = SCOPES.find((s) => s.value === scope) || SCOPES[0];
    const fnName = isEffisCountry(country) ? "fetchEFFISHistory" : "fetchWildfireHistory";
    setBusy(true);
    setResults([]);
    const lines = [];

    for (const batch of scopeCfg.batches) {
      setProgress(`${COUNTRY_NAMES[country]} — batch ${batch} of ${scopeCfg.batches.length}…`);
      try {
        const r = await base44.functions.invoke(fnName, {
          country_code: country,
          years_back: Number(scope),
          batch,
        });
        const data = r.data || {};
        if (data.error) {
          lines.push({ ok: false, text: `Batch ${batch} (${data.years || "range"}): ${data.error}` });
        } else {
          const dupes = data.duplicates_skipped ? `, ${data.duplicates_skipped} already recorded` : "";
          lines.push({
            ok: true,
            text: `Batch ${batch} (${data.years || "range"}): ${data.incidents_created ?? 0} new${dupes}`,
          });
        }
      } catch (e) {
        const msg = e?.response?.data?.error || e?.message || "Request failed";
        lines.push({ ok: false, text: `Batch ${batch}: ${msg}` });
      }
      setResults([...lines]);
    }

    setProgress("");
    setBusy(false);
    await onPulled?.();
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm flex items-center gap-2">
          <Download className="w-4 h-4" /> Pull wildfire data by country
        </CardTitle>
        <p className="text-xs text-gray-500">
          Choose a country and a year window. EFFIS countries use the Copernicus feed; everything else uses the global
          research feed. Re-pulling is safe — duplicates are skipped.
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
                          setResults([]);
                        }}
                      >
                        <Check className={`w-3.5 h-3.5 mr-2 ${country === c.code ? "opacity-100" : "opacity-0"}`} />
                        <span className="flex-1 truncate">{c.name}</span>
                        <span className={`text-[10px] px-1.5 py-0.5 rounded ${statusOf(byCountry[c.code], coverageYears).className}`}>
                          {byCountry[c.code]?.count || 0}
                        </span>
                      </CommandItem>
                    ))}
                  </CommandGroup>
                </CommandList>
              </Command>
            </PopoverContent>
          </Popover>

          <Select value={scope} onValueChange={setScope} disabled={busy}>
            <SelectTrigger className="w-[170px] h-8 text-sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SCOPES.map((s) => (
                <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Button size="sm" onClick={runPull} disabled={!country || busy}>
            {busy ? <><RefreshCw className="w-4 h-4 mr-1 animate-spin" /> Pulling…</> : <><Download className="w-4 h-4 mr-1" /> Pull data</>}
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

        {results.length > 0 && (
          <div className="space-y-1">
            {results.map((r, i) => (
              <div
                key={i}
                className={`text-xs rounded px-3 py-1.5 border flex items-start gap-2 ${
                  r.ok ? "bg-green-50 border-green-200 text-green-800" : "bg-red-50 border-red-200 text-red-800"
                }`}
              >
                {r.ok ? <Check className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" /> : <AlertCircle className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />}
                <span>{r.text}</span>
              </div>
            ))}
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
        </div>
      </CardContent>
    </Card>
  );
}