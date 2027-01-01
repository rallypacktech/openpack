// Shared configuration + helpers for the global missing-wildfire audits.
// Used by runWildfireAudit (research) and reviewWildfireAuditCandidate
// (approval → incident). Kept in one place so the pilot scope, the year
// windows and the duplicate keys can never drift between them.

import { COUNTRY_NAMES } from './wildfireCountries.ts';
import { normalizeName } from './wildfireDedup.ts';

// The one-time 2026 sweep.
export const SINGLE_YEAR_SCOPE = [2026];

// The wider sweep: 2016–2026 inclusive.
export const MULTI_YEAR_SCOPE = [2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026];

// Pilot countries for the 2016–2026 sweep: large fire regimes spread across
// continents, each with a public national fire dataset — enough to judge
// coverage and quality before committing the full 192-country run.
export const PILOT_COUNTRY_CODES = [
  'US', 'CA', 'MX', 'BR', 'AR', 'CL',
  'ES', 'PT', 'FR', 'IT', 'GR', 'TR',
  'AU', 'NZ', 'ZA', 'ID', 'RU', 'UA',
  'IN', 'CN', 'DZ', 'IL', 'SE', 'FI',
];

export const ALL_COUNTRY_CODES = Object.keys(COUNTRY_NAMES);

// One key per country-year unit of research. Used as the task identity and as
// the coverage record an operator reads to see what was actually searched.
export const taskKey = (countryCode, year) => `${countryCode}|${year}`;

// A fire is the same fire when the normalized name matches inside the same
// country and year. Year is included because agencies reuse names across
// seasons far more often than they reuse them within one.
export const buildDedupKey = (countryCode, incidentName, year) =>
  `${countryCode || ''}|${normalizeName(incidentName || '')}|${year || ''}`;

// Year a candidate belongs to, taken from its start date so a fire that began
// in December is not filed under the year the audit happened to search.
export const yearOf = (dateStr, fallback) => {
  const y = parseInt(String(dateStr || '').substring(0, 4), 10);
  return Number.isFinite(y) ? y : fallback;
};

export const resolveYears = (scope) => (scope === 'single_year' ? SINGLE_YEAR_SCOPE : MULTI_YEAR_SCOPE);

export const resolveCountries = (stage, requested) => {
  if (Array.isArray(requested) && requested.length > 0) {
    return requested.filter((c) => COUNTRY_NAMES[c]);
  }
  return stage === 'expand' ? ALL_COUNTRY_CODES : PILOT_COUNTRY_CODES;
};