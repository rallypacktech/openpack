import { createClientFromRequest } from 'npm:@base44/sdk@0.8.78';

// Human review gate for the global missing-wildfire audits.
// Nothing enters the incident dataset until an admin approves a candidate
// here — that is the whole point of the research-then-review policy.

export default async function (req) {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch((e) => (e.status === 401 ? null : Promise.reject(e)));
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    if (user.role !== 'admin') return Response.json({ error: 'Forbidden — admin only' }, { status: 403 });

    const body = await req.json().catch(() => ({}));
    const candidateId = body?.candidate_id;
    const decision = body?.decision;
    if (!candidateId) return Response.json({ error: 'candidate_id is required' }, { status: 400 });
    if (!['approve', 'reject'].includes(decision)) {
      return Response.json({ error: "decision must be 'approve' or 'reject'" }, { status: 400 });
    }

    const candidate = await base44.asServiceRole.entities.WildfireAuditCandidate.get(candidateId)
      .catch((e) => (e.status === 404 ? null : Promise.reject(e)));
    if (!candidate) return Response.json({ error: 'Candidate not found' }, { status: 404 });

    // Repeating an approval must not create a second incident.
    if (candidate.status === 'imported') {
      return Response.json({ success: true, already: true, incident_id: candidate.imported_incident_id });
    }

    if (decision === 'reject') {
      const updated = await base44.asServiceRole.entities.WildfireAuditCandidate.update(candidateId, {
        status: 'rejected',
        reviewer_email: user.email || '',
        reviewed_at: new Date().toISOString(),
        review_note: String(body?.note || '').slice(0, 500),
      });
      return Response.json({ success: true, candidate: updated });
    }

    const incident = await base44.asServiceRole.entities.WildfireIncident.create({
      incident_name: candidate.incident_name,
      country_code: candidate.country_code,
      admin1_name: candidate.admin1_name || '',
      admin2_name: '',
      start_date: candidate.start_date,
      end_date: candidate.end_date || null,
      hectares_burned: candidate.hectares_burned || 0,
      acres_burned: candidate.hectares_burned ? Math.round(candidate.hectares_burned * 2.47105) : 0,
      responding_organizations: [],
      source: 'MANUAL',
      source_incident_id: candidate.source_record_id || '',
      severity: 'moderate',
      // The source's own wording stays in 'cause'; the audit does not guess a
      // standardized bucket — that happens in the cause review pass.
      cause: candidate.cause || 'Unknown',
      cause_source: candidate.source_url
        ? `${candidate.source || 'Audit source'} — ${candidate.source_url}`
        : (candidate.source || ''),
      cause_verified_at: new Date().toISOString().substring(0, 10),
      notes: candidate.research_notes || '',
    });

    const updated = await base44.asServiceRole.entities.WildfireAuditCandidate.update(candidateId, {
      status: 'imported',
      reviewer_email: user.email || '',
      reviewed_at: new Date().toISOString(),
      review_note: String(body?.note || '').slice(0, 500),
      imported_incident_id: incident.id,
    });

    return Response.json({ success: true, candidate: updated, incident_id: incident.id });
  } catch (error) {
    console.error('reviewWildfireAuditCandidate error:', error);
    if (error.status === 429) {
      const { headers } = error.originalError?.response ?? error.response ?? error;
      return Response.json({ error: error.message }, { status: 429, headers: { 'Retry-After': headers?.get?.('retry-after') ?? '60' } });
    }
    return Response.json({ error: error.message }, { status: 500 });
  }
}