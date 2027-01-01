// Shared wildfire aggregation + validation helpers. Used by the public
// report function (getPublicWildfireReport) and the admin validation
// function (validateWildfireData) so the two can never drift. Plain module —
// no Deno.serve; import and reuse.

import { COUNTRY_NAMES } from './wildfireCountries.ts';
import { normalizeName, haversine } from './wildfireDedup.ts';

export const SMOULDER_WINDOW_DAYS = 30;

// The fixed cause buckets every cause chart is built from. Keeping the list
// explicit (rather than deriving it from the data) means a bucket that drops to
// zero in one year still renders as zero instead of vanishing from the chart.
export const CAUSE_BUCKETS = [
  'Human Activity',
  'Lightning',
  'Agricultural',
  'Power/Infrastructure',
  'Under Investigation',
  'Other',
];
const MS_24H = 24 * 60 * 60 * 1000;
const MS_7D = 7 * 24 * 60 * 60 * 1000;
const MS_30D = 30 * 24 * 60 * 60 * 1000;

// Full active incident set. Paginated via skip/limit so the global list cap
// never truncates the dataset, and uses only ~4 DB calls instead of 150+
// per-country filter calls (which exceed the platform rate limit).
export async function loadAllActiveIncidents(base44) {
  const all = [];
  const LIMIT = 500;
  let skip = 0;
  while (true) {
    const batch = await base44.asServiceRole.entities.WildfireIncident.list('-created_date', LIMIT, skip);
    for (const inc of batch) {
      if (inc.is_merged_away) continue;
      all.push(inc);
    }
    if (batch.length < LIMIT) break;
    skip += LIMIT;
  }
  return all;
}

// Canonical display bucket for a raw cause string. Display-only — never
// written back to records. Order matters: arson is human, checked before
// the broad agricultural/power/human buckets.
export function canonicalCause(raw) {
  const s = (raw || '').toLowerCase().trim();
  if (!s || s.includes('under investigation') || s.includes('investigat') ||
      s === 'unknown' || s.includes('undetermined') || s.includes('unspecified') || s.includes('not determined')) {
    return 'Under Investigation';
  }
  if (s.includes('lightning') || s.includes('natural')) return 'Lightning';
  if (s.includes('arson')) return 'Human Activity';
  if (s.includes('agricult') || s.includes('land clearing') || s.includes('slash') ||
      s.includes('crop') || s.includes('burning') || s.includes('pasture')) return 'Agricultural';
  if (s.includes('power') || s.includes('utility') || s.includes('electric') ||
      s.includes('infrastructure') || s.includes('transmission')) return 'Power/Infrastructure';
  if (s.includes('human') || s.includes('neglig') || s.includes('accident') || s.includes('campfire') ||
      s.includes('firework') || s.includes('smoking') || s.includes('equipment') || s.includes('vehicle') ||
      s.includes('debris') || s.includes('lawn') || s.includes('children') || s.includes('laser')) {
    return 'Human Activity';
  }
  return 'Other';
}

// Holidays are stored with a single representative date (e.g. 2026-07-04).
// Treat them as recurring annual events: for each fire, compare its start
// date to the holiday's occurrence in the fire's own year — and also the
// year before/after to handle the December↔January wrap (New Year's Eve).
function holidayMonthDay(h) {
  const d = new Date(h.date);
  if (isNaN(d.getTime())) return null;
  return { month: d.getUTCMonth(), day: d.getUTCDate() };
}
function holidayOccurrenceMs(md, year) {
  return Date.UTC(year, md.month, md.day);
}

export function computeHolidayProximity(incidents, holidays) {
  const firework = (holidays || []).filter(
    (h) => h.date && h.has_public_fireworks !== false && h.country_code
  );
  // Precompute month-day for each holiday once.
  const byCountry = new Map();
  for (const h of firework) {
    const md = holidayMonthDay(h);
    if (!md) continue;
    const arr = byCountry.get(h.country_code) || [];
    arr.push({ h, md });
    byCountry.set(h.country_code, arr);
  }
  const scopedCountries = new Set(byCountry.keys());
  let totalScoped = 0;
  let within24h = 0;
  let within7d = 0;
  // Group matched fires by holiday (across all years) instead of one row per
  // holiday-year capped at 20. Every firework-tradition holiday renders.
  const groupMap = new Map();

  for (const inc of incidents) {
    if (!inc.start_date || !inc.country_code) continue;
    const countryHolidays = byCountry.get(inc.country_code);
    if (!countryHolidays) continue; // no firework holidays in this country
    const fireTime = new Date(inc.start_date).getTime();
    if (isNaN(fireTime)) continue;
    totalScoped++;
    const fireYear = new Date(inc.start_date).getUTCFullYear();
    let bestHoliday = null;
    let bestDiff = Infinity;
    let bestOccYear = null;
    for (const { h, md } of countryHolidays) {
      // Test the holiday in the fire's year and the adjacent years so a
      // late-December holiday can match an early-January fire (and vice versa).
      for (const y of [fireYear, fireYear - 1, fireYear + 1]) {
        const occ = holidayOccurrenceMs(md, y);
        const diff = Math.abs(fireTime - occ);
        if (diff <= MS_7D && diff < bestDiff) {
          bestDiff = diff;
          bestHoliday = h;
          bestOccYear = y;
        }
      }
    }
    if (bestHoliday) {
      within7d++;
      const is24 = bestDiff <= MS_24H;
      if (is24) within24h++;
      const gkey = `${bestHoliday.country_code}|${bestHoliday.holiday_name}`;
      if (!groupMap.has(gkey)) {
        groupMap.set(gkey, {
          holiday_name: bestHoliday.holiday_name,
          country_code: bestHoliday.country_code,
          total_fires: 0,
          within_24h: 0,
          within_7d: 0,
          hectares_total: 0,
          fires: [],
        });
      }
      const g = groupMap.get(gkey);
      g.total_fires++;
      g.within_7d++;
      if (is24) g.within_24h++;
      g.hectares_total += inc.hectares_burned || 0;
      g.fires.push({
        incident_name: inc.incident_name || 'Unnamed',
        start_date: inc.start_date,
        hectares_burned: inc.hectares_burned || 0,
        occ_year: bestOccYear,
        days_from_holiday: Math.round((bestDiff / MS_24H) * 10) / 10,
        within_24h: is24,
      });
    }
  }

  const holiday_groups = Array.from(groupMap.values())
    .map((g) => ({ ...g, hectares_total: Math.round(g.hectares_total) }))
    .sort((a, b) => b.total_fires - a.total_fires);

  return {
    scoped_countries: Array.from(scopedCountries).sort(),
    total_scoped: totalScoped,
    within_24h: within24h,
    within_7d: within7d,
    pct_24h: totalScoped > 0 ? (within24h / totalScoped) * 100 : 0,
    pct_7d: totalScoped > 0 ? (within7d / totalScoped) * 100 : 0,
    holiday_groups,
  };
}

export function buildReport(incidents, holidays) {
  const byYear = {};
  const byCountry = {};
  const causeCounts = {};
  const causeHectares = {};
  const causeByYear = {};
  let knownCause = 0;
  let unknownCause = 0;
  let totalIncidents = 0;
  let totalHectares = 0;
  let totalStructures = 0;
  let totalFatalities = 0;
  let missingHectares = 0;
  let mostRecent = null;
  const firstActivityByCountry = {};

  for (const inc of incidents) {
    if (!inc.start_date) continue;
    const year = parseInt(String(inc.start_date).substring(0, 4), 10);
    totalIncidents++;
    const ha = inc.hectares_burned || 0;
    if (!ha) missingHectares++;
    totalHectares += ha;
    totalStructures += inc.structures_destroyed || 0;
    totalFatalities += inc.fatalities || 0;
    byYear[year] = byYear[year] || { year, count: 0, hectares: 0 };
    byYear[year].count++;
    byYear[year].hectares += ha;
    if (!mostRecent || inc.start_date > mostRecent) mostRecent = inc.start_date;

    const cc = inc.country_code;
    if (cc) {
      byCountry[cc] = byCountry[cc] || { code: cc, name: COUNTRY_NAMES[cc] || cc, count: 0, hectares: 0 };
      byCountry[cc].count++;
      byCountry[cc].hectares += ha;
      if (!firstActivityByCountry[cc] || inc.start_date < firstActivityByCountry[cc]) {
        firstActivityByCountry[cc] = inc.start_date;
      }
    }
    const bucket = canonicalCause(inc.cause_cleaned || inc.cause);
    causeCounts[bucket] = (causeCounts[bucket] || 0) + 1;
    causeHectares[bucket] = (causeHectares[bucket] || 0) + ha;
    const cy = causeByYear[year] || (causeByYear[year] = { year });
    cy[bucket] = (cy[bucket] || 0) + 1;
    // "Under Investigation" means no cause was ever established. It is counted
    // separately so the report never implies a cause the data does not have.
    if (bucket === 'Under Investigation') unknownCause++;
    else knownCause++;
  }

  const yearList = Object.values(byYear).sort((a, b) => a.year - b.year);
  const countryList = Object.values(byCountry);
  const topByCount = [...countryList].sort((a, b) => b.count - a.count).slice(0, 10);
  const topByHectares = [...countryList].sort((a, b) => b.hectares - a.hectares).slice(0, 10);
  const causeDistribution = Object.entries(causeCounts)
    .map(([name, value]) => ({ name, value }))
    .sort((a, b) => b.value - a.value);

  // Cause detail keeps the burned area next to each bucket: a cause that is
  // rare by count can still dominate the area burned.
  const causeDetail = CAUSE_BUCKETS
    .filter((b) => causeCounts[b])
    .map((b) => ({
      name: b,
      count: causeCounts[b],
      hectares: Math.round(causeHectares[b] || 0),
      pct: totalIncidents > 0 ? Math.round((causeCounts[b] / totalIncidents) * 100) : 0,
    }));

  // The ten-year comparisons cover the reporting window only (2016 onward).
  // Anything before it — the 1971 gas-crater fire — is reported separately, so
  // one long-burning industrial fire cannot skew an annual average.
  const comparisonYears = yearList.filter((y) => y.year >= 2016);
  const windowIncidents = comparisonYears.reduce((s, y) => s + y.count, 0);
  const windowHectares = comparisonYears.reduce((s, y) => s + y.hectares, 0);

  // Causes per year — the ten-year view of how the cause mix actually moves.
  const causeByYearList = comparisonYears.map((y) => {
    const row = causeByYear[y.year] || { year: y.year };
    const out = { year: y.year, total: 0 };
    for (const b of CAUSE_BUCKETS) {
      out[b] = row[b] || 0;
      out.total += row[b] || 0;
    }
    return out;
  });

  const avgCount = comparisonYears.length ? windowIncidents / comparisonYears.length : 0;
  const avgHectares = comparisonYears.length ? windowHectares / comparisonYears.length : 0;

  // Year-over-year comparison, including how each year sits against the window
  // average — the honest way to say "was this year unusual".
  const yearComparison = comparisonYears.map((y, i) => {
    const prev = i > 0 ? comparisonYears[i - 1] : null;
    return {
      year: y.year,
      count: y.count,
      hectares: Math.round(y.hectares),
      hectares_per_fire: y.count ? Math.round(y.hectares / y.count) : 0,
      count_change_pct: prev && prev.count ? Math.round(((y.count - prev.count) / prev.count) * 100) : null,
      hectares_change_pct: prev && prev.hectares ? Math.round(((y.hectares - prev.hectares) / prev.hectares) * 100) : null,
      count_vs_avg_pct: avgCount ? Math.round(((y.count - avgCount) / avgCount) * 100) : null,
      hectares_vs_avg_pct: avgHectares ? Math.round(((y.hectares - avgHectares) / avgHectares) * 100) : null,
    };
  });

  const peakCountYear = comparisonYears.reduce((best, y) => (!best || y.count > best.count ? y : best), null);
  const peakHectareYear = comparisonYears.reduce((best, y) => (!best || y.hectares > best.hectares ? y : best), null);

  // What the dataset actually covers — stated on the page so a reader never
  // mistakes a short window for a global total.
  const coverage = {
    first_year: yearList.length ? yearList[0].year : null,
    last_year: yearList.length ? yearList[yearList.length - 1].year : null,
    years_with_data: yearList.map((y) => y.year),
    window_years: comparisonYears.map((y) => y.year),
    window_incidents: windowIncidents,
    average_fires_per_year: Math.round(avgCount),
    known_cause: knownCause,
    unknown_cause: unknownCause,
    pct_known_cause: totalIncidents > 0 ? Math.round((knownCause / totalIncidents) * 100) : 0,
    // Records that predate the reporting window (the 1971 gas-crater fire) are
    // listed separately so they never distort the ten-year averages above.
    pre_window: yearList.filter((y) => y.year < 2016).map((y) => ({ year: y.year, count: y.count })),
  };

  // Countries whose first recorded activity falls in 2024 or 2025 only.
  const newlyActive = Object.entries(firstActivityByCountry)
    .filter(([, d]) => {
      const y = parseInt(String(d).substring(0, 4), 10);
      return y === 2024 || y === 2025;
    })
    .map(([cc, d]) => ({ code: cc, name: COUNTRY_NAMES[cc] || cc, first_date: d }))
    .sort((a, b) => a.name.localeCompare(b.name));

  // Countries in the master list with zero recorded incidents.
  const incidentCodes = new Set(Object.keys(firstActivityByCountry));
  const zeroActivity = Object.keys(COUNTRY_NAMES)
    .filter((c) => !incidentCodes.has(c))
    .map((c) => ({ code: c, name: COUNTRY_NAMES[c] }))
    .sort((a, b) => a.name.localeCompare(b.name));

  return {
    totals: {
      total_incidents: totalIncidents,
      total_hectares: Math.round(totalHectares),
      total_structures: totalStructures,
      total_fatalities: totalFatalities,
      fires_missing_hectares: missingHectares,
      pct_missing_hectares: totalIncidents > 0 ? Math.round((missingHectares / totalIncidents) * 100) : 0,
      countries_affected: Object.keys(byCountry).length,
      most_recent_date: mostRecent,
    },
    by_year: yearList,
    top_countries_by_count: topByCount,
    top_countries_by_hectares: topByHectares,
    cause_distribution: causeDistribution,
    cause_detail: causeDetail,
    cause_by_year: causeByYearList,
    year_comparison: yearComparison,
    coverage,
    newly_active_countries: newlyActive,
    zero_activity_countries: zeroActivity,
    holiday_proximity: computeHolidayProximity(incidents, holidays),
    // Computed, not hardcoded: the peak years move as records are added, and a
    // stale "record year" claim on a public report is worse than none.
    spikes: [
      peakCountYear
        ? { years: String(peakCountYear.year), note: `Most recorded fires in the window — ${peakCountYear.count.toLocaleString()} incidents.` }
        : null,
      peakHectareYear
        ? { years: String(peakHectareYear.year), note: `Largest recorded burned area in the window — ${Math.round(peakHectareYear.hectares).toLocaleString()} hectares.` }
        : null,
    ].filter(Boolean),
    data_as_of: new Date().toISOString(),
  };
}

// --- Validation helpers (read-only; never write) ---

// Same normalized name + same country, re-ignition within 30 days of the
// prior fire's end/containment (and within 50 km if coords exist).
export function findSmoulderCandidates(incidents) {
  const groups = new Map();
  for (const inc of incidents) {
    if (!inc.incident_name || !inc.start_date) continue;
    const key = `${inc.country_code || ''}|${normalizeName(inc.incident_name)}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(inc);
  }
  const candidates = [];
  for (const arr of groups.values()) {
    if (arr.length < 2) continue;
    arr.sort((a, b) => new Date(a.start_date) - new Date(b.start_date));
    for (let i = 1; i < arr.length; i++) {
      const prev = arr[i - 1];
      const cur = arr[i];
      const prevEnd = prev.end_date || prev.containment_date || prev.start_date;
      const gap = new Date(cur.start_date).getTime() - new Date(prevEnd).getTime();
      if (gap > 0 && gap <= MS_30D) {
        let geoOk = true;
        if (prev.latitude && cur.latitude) {
          geoOk = haversine(prev.latitude, prev.longitude, cur.latitude, cur.longitude) <= 50;
        }
        if (geoOk) {
          candidates.push({
            earlier_id: prev.id,
            later_id: cur.id,
            name: cur.incident_name,
            country_code: cur.country_code,
            gap_days: Math.round(gap / (24 * 60 * 60 * 1000)),
          });
        }
      }
    }
  }
  return candidates;
}

// Group raw cause labels under their canonical bucket so admin can see the
// fragmentation that should be canonicalized.
export function groupCauseVariants(incidents) {
  const rawCounts = {};
  for (const inc of incidents) {
    const raw = (inc.cause_cleaned || inc.cause || 'Unknown').trim();
    rawCounts[raw] = (rawCounts[raw] || 0) + 1;
  }
  const buckets = {};
  for (const [raw, count] of Object.entries(rawCounts)) {
    const bucket = canonicalCause(raw);
    if (!buckets[bucket]) buckets[bucket] = { canonical: bucket, total: 0, variants: [] };
    buckets[bucket].total += count;
    buckets[bucket].variants.push({ label: raw, count });
  }
  return Object.values(buckets)
    .map((b) => ({ canonical: b.canonical, total: b.total, variants: b.variants.sort((a, c) => c.count - a.count) }))
    .sort((a, b) => b.total - a.total);
}

export function findHectaresOutliers(incidents) {
  const unitSwap = [];
  const huge = [];
  for (const inc of incidents) {
    const ha = inc.hectares_burned || 0;
    const ac = inc.acres_burned || 0;
    if (ha > 0 && ac > 0) {
      // Hectares should be ~0.4× acres; hectares ≈ acres (±20%) implies a unit swap.
      if (ha > ac * 0.8 && ha < ac * 1.2) unitSwap.push(inc.id);
    }
    if (ha > 1000000) huge.push(inc.id);
  }
  return { unit_swap_suspects: unitSwap, huge_suspects: huge };
}

export function findPre2016(incidents) {
  return incidents
    .filter((i) => i.start_date && parseInt(String(i.start_date).substring(0, 4), 10) < 2016)
    .map((i) => ({ id: i.id, name: i.incident_name, start_date: i.start_date, country_code: i.country_code }));
}

export const findMissingGeo = (incidents) =>
  incidents.filter((i) => !i.latitude || !i.longitude).map((i) => i.id);

export const findMissingHectares = (incidents) =>
  incidents.filter((i) => !i.hectares_burned || i.hectares_burned === 0).map((i) => i.id);

export const findMissingContainment = (incidents) =>
  incidents.filter((i) => !i.containment_date && !i.end_date).map((i) => i.id);