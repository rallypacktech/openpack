import { createClientFromRequest } from 'npm:@base44/sdk@0.8.49';
import { escapeHtml } from '../../shared/reminderUtils.ts';
import { claimContactSlot } from '../../shared/contactThrottle.ts';
import { verifyHumanToken, clientIp, humanCheckFailure } from '../../shared/humanCheck.ts';

// Delivers a footer contact-form message to the RallyPack team.
// The recipient is fixed server-side so the form can never be used as a mail relay.
// Every user-supplied value is HTML-escaped before it reaches the email body.

const CONTACT_EMAIL = 'beta@rallypack.tech';

export default async function (req) {
  try {
    const base44 = createClientFromRequest(req);
    const body = await req.json();

    const name = String(body.name || '').trim().slice(0, 120);
    const email = String(body.email || '').trim().slice(0, 200);
    const message = String(body.message || '').trim().slice(0, 5000);
    const sessionId = String(body.session_id || '').trim().slice(0, 100);

    if (!name || !message) {
      return Response.json({ error: 'Name and message are required' }, { status: 400 });
    }
    if (!sessionId) {
      return Response.json({ error: 'A session id is required' }, { status: 400 });
    }

    // This form is open to signed-out visitors, so the sender must prove they are a
    // person before any mail is generated. The token comes from the browser challenge
    // and is checked against the registered secret here — never trusted from the body.
    const human = await verifyHumanToken(body.human_token, clientIp(req));
    if (!human.ok) return humanCheckFailure(human.reason);

    // This endpoint is public and unauthenticated, so cap how much mail a burst can
    // generate before anything is sent. The submission is recorded first and the cap
    // re-checked with it included, so parallel callers can't slip past together.
    const claim = await claimContactSlot(base44.asServiceRole, {
      kind: 'contact',
      name,
      email,
      message,
      session_id: sessionId,
    });
    if (!claim.ok) {
      return Response.json({ error: claim.error }, { status: 429 });
    }

    // Strip CR/LF from the value used in the subject line to prevent header injection.
    const subjectName = name.replace(/[\r\n]+/g, ' ').trim();
    const safeMessage = escapeHtml(message).replace(/\r?\n/g, '<br>');

    await base44.asServiceRole.integrations.Core.SendEmail({
      to: CONTACT_EMAIL,
      subject: `RallyPack Contact: ${subjectName}`,
      body: `<p>From: ${escapeHtml(name)} &lt;${escapeHtml(email)}&gt;</p><p>${safeMessage}</p>`,
    });

    return Response.json({ success: true });
  } catch (error) {
    console.error('sendContactMessage error:', error);
    // Public endpoint: details stay in the log, never in the response.
    return Response.json({ error: 'Something went wrong. Please try again.' }, { status: 500 });
  }
}