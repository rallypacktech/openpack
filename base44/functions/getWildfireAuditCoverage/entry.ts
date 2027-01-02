import { createClientFromRequest } from 'npm:@base44/sdk@0.8.78';
import { MULTI_YEAR_SCOPE } from '../../shared/wildfireAudit.ts';

// Which countries have had every 2016–2026 country-year researched by an
// audit run.
//
// "Covered" is a claim about the audit, not about how many incidents a
// country happens to have, so the coverage panel reads this instead of
// counting incident rows. A country with plenty of records but only three
// audited years is partial, and says so.
export default async function (req) {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch((e) => (e.status === 401 ? null : Promise.reject(e)));
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    if (user.role !== 'admin') return Response.json({ error: 'Forbidden — admin only' }, { status: 403 });

    const years = MULTI_YEAR_SCOPE;
    const wanted = new Set(years);
    const doneByCountry = {};
    // Most recent completion stamp per country, so the coverage panel can show
    // when a country was last actually pulled even if that pull imported nothing.
    const lastDoneAt = {};

    // One cursor-paged read of completed tasks; grouped in memory. Twelve pages
    // covers a full 192-country × 11-year expansion with headroom.
    let cursor;
    for (let page = 0; page < 12; page++) {
      const res = await base44.asServiceRole.entities.WildfireAuditTask.filter(
        { status: 'done' },
        { limit: 500, ...(cursor ? { cursor } : {}) },
      );
      for (const t of res?.items || []) {
        if (!wanted.has(t.year)) continue;
        (doneByCountry[t.country_code] ||= []).push(t.year);
        const stamp = t.completed_at || t.updated_date || t.created_date || null;
        if (stamp && (!lastDoneAt[t.country_code] || new Date(stamp) > new Date(lastDoneAt[t.country_code]))) {
          lastDoneAt[t.country_code] = stamp;
        }
      }
      cursor = res?.next_cursor;
      if (!res?.has_more || !cursor) break;
    }

    const countries = {};
    for (const [code, list] of Object.entries(doneByCountry)) {
      const unique = [...new Set(list)].sort((a, b) => a - b);
      countries[code] = {
        done_years: unique,
        audited: unique.length,
        complete: unique.length >= years.length,
        last_pulled_at: lastDoneAt[code] || null,
      };
    }

    return Response.json({ years, countries, data_as_of: new Date().toISOString() });
  } catch (error) {
    console.error('getWildfireAuditCoverage error:', error);
    return Response.json({ error: 'Could not read audit coverage' }, { status: 500 });
  }
}