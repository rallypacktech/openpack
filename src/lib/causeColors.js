// Single source for the cause palette and bucket order, so the pie and the
// ten-year stacked chart can never disagree about what a color means.
export const CAUSE_BUCKETS = [
  "Human Activity",
  "Lightning",
  "Agricultural",
  "Power/Infrastructure",
  "Under Investigation",
  "Other",
];

export const CAUSE_COLORS = {
  "Human Activity": "hsl(var(--crimson))",
  "Lightning": "hsl(var(--gold))",
  "Agricultural": "hsl(var(--sage))",
  "Power/Infrastructure": "#6366f1",
  "Under Investigation": "hsl(var(--muted-foreground))",
  "Other": "hsl(var(--border))",
};