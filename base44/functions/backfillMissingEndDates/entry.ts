import { createClientFromRequest } from 'npm:@base44/sdk@0.8.44';

const BATCH_SIZE = 8;
const MAX_CANDIDATES = 200;

// Largest fires first by default: big fires are the ones with published
// close-out dates in agency and news sources.
const ORDER_MAP = { largest: '-hectares_burned', newest: '-start_date', oldest: 'start_date' };

/**
 * Researches the date a wildfire was extinguished (or contained) for incidents
 * with no end date. Research only — nothing is written here: the admin reviews
 * each proposal and commits the ones they trust from the cleanup panel.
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

    // end_date exists on every record (often null), so the gap is filtered in code.
    const page: any[] = await base44.asServiceRole.entities.WildfireIncident.filter(
      { is_merged_away: { $ne: true } },
      order,
      MAX_CANDIDATES
    );
    const missing = page.filter((inc) => !inc.end_date).slice(0, limit);

    if (missing.length === 0) {
      return Response.json({
        success: true,
        total_checked: 0,
        found: 0,
        proposals: [],
        not_found_count: 0,
        not_found_sample: [],
        message: 'No incidents with a missing end date found in this batch.'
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
        start_date: inc.start_date || ''
      }));

      const prompt = `You are a wildfire data researcher. For each wildfire below, search the web (official fire agencies such as CAL FIRE, NIFC, INCIWEB, EFFIS, national park and forestry services, and credited news sources like AP News or Reuters) and find the date the fire was declared OUT / extinguished. If only a containment date is published, return that instead.

For each fire return:
- lookup_id: the id provided
- found: true/false (whether a specific date was explicitly reported in a credible source)
- end_date: the date in ISO format YYYY-MM-DD
- date_type: "extinguished" or "contained"
- source_name: the credited agency or news source
- source_url: the article or agency page URL where the date was reported
- notes: brief context (1 sentence)

Important rules:
- Only set found=true when a specific date was explicitly reported. Never estimate, infer or calculate a date.
- The date must be on or after the start date given below. If the source gives only a month, a year, or a relative statement ("burned for three weeks"), set found=false.
- Fires still burning today, or with no published close-out date, are found=false.
- Structural fires (buildings, resorts, boats, villages of houses) are NOT wildfires — set found=false for those.

Wildfires to research:
${JSON.stringify(lookupItems, null, 2)}

Return ONLY a JSON object: { "results": [ { lookup_id, found, end_date, date_type, source_name, source_url, notes } ] }`;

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
                    end_date: { type: 'string' },
                    date_type: { type: 'string' },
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
        const iso = String(r.end_date || '').slice(0, 10);
        const valid = /^\d{4}-\d{2}-\d{2}$/.test(iso) && (!inc.start_date || iso >= inc.start_date);
        if (r.found && valid) {
          proposals.push({
            id: inc.id,
            incident_name: inc.incident_name,
            country_code: inc.country_code,
            start_date: inc.start_date,
            end_date: iso,
            date_type: r.date_type || 'extinguished',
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