import { secrets } from "base44:runtime";

// Human verification for the public, signed-out forms (contact, feedback, business
// referral and the readiness quiz). Those flows stay open to visitors without an
// account, so the only thing separating a person from a script is a challenge the
// browser has to solve: Cloudflare Turnstile. The token it issues is checked here,
// server-side, against the registered secret — a caller cannot fabricate one.

const VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

function readSecret(name: string): string {
  try {
    return String(secrets.get(name) || "");
  } catch (_e) {
    return "";
  }
}

/** The public site key the browser widget renders with (safe to hand to clients). */
export function humanCheckSiteKey(): string {
  return readSecret("TURNSTILE_SITE_KEY");
}

/** First hop of the forwarding chain — used only to bind the token to a visitor. */
export function clientIp(req: Request): string {
  const forwarded = req.headers.get("x-forwarded-for") || "";
  return forwarded.split(",")[0].trim().slice(0, 64);
}

/**
 * Returns { ok: true } only for a token this deployment's secret accepts.
 * Fails closed: with no secret configured, or the challenge service unreachable,
 * the submission is refused rather than let through unverified.
 */
export async function verifyHumanToken(
  token: unknown,
  remoteIp?: string,
): Promise<{ ok: boolean; reason: string }> {
  const secret = readSecret("TURNSTILE_SECRET_KEY");
  if (!secret) return { ok: false, reason: "not_configured" };

  const value = typeof token === "string" ? token.trim() : "";
  if (!value || value.length > 4096) return { ok: false, reason: "missing" };

  const form = new URLSearchParams({ secret, response: value });
  if (remoteIp) form.set("remoteip", remoteIp);

  try {
    const res = await fetch(VERIFY_URL, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(8000),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data) return { ok: false, reason: "unreachable" };
    return data.success === true ? { ok: true, reason: "passed" } : { ok: false, reason: "failed" };
  } catch (_e) {
    return { ok: false, reason: "unreachable" };
  }
}

/** The single response every public flow returns when the check does not pass. */
export function humanCheckFailure(reason: string): Response {
  const message =
    reason === "not_configured" || reason === "unreachable"
      ? "Human verification is unavailable right now. Please try again in a few minutes."
      : "Please complete the human verification and try again.";
  return Response.json({ error: message }, { status: 403 });
}