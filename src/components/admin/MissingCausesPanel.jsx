import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import CommitButton from "./CommitButton";
import { Search, CheckCircle2, XCircle, Loader2, ExternalLink, Flame } from "lucide-react";

const BATCH_SIZES = [10, 25, 50];

export default function MissingCausesPanel() {
  const [loading, setLoading] = useState(false);
  const [limit, setLimit] = useState(25);
  const [order, setOrder] = useState("largest");
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);

  const research = async () => {
    setLoading(true);
    setError(null);
    setResult(null);
    try {
      const res = await base44.functions.invoke("backfillMissingCauses", { limit, order });
      setResult(res.data);
    } catch (e) {
      setError(e?.response?.data?.error || e?.message || "Unknown error");
    } finally {
      setLoading(false);
    }
  };

  // The original `cause` value is preserved; only the user-facing cleaned value changes.
  // The source and check date travel with it, so a reader can trace the claim.
  const commitCause = (row) =>
    base44.entities.WildfireIncident.update(row.id, {
      cause_cleaned: row.suggested_cause,
      cause_source: `${row.source} — ${row.source_url}${row.note ? " (" + row.note + ")" : ""}`,
      cause_verified_at: new Date().toISOString().slice(0, 10),
    });

  return (
    <Card>
      <CardHeader className="pb-4">
        <CardTitle className="text-lg font-semibold flex items-center gap-2">
          <Flame className="w-5 h-5 text-orange-600" aria-hidden="true" />
          Missing Cause Backfill
        </CardTitle>
        <p className="text-sm text-muted-foreground mt-1">
          Re-checks fires whose cause is missing or "Unknown / Under Investigation" to see whether an
          official cause was determined later. Committing a row sets the cleaned cause and leaves the
          original source value untouched.
        </p>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-sm">
            Batch size
            <select
              value={limit}
              onChange={(e) => setLimit(Number(e.target.value))}
              className="rounded border border-border bg-card px-2 py-1 text-sm"
              aria-label="Number of incidents to research"
            >
              {BATCH_SIZES.map((n) => (
                <option key={n} value={n}>{n}</option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2 text-sm">
            Order
            <select
              value={order}
              onChange={(e) => setOrder(e.target.value)}
              className="rounded border border-border bg-card px-2 py-1 text-sm"
              aria-label="Which incidents to research first"
            >
              <option value="largest">Largest fires first</option>
              <option value="newest">Newest fires first</option>
              <option value="oldest">Oldest fires first</option>
            </select>
          </label>
          <Button onClick={research} disabled={loading} className="flex items-center gap-2">
            {loading ? (
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            ) : (
              <Search className="w-4 h-4" aria-hidden="true" />
            )}
            {loading ? "Searching..." : "Find causes"}
          </Button>
        </div>

        {error && (
          <div className="bg-red-50 border border-red-200 rounded-lg p-4 text-sm text-red-700">
            <strong>Error:</strong> {error}
          </div>
        )}

        {result && (
          <div className="space-y-4">
            <div className="flex flex-wrap gap-3">
              <Badge variant="secondary">Checked: {result.total_checked}</Badge>
              <Badge variant="default" className="bg-green-600">Found: {result.found}</Badge>
              <Badge variant="outline">Still undetermined: {result.not_found_count}</Badge>
            </div>

            {result.proposals && result.proposals.length > 0 && (
              <div className="border border-border rounded-lg overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-muted">
                    <tr>
                      <th className="text-left px-3 py-2 font-semibold">Incident</th>
                      <th className="text-left px-3 py-2 font-semibold">Country</th>
                      <th className="text-left px-3 py-2 font-semibold">Start</th>
                      <th className="text-left px-3 py-2 font-semibold">Current cause</th>
                      <th className="text-left px-3 py-2 font-semibold">Determined cause</th>
                      <th className="text-left px-3 py-2 font-semibold">Source</th>
                      <th className="text-right px-3 py-2 font-semibold">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.proposals.map((r) => (
                      <tr key={r.id} className="border-t border-border">
                        <td className="px-3 py-2">{r.incident_name}</td>
                        <td className="px-3 py-2 text-muted-foreground">{r.country_code}</td>
                        <td className="px-3 py-2 text-muted-foreground tabular-nums">{r.start_date}</td>
                        <td className="px-3 py-2 text-muted-foreground">{r.current_cause || "—"}</td>
                        <td className="px-3 py-2 font-medium">{r.suggested_cause}</td>
                        <td className="px-3 py-2">
                          <a
                            href={r.source_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            title={r.note}
                            className="text-blue-600 hover:underline inline-flex items-center gap-1"
                          >
                            {r.source || "Source"}
                            <ExternalLink className="w-3 h-3" aria-hidden="true" />
                          </a>
                        </td>
                        <td className="px-3 py-2 text-right">
                          <CommitButton onCommit={() => commitCause(r)} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {result.not_found_count > 0 && (
              <details className="text-sm">
                <summary className="cursor-pointer text-muted-foreground flex items-center gap-1">
                  <XCircle className="w-4 h-4" aria-hidden="true" />
                  {result.not_found_count} fires still without a determined cause
                </summary>
                <div className="mt-2 border border-border rounded-lg overflow-hidden">
                  <table className="w-full text-sm">
                    <tbody>
                      {(result.not_found_sample || []).map((r) => (
                        <tr key={r.id} className="border-t border-border">
                          <td className="px-3 py-1.5">{r.incident_name}</td>
                          <td className="px-3 py-1.5 text-muted-foreground">{r.country_code}</td>
                          <td className="px-3 py-1.5 text-muted-foreground">{r.start_date}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            )}

            {result.total_checked === 0 && (
              <div className="flex items-center gap-2 text-green-600 text-sm">
                <CheckCircle2 className="w-5 h-5" aria-hidden="true" />
                No incidents in this batch are missing a cause.
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}