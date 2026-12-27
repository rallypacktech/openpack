import { createClientFromRequest } from 'npm:@base44/sdk@0.8.44';

const BATCH_SIZE = 8;
const MAX_CANDIDATES = 200;

// Largest fires first by default: big fires are the ones whose cause an
// official investigation has reported.
const ORDER_MAP = { largest: '-hectares_burned', newest: '-start_date', oldest: 'start_date' };

// Standard cause values used across the app (mirrors src/lib/causeCleanup.js).
const STANDARD_CAUSES = [
  'Lightning',
  'Arson',
  'Human Negligence',
  'Agricultural Burning',
  'Power Lines / Electrical',
  'Unknown / Under Investigation',
  'Climate / Drought',
  'Human Activity',
  'Other'
];

/**
 * Re-researches fires whose cause is missing or "Unknown / Under Investigation"
 * to see whether an official cause was determined later. Research only — the
 * admin commits each proposal from the cleanup panel.
 */
export default async function (req: Request): Promise<Response> {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    if (user.role !== 'admin') return Response.json({ error: 'Forbidden — admin only' }, { status: 403 });

    const body = await req.json().catch(() => ({}));
    const limit = Math.min(Math.max(parseInt(body.limit) || 25, 1), 50);
    const order = ORDER_MAP[body.order] || ORDER_MAP.largest;

    // Largest first by default: fires from earlier seasons are the ones whose
    // cause has had time to be determined.
    const page: any[] = await base44.asServiceRole.entities.WildfireIncident.filter(
      { is_merged_away: { $ne: true } },
      order,
      MAX_CANDIDATES
    );
    const missing = page
      .filter((inc) => !inc.cause_cleaned || inc.cause_cleaned === 'Unknown / Under Investigation')
      .slice(0, limit);

    if (missing.length === 0) {
      return Response.json({
        success: true,
        total_checked: 0,
        found: 0,
        proposals: [],
        not_found_count: 0,
        not_found_sample: [],
        message: 'No incidents with a missing or undetermined cause found in this batch.'
      });
    }

    const proposals: any[] = [];
    const notFound: any[] = [];

    for (let i = 0; i < missing.length; i += BATCH_SIZE) {
      const chunk = missing.slice(i, i + BATCH_SIZE);
      const lookupItems = chunk.map((inc, idx) => ({
        lookup_id: String(idx),
        name: inc.incident_name,
        country: inc.country_code,
        admin1: inc.admin1_name || '',
        start_date: inc.start_date || '',
        recorded_cause: inc.cause || ''
      }));

      const prompt = `You are a wildfire cause researcher. For each wildfire below, search the web (official fire agencies such as CAL FIRE, NIFC, INCIWEB, EFFIS, national park and forestry services, police reports, and credited news sources like AP News or Reuters) and determine whether an official cause has been determined — including fires originally reported as "unknown" or "under investigation" whose cause was announced later.

Classify the determined cause as exactly one of:
${STANDARD_CAUSES.map((c) => `- ${c}`).join('\n')}

For each fire return:
- lookup_id: the id provided
- found: true/false (whether an official determination was reported)
- cause: one value from the list above, spelled exactly as listed
- source_name: the credited agency or news source
- source_url: the article, report or agency page URL
- notes: brief context (1 sentence)

Important rules:
- Only set found=true when an official determination is reported (agency statement, investigation result, published report, coroner or court finding).
- Do not infer a likely cause from weather, drought or typical patterns. "Under investigation" with no outcome is found=false.
- Structural fires (buildings, resorts, boats, villages of houses) are NOT wildfires — set found=false for those.
- If the cause is genuinely still undetermined, set found=false.

Wildfires to research:
${JSON.stringify(lookupItems, null, 2)}

Return ONLY a JSON object: { "results": [ { lookup_id, found, cause, source_name, source_url, notes } ] }`;

      let llmRes: any;
      try {
        llmRes = await base44.asServiceRole.integrations.Core.InvokeLLM({
          prompt,
          add_context_from_internet: true,
          model: 'gemini_3_flash',
          response_json_schema: {
            type: 'object',
            properties: {
              results: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    lookup_id: { type: 'string' },
                    found: { type: 'boolean' },
                    cause: { type: 'string' },
                    source_name: { type: 'string' },
                    source_url: { type: 'string' },
                    notes: { type: 'string' }
                  }
                }
              }
            }
          }
        });
      } catch (e) {
        // LLM batch failed — skip it, keep the rest of the run useful.
        continue;
      }

      const results = llmRes?.results || [];
      for (const r of results) {
        const inc = chunk[parseInt(r.lookup_id)];
        if (!inc) continue;
        const cause = STANDARD_CAUSES.find((c) => c.toLowerCase() === String(r.cause || '').trim().toLowerCase());
        if (r.found && cause && cause !== 'Unknown / Under Investigation') {
          proposals.push({
            id: inc.id,
            incident_name: inc.incident_name,
            country_code: inc.country_code,
            start_date: inc.start_date,
            current_cause: inc.cause_cleaned || inc.cause || '',
            suggested_cause: cause,
            source: r.source_name || '',
            source_url: r.source_url || '',
            note: r.notes || ''
          });
        } else {
          notFound.push({
            id: inc.id,
            incident_name: inc.incident_name,
            country_code: inc.country_code,
            start_date: inc.start_date
          });
        }
      }
    }

    return Response.json({
      success: true,
      total_checked: missing.length,
      found: proposals.length,
      proposals,
      not_found_count: notFound.length,
      not_found_sample: notFound.slice(0, 20)
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
}