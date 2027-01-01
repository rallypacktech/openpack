import React, { useCallback, useEffect, useRef, useState } from "react";
import { base44 } from "@/api/base44Client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Search, Play, Pause, Check, X, ExternalLink, AlertCircle, Loader2 } from "lucide-react";

// One-time global missing-wildfire audits.
//
// The 2026 sweep runs across the full country list; the 2016–2026 sweep starts
// on a pilot country set so its coverage and quality can be judged before the
// full expansion. Research never writes to the incident dataset — every find
// waits here for an explicit approve.

const SCOPE_OPTIONS = [
  { value: "single_year", label: "2026 only (one-time sweep)" },
  { value: "multi_year", label: "2016–2026 (pilot, then expand)" },
];

function fmtDate(d) {
  if (!d) return "—";
  const dt = new Date(d);
  return isNaN(dt) ? "—" : dt.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
}

export default function WildfireAuditPanel() {
  const [runs, setRuns] = useState([]);
  const [activeRun, setActiveRun] = useState(null);
  const [candidates, setCandidates] = useState([]);
  const [failures, setFailures] = useState([]);
  const [scope, setScope] = useState("single_year");
  const [stage, setStage] = useState("pilot");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const stopRef = useRef(false);

  const loadRuns = useCallback(async () => {
    try {
      const rows = await base44.entities.WildfireAuditRun.list("-created_date", 20);
      setRuns(rows);
      if (!activeRun && rows.length > 0) setActiveRun(rows[0]);
    } catch (e) {
      setError(e?.response?.data?.error || e?.message || "Could not load audit runs");
    }
  }, [activeRun]);

  const loadRunDetail = useCallback(async (runId) => {
    if (!runId) {
      setCandidates([]);
      setFailures([]);
      return;
    }
    try {
      const [pending, imported, failed] = await Promise.all([
        base44.entities.WildfireAuditCandidate.filter({ run_id: runId, status: "pending" }),
        base44.entities.WildfireAuditCandidate.filter({ run_id: runId, status: "imported" }),
        base44.entities.WildfireAuditTask.filter({ run_id: runId, status: "failed" }),
      ]);
      setCandidates([...(pending || []), ...(imported || [])].slice(0, 200));
      setFailures((failed || []).slice(0, 40));
    } catch (e) {
      setError(e?.response?.data?.error || e?.message || "Could not load candidates");
    }
  }, []);

  useEffect(() => { loadRuns(); }, [loadRuns]);
  useEffect(() => { loadRunDetail(activeRun?.id); }, [activeRun?.id, loadRunDetail]);

  const processLoop = async (runId) => {
    stopRef.current = false;
    setBusy(true);
    setError("");
    try {
      for (let i = 0; i < 80; i++) {
        if (stopRef.current) break;
        const res = await base44.functions.invoke("runWildfireAudit", {
          action: "process",
          run_id: runId,
          batch_size: 4,
        });
        const data = res.data || {};
        if (data.run) setActiveRun(data.run);
        setStatus(
          data.run
            ? `${data.run.completed_tasks || 0} of ${data.run.total_tasks || 0} country-years researched · ${data.run.candidates_found || 0} candidates for review`
            : "",
        );
        await loadRunDetail(runId);
        if (data.done) break;
        await new Promise((r) => setTimeout(r, 700));
      }
      await loadRuns();
    } catch (e) {
      setError(e?.response?.data?.error || e?.message || "The audit batch failed");
    } finally {
      setBusy(false);
    }
  };

  const handleStart = async () => {
    setBusy(true);
    setError("");
    setStatus("Queueing country-years…");
    try {
      const res = await base44.functions.invoke("runWildfireAudit", { action: "start", scope, stage });
      const runId = res.data?.run_id;
      if (!runId) throw new Error(res.data?.error || "Could not start the audit");
      const fresh = await base44.entities.WildfireAuditRun.get(runId);
      setActiveRun(fresh);
      setBusy(false);
      await processLoop(runId);
    } catch (e) {
      setError(e?.response?.data?.error || e?.message || "Could not start the audit");
      setBusy(false);
    }
  };

  const handlePause = async () => {
    stopRef.current = true;
    if (!activeRun) return;
    try {
      await base44.functions.invoke("runWildfireAudit", { action: "pause", run_id: activeRun.id });
      await loadRuns();
    } catch (e) {
      setError(e?.response?.data?.error || e?.message || "Could not pause the audit");
    }
  };

  const decide = async (candidateId, decision) => {
    setError("");
    try {
      await base44.functions.invoke("reviewWildfireAuditCandidate", { candidate_id: candidateId, decision });
      await loadRunDetail(activeRun?.id);
      await loadRuns();
    } catch (e) {
      setError(e?.response?.data?.error || e?.message || "Could not record that decision");
    }
  };

  const total = activeRun?.total_tasks || 0;
  const done = activeRun?.completed_tasks || 0;
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  const pendingCount = candidates.filter((c) => c.status === "pending").length;

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold text-gray-900 flex items-center gap-2">
          <Search className="w-5 h-5 text-orange-600" /> Missing-wildfire audits
        </h2>
        <p className="text-sm text-gray-500">
          Researches country-years for fires missing from the dataset. Nothing is imported until you approve it.
        </p>
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Start an audit</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <Select value={scope} onValueChange={setScope} disabled={busy}>
              <SelectTrigger className="w-[240px] h-8 text-sm"><SelectValue /></SelectTrigger>
              <SelectContent>
                {SCOPE_OPTIONS.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
              </SelectContent>
            </Select>
            {scope === "multi_year" && (
              <Select value={stage} onValueChange={setStage} disabled={busy}>
                <SelectTrigger className="w-[190px] h-8 text-sm"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="pilot">Pilot countries first</SelectItem>
                  <SelectItem value="expand">All countries</SelectItem>
                </SelectContent>
              </Select>
            )}
            <Button size="sm" onClick={handleStart} disabled={busy}>
              {busy ? <><Loader2 className="w-4 h-4 mr-1 animate-spin" /> Working…</> : <><Play className="w-4 h-4 mr-1" /> Start audit</>}
            </Button>
            {busy && (
              <Button size="sm" variant="outline" onClick={handlePause}>
                <Pause className="w-4 h-4 mr-1" /> Stop
              </Button>
            )}
          </div>
          <p className="text-xs text-gray-500">
            A pilot covers 24 large-fire countries across six continents. Expanding to all countries skips any
            country-year already researched, so the pilot is never paid for twice.
          </p>
        </CardContent>
      </Card>

      {error && (
        <div className="text-xs text-red-800 bg-red-50 border border-red-200 rounded px-3 py-2 flex items-start gap-2">
          <AlertCircle className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" /> {error}
        </div>
      )}

      {activeRun && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm flex items-center justify-between flex-wrap gap-2">
              <span>{activeRun.label}</span>
              <Badge variant="secondary" className="text-[10px]">{activeRun.status}</Badge>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <Progress value={pct} className="h-2" />
            <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-gray-600">
              <span>{done} / {total} country-years researched</span>
              <span>{activeRun.candidates_found || 0} candidates found</span>
              <span>{activeRun.failed_tasks || 0} failed</span>
              <span>{pendingCount} awaiting review</span>
              <span>started {fmtDate(activeRun.started_at)}</span>
            </div>
            {status && <p className="text-xs text-blue-700">{status}</p>}

            {failures.length > 0 && (
              <div className="pt-2 border-t">
                <p className="text-xs font-medium text-gray-600 mb-1">Country-years that failed</p>
                <div className="flex flex-wrap gap-1.5">
                  {failures.map((f) => (
                    <span key={f.id} className="text-[10px] px-1.5 py-0.5 rounded bg-red-100 text-red-800" title={f.error || ""}>
                      {f.country_name} {f.year}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">
            Review queue {candidates.length > 0 ? `(${pendingCount} pending)` : ""}
          </CardTitle>
          <p className="text-xs text-gray-500">
            Each find carries the source that documented it. Approving creates the incident; rejecting keeps it out.
          </p>
        </CardHeader>
        <CardContent>
          {candidates.length === 0 ? (
            <p className="text-sm text-gray-400 py-6 text-center">
              No candidates yet. Start an audit above — finds appear here for review.
            </p>
          ) : (
            <div className="space-y-2">
              {candidates.map((c) => (
                <div key={c.id} className="border border-gray-200 rounded p-3 flex flex-wrap items-start gap-3">
                  <div className="flex-1 min-w-[200px]">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-medium text-gray-900">{c.incident_name}</span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-gray-100 text-gray-600">
                        {c.country_name} · {c.year}
                      </span>
                      {c.status === "imported" && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-green-100 text-green-800">imported</span>
                      )}
                    </div>
                    <div className="text-xs text-gray-600 mt-1">
                      {fmtDate(c.start_date)} · {c.hectares_burned ? `${new Intl.NumberFormat("en-US").format(Math.round(c.hectares_burned))} ha` : "area not reported"}
                      {c.admin1_name ? ` · ${c.admin1_name}` : ""}
                      {c.cause ? ` · cause: ${c.cause}` : ""}
                    </div>
                    {c.source_url && (
                      <a
                        href={c.source_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-xs text-blue-700 hover:underline inline-flex items-center gap-1 mt-1"
                      >
                        <ExternalLink className="w-3 h-3" /> {c.source || "Source"}
                      </a>
                    )}
                    {c.research_notes && <p className="text-[11px] text-gray-500 mt-1">{c.research_notes}</p>}
                  </div>
                  {c.status === "pending" ? (
                    <div className="flex items-center gap-1.5">
                      <Button size="sm" className="h-7 px-2 text-xs" onClick={() => decide(c.id, "approve")}>
                        <Check className="w-3.5 h-3.5 mr-1" /> Approve
                      </Button>
                      <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => decide(c.id, "reject")}>
                        <X className="w-3.5 h-3.5 mr-1" /> Reject
                      </Button>
                    </div>
                  ) : (
                    <span className="text-[11px] text-gray-400">reviewed</span>
                  )}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {runs.length > 1 && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm">Previous runs</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1">
            {runs.map((r) => (
              <button
                key={r.id}
                onClick={() => setActiveRun(r)}
                className={`w-full text-left text-xs px-2 py-1.5 rounded flex flex-wrap items-center gap-2 ${
                  activeRun?.id === r.id ? "bg-gray-100" : "hover:bg-gray-50"
                }`}
              >
                <span className="font-medium text-gray-900">{r.label}</span>
                <span className="text-gray-500">{r.completed_tasks || 0}/{r.total_tasks || 0}</span>
                <span className="text-gray-500">{r.candidates_found || 0} candidates</span>
                <span className="ml-auto text-gray-400">{r.status}</span>
              </button>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}