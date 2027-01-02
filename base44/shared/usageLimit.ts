// Per-account usage caps for the actions that cost the app money or send mail.
//
// Several callable functions spend AI credits or send branded email without writing a
// record of their own, so there is nothing to count against. Each use records one small
// row here, and the cap counts the rows created inside the window.
//
// Only the service role touches this entity — its rules are admin-only — so a caller
// cannot clear their own counter. Failing closed matters more than precision: when the
// count cannot be read the caller is refused rather than let through unbounded.

/**
 * Records one use of `key` and reports whether it is within the cap.
 *
 * @param sr        service-role client (counts must not be scoped to a signed-in user)
 * @param key       what is being used, scoped to the account: e.g. `barcode:<user id>`
 * @param max       how many uses are allowed inside the window
 * @param windowMs  window length, defaults to one day
 * @returns {Promise<{ok: true} | {ok: false}>} ok:false when the cap is already reached
 */
export async function takeUsageSlot(sr, key, max, windowMs) {
  const window = windowMs || 24 * 60 * 60 * 1000;
  const since = new Date(Date.now() - window).toISOString();

  // The query is passed on its own — this SDK build returns an empty result when
  // filter() is handed an options object, so the window lives in the query.
  const page = await sr.entities.UsageCounter.filter({
    key,
    created_date: { $gte: since },
  });
  const rows = Array.isArray(page) ? page : (page?.items || []);

  if (rows.length >= max) return { ok: false };

  await sr.entities.UsageCounter.create({ key });
  return { ok: true };
}