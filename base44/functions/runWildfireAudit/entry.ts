import { createClientFromRequest } from 'npm:@base44/sdk@0.8.78';
import { COUNTRY_NAMES } from '../../shared/wildfireCountries.ts';
import {
  buildDedupKey,
  yearOf,
  resolveYears,
  resolveCountries,
} from '../../shared/wildfireAudit.ts';

// Researches country-year gaps for the global missing-wildfire audits.
//
// Design rules this enforces:
// - Nothing is imported here. Every find lands as a WildfireAuditCandidate
//   with status 'pending'; only reviewWildfireAuditCandidate can create an
//   incident, and only after a human approves it.
// - The work is resumable: one WildfireAuditTask row per country-year, so a
//   run can be paused and continued without repeating finished research.
// - It is rate-limited by batch: each call researches at most MAX_BATCH
//   country-years, and the caller drives the loop.

const MAX_BATCH = 4;
const MAX_ATTEMPTS = 2;

export default async function (req) {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch((e) => (e.status === 401 ? null : Promise.reject(e)));
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    if (user.role !== 'admin') return Response.json({ error: 'Forbidden — admin only' }, { status: 403 });

    const body = await req.json().catch(() => ({}));
    const action = body?.action || 'process';

    if (action === 'start') return await startRun(base44, user, body);
    if (action === 'pause') return await pauseRun(base44, body);
    return await processRun(base44, body);
  } catch (error) {
    console.error('runWildfireAudit error:', error);
    if (error.status === 429) {
      const { headers } = error.originalError?.response ?? error.response ?? error;
      return Response.json({ error: error.message }, { status: 429, headers: { 'Retry-After': headers?.get?.('retry-after') ?? '60' } });
    }
    return Response.json({ error: error.message }, { status: 500 });
  }
}

async function startRun(base44, user, body) {
  const scope = body?.scope === 'single_year' ? 'single_year' : 'multi_year';
  const stage = body?.stage === 'expand' ? 'expand' : 'pilot';
  const years = resolveYears(scope);
  const countries = resolveCountries(stage, body?.countries);

  const run = await base44.asServiceRole.entities.WildfireAuditRun.create({
    label: body?.label
      || (scope === 'single_year'
        ? '2026 global missing-fire audit'
        : `2016–2026 missing-fire audit — ${stage}`),
    scope,
    stage,
    years,
    country_codes: countries,
    status: 'pending',
    total_tasks: countries.length * years.length,
    completed_tasks: 0,
    failed_tasks: 0,
    candidates_found: 0,
    started_at: new Date().toISOString(),
    started_by_email: user.email || '',
    notes: scope === 'single_year'
      ? 'One-time sweep for 2026 fires missing from the dataset.'
      : 'Pilot first: judge coverage and quality on the pilot country set before expanding to all countries.',
  });

  // Country-years already researched to completion by an earlier run are not
  // re-researched — that is what keeps a pilot → expand sequence affordable.
  const done = new Set();
  let skip = 0;
  for (let page = 0; page < 8; page++) {
    const batch = await base44.asServiceRole.entities.WildfireAuditTask.list('-created_date', 500, skip);
    for (const t of batch) {
      if (t.status === 'done') done.add(`${t.country_code}|${t.year}`);
    }
    if (batch.length < 500) break;
    skip += 500;
  }

  const tasks = [];
  for (const code of countries) {
    for (const year of years) {
      if (done.has(`${code}|${year}`)) continue;
      tasks.push({
        run_id: run.id,
        country_code: code,
        country_name: COUNTRY_NAMES[code] || code,
        year,
        // Sequence is the queue position: a batch reads only the next slice of
        // tasks instead of pulling all 2,112 of them on every call.
        sequence: tasks.length,
        status: 'pending',
        attempts: 0,
        candidates_found: 0,
      });
    }
  }

  for (let i = 0; i < tasks.length; i += 400) {
    await base44.asServiceRole.entities.WildfireAuditTask.bulkCreate(tasks.slice(i, i + 400));
  }

  await base44.asServiceRole.entities.WildfireAuditRun.update(run.id, {
    total_tasks: tasks.length,
    notes: `${run.notes} ${tasks.length} country-year units queued${done.size ? `, ${done.size} already researched earlier and skipped` : ''}.`,
  });

  return Response.json({ success: true, run_id: run.id, tasks_created: tasks.length, total_tasks: tasks.length });
}

async function pauseRun(base44, body) {
  if (!body?.run_id) return Response.json({ error: 'run_id is required' }, { status: 400 });
  await base44.asServiceRole.entities.WildfireAuditRun.update(body.run_id, {
    status: 'paused',
    last_activity_at: new Date().toISOString(),
  });
  return Response.json({ success: true, run_id: body.run_id, status: 'paused' });
}

async function processRun(base44, body) {
  if (!body?.run_id) return Response.json({ error: 'run_id is required' }, { status: 400 });
  const batchSize = Math.min(Math.max(Number(body?.batch_size) || MAX_BATCH, 1), MAX_BATCH);

  const run = await base44.asServiceRole.entities.WildfireAuditRun.get(body.run_id)
    .catch((e) => (e.status === 404 ? null : Promise.reject(e)));
  if (!run) return Response.json({ error: 'Audit run not found' }, { status: 404 });
  if (run.status === 'completed') {
    return Response.json({ success: true, done: true, run });
  }

  const pendingTotal = await base44.asServiceRole.entities.WildfireAuditTask.count({
    run_id: run.id,
    status: 'pending',
  });

  // Nothing left to research: a country whose years were all covered by an
  // earlier run produces a run with zero tasks, and must close immediately
  // rather than scan an empty queue.
  if (!pendingTotal) {
    const finished = await base44.asServiceRole.entities.WildfireAuditRun.update(run.id, {
      status: 'completed',
      last_activity_at: new Date().toISOString(),
    });
    return Response.json({ success: true, done: true, run: finished, remaining: 0 });
  }

  const totalTasks = run.total_tasks || 0;
  let scanFrom = Number(run.cursor) || 0;
  if (totalTasks && scanFrom >= totalTasks) scanFrom = 0;
  const queue = [];
  // The page cap is a backstop: a queue that cannot be filled stops scanning
  // instead of calling the database forever.
  for (let page = 0; page < 40 && queue.length < batchSize && (!totalTasks || scanFrom < totalTasks); page++) {
    const window = await base44.asServiceRole.entities.WildfireAuditTask.filter({
      run_id: run.id,
      status: 'pending',
      sequence: { $gte: scanFrom, $lt: scanFrom + 50 },
    });
    (window || [])
      .sort((a, b) => (a.sequence || 0) - (b.sequence || 0))
      .forEach((t) => { if (queue.length < batchSize) queue.push(t); });
    scanFrom += 50;
  }

  if (!pendingTotal || queue.length === 0) {
    const finished = await base44.asServiceRole.entities.WildfireAuditRun.update(run.id, {
      status: 'completed',
      last_activity_at: new Date().toISOString(),
    });
    return Response.json({ success: true, done: true, run: finished });
  }

  await base44.asServiceRole.entities.WildfireAuditRun.update(run.id, {
    status: 'running',
    last_activity_at: new Date().toISOString(),
  });

  // Existing incidents per country, fetched once per country in this batch.
  const existingByCountry = new Map();
  const loadExisting = async (code) => {
    if (existingByCountry.has(code)) return existingByCountry.get(code);
    const rows = await base44.asServiceRole.entities.WildfireIncident.filter({ country_code: code });
    const index = { keys: new Set(), sourceIds: new Set() };
    for (const r of rows || []) {
      if (r.is_merged_away) continue;
      const y = yearOf(r.start_date, null);
      index.keys.add(buildDedupKey(code, r.incident_name, y));
      if (r.source_incident_id) index.sourceIds.add(String(r.source_incident_id));
    }
    existingByCountry.set(code, index);
    return index;
  };

  const results = [];
  const candidateRows = [];
  let nextCursor = Number(run.cursor) || 0;

  for (const task of queue) {
    await base44.asServiceRole.entities.WildfireAuditTask.update(task.id, { status: 'running' });
    try {
      const found = await researchCountryYear(base44, task.country_name, task.country_code, task.year);
      const existing = await loadExisting(task.country_code);

      let newForTask = 0;
      let duplicates = 0;
      for (const f of found) {
        const name = (f.incident_name || '').trim();
        if (!name) continue;
        const year = yearOf(f.start_date, task.year);
        const key = buildDedupKey(task.country_code, name, year);
        const sourceId = f.source_record_id ? String(f.source_record_id) : '';
        if (existing.keys.has(key) || (sourceId && existing.sourceIds.has(sourceId))) {
          duplicates++;
          continue;
        }
        // Reserve the key so two finds in the same batch cannot both import.
        existing.keys.add(key);
        if (sourceId) existing.sourceIds.add(sourceId);
        candidateRows.push({
          run_id: run.id,
          country_code: task.country_code,
          country_name: task.country_name,
          year,
          incident_name: name,
          admin1_name: f.admin1_name || '',
          start_date: f.start_date,
          end_date: f.end_date || null,
          hectares_burned: Number(f.hectares_burned) || 0,
          cause: f.cause || 'Unknown',
          source: f.source || '',
          source_url: f.source_url || '',
          source_record_id: sourceId,
          dedup_key: key,
          status: 'pending',
          research_notes: f.notes || '',
        });
        newForTask++;
      }

      await base44.asServiceRole.entities.WildfireAuditTask.update(task.id, {
        status: 'done',
        attempts: (task.attempts || 0) + 1,
        candidates_found: newForTask,
        error: duplicates ? `${duplicates} already in the dataset` : '',
        completed_at: new Date().toISOString(),
      });
      results.push({ country: task.country_name, year: task.year, found: newForTask, duplicates });
    } catch (e) {
      console.error(`audit task ${task.country_code}/${task.year} failed:`, e);
      await base44.asServiceRole.entities.WildfireAuditTask.update(task.id, {
        status: 'failed',
        attempts: (task.attempts || 0) + 1,
        error: String(e?.message || e).slice(0, 400),
        completed_at: new Date().toISOString(),
      });
      results.push({ country: task.country_name, year: task.year, error: String(e?.message || e).slice(0, 200) });
    }
    nextCursor = (task.sequence || 0) + 1;
  }

  if (candidateRows.length > 0) {
    for (let i = 0; i < candidateRows.length; i += 200) {
      await base44.asServiceRole.entities.WildfireAuditCandidate.bulkCreate(candidateRows.slice(i, i + 200));
    }
  }

  // Counts, not a full task read: a completed expansion run holds 2,112 tasks
  // and this runs once per batch.
  const [completed, failed, stillPending] = await Promise.all([
    base44.asServiceRole.entities.WildfireAuditTask.count({ run_id: run.id, status: 'done' }),
    base44.asServiceRole.entities.WildfireAuditTask.count({ run_id: run.id, status: 'failed' }),
    base44.asServiceRole.entities.WildfireAuditTask.count({ run_id: run.id, status: 'pending' }),
  ]);

  const updated = await base44.asServiceRole.entities.WildfireAuditRun.update(run.id, {
    status: stillPending === 0 ? 'completed' : 'running',
    completed_tasks: completed,
    failed_tasks: failed,
    candidates_found: (run.candidates_found || 0) + candidateRows.length,
    cursor: nextCursor,
    last_activity_at: new Date().toISOString(),
  });

  return Response.json({
    success: true,
    done: stillPending === 0,
    run: updated,
    batch: results,
    remaining: stillPending,
  });
}

// One country-year research call. Explicitly instructed to return nothing
// rather than guess: a candidate that cannot be sourced is worse than a gap.
async function researchCountryYear(base44, countryName, countryCode, year) {
  const res = await base44.asServiceRole.integrations.Core.InvokeLLM({
    prompt: `Audit a wildfire dataset for missing records.

Country: ${countryName} (ISO code ${countryCode})
Year: ${year}

List notable wildfires that started in ${countryName} during ${year}. Include a fire only if at least one of these is true:
- it burned roughly 1,000 hectares (about 2,470 acres) or more, or
- it destroyed structures, or
- it caused fatalities.

Every fire you return must be supported by a named, checkable source: a national or state fire agency, civil protection agency, the EU Copernicus EFFIS system, a forest service, or a mainstream news report. For each fire give:
- incident_name (the name the source uses)
- admin1_name (region/province/state)
- start_date (YYYY-MM-DD)
- end_date (YYYY-MM-DD, or empty if unknown)
- hectares_burned (number; convert from acres if the source uses acres)
- cause (exactly as the source states it; use "Unknown" if the source gives none)
- source (agency or publication name)
- source_url (a direct link to the page that documents this fire)
- source_record_id (an identifier if the source dataset has one, otherwise empty)
- notes (one short sentence, including any uncertainty about the figure or date)

Return at most 8 fires. If you cannot verify any fire in ${countryName} for ${year} with a named source, return an empty list. Never invent a fire, a date, a burned area, or a URL.`,
    add_context_from_internet: true,
    model: 'gemini_3_flash',
    response_json_schema: {
      type: 'object',
      properties: {
        incidents: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              incident_name: { type: 'string' },
              admin1_name: { type: 'string' },
              start_date: { type: 'string' },
              end_date: { type: 'string' },
              hectares_burned: { type: 'number' },
              cause: { type: 'string' },
              source: { type: 'string' },
              source_url: { type: 'string' },
              source_record_id: { type: 'string' },
              notes: { type: 'string' },
            },
          },
        },
      },
    },
  });

  const list = Array.isArray(res?.incidents) ? res.incidents : [];
  // A candidate with no source URL is not reviewable — drop it rather than
  // fill the review queue with claims nobody can check.
  return list.filter((i) => i?.incident_name && i?.source_url);
}