import { createClientFromRequest } from 'npm:@base44/sdk@0.8.40';
import {
  normalizeName,
  significantName,
  regionsCompatible,
  haversine,
  datesWithinDays,
  IDENTICAL_NAME_WINDOW_DAYS,
  isDuplicateCandidate,
} from '../../shared/wildfireDedup.ts';

export default async function (req) {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    if (user.role !== 'admin') return Response.json({ error: 'Forbidden — admin only' }, { status: 403 });

    const all = await base44.asServiceRole.entities.WildfireIncident.list('-start_date', 1000);
    // Exclude already-soft-deleted records from duplicate scanning
    const active = all.filter((inc) => !inc.is_merged_away);

    // Group by the identifying part of the name (generic words like "Wildfire"
    // and "Complex" ignored) within the same country, then cluster by date and
    // region compatibility — so "Pantanal Complex" and "Pantanal Wildfire
    // Complex" meet, while same-named fires in different regions stay apart.
    const nameGroups = {};
    active.forEach((inc) => {
      const normName = normalizeName(inc.incident_name);
      if (!normName) return;
      const sig = significantName(inc.incident_name) || normName;
      const region = (inc.country_code || '').toUpperCase() || (inc.admin1_name || '').toLowerCase().trim();
      const key = `${sig}_${region}`;
      if (!nameGroups[key]) nameGroups[key] = [];
      nameGroups[key].push(inc);
    });

    // Same region, and either close in date, or the same name after
    // normalization with the wider window agencies' differing start dates need.
    const sameIncidentWindow = (a, b) =>
      regionsCompatible(a.admin1_name, b.admin1_name) &&
      (datesWithinDays(a.start_date, b.start_date) ||
        (normalizeName(a.incident_name) === normalizeName(b.incident_name) &&
          datesWithinDays(a.start_date, b.start_date, IDENTICAL_NAME_WINDOW_DAYS)));

    const nameDups = [];
    Object.values(nameGroups).forEach((group) => {
      if (group.length <= 1) return;
      const clusters = [];
      for (const inc of group) {
        let placed = false;
        for (const cluster of clusters) {
          if (cluster.some((c) => sameIncidentWindow(c, inc))) {
            cluster.push(inc);
            placed = true;
            break;
          }
        }
        if (!placed) clusters.push([inc]);
      }
      clusters.forEach((c) => { if (c.length > 1) nameDups.push(c); });
    });

    const alreadyGrouped = new Set();
    nameDups.forEach((g) => g.forEach((inc) => alreadyGrouped.add(inc.id)));

    const geoGroups = [];
    const ungrouped = active.filter((inc) => !alreadyGrouped.has(inc.id) && inc.latitude && inc.longitude);
    for (let i = 0; i < ungrouped.length; i++) {
      for (let j = i + 1; j < ungrouped.length; j++) {
        const dist = haversine(ungrouped[i].latitude, ungrouped[i].longitude, ungrouped[j].latitude, ungrouped[j].longitude);
        if (dist <= 10 && datesWithinDays(ungrouped[i].start_date, ungrouped[j].start_date) && isDuplicateCandidate(ungrouped[i], ungrouped[j])) {
          let group = geoGroups.find((g) => g.some((inc) => inc.id === ungrouped[i].id || inc.id === ungrouped[j].id));
          if (!group) { group = []; geoGroups.push(group); }
          if (!group.find((inc) => inc.id === ungrouped[i].id)) group.push(ungrouped[i]);
          if (!group.find((inc) => inc.id === ungrouped[j].id)) group.push(ungrouped[j]);
        }
      }
    }

    function formatIncident(inc) {
      return {
        id: inc.id,
        incident_name: inc.incident_name,
        admin1_name: inc.admin1_name,
        admin2_name: inc.admin2_name,
        start_date: inc.start_date,
        containment_date: inc.containment_date,
        end_date: inc.end_date,
        acres_burned: inc.acres_burned,
        hectares_burned: inc.hectares_burned,
        severity: inc.severity,
        source: inc.source,
        cause: inc.cause,
        latitude: inc.latitude,
        longitude: inc.longitude,
        notes: inc.notes,
        responding_organizations: inc.responding_organizations,
        structures_destroyed: inc.structures_destroyed,
        fatalities: inc.fatalities,
        county_territory_id: inc.county_territory_id,
      };
    }

    const allGroups = [
      ...nameDups.map((g) => ({ match_type: 'name', count: g.length, incidents: g.map(formatIncident) })),
      ...geoGroups.map((g) => ({ match_type: 'geo', count: g.length, incidents: g.map(formatIncident) })),
    ];

    return Response.json({
      success: true,
      total_records: active.length,
      duplicate_groups: allGroups,
      total_groups: allGroups.length,
      total_duplicates: allGroups.reduce((s, g) => s + g.count - 1, 0),
      fetched_at: new Date().toISOString(),
    });
  } catch (error) {
    console.error('findDuplicateIncidents error:', error);
    return Response.json({ error: error.message }, { status: 500 });
  }
}