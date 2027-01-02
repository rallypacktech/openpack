import { createClientFromRequest } from 'npm:@base44/sdk@0.8.38';
import { takeUsageSlot } from '../../shared/usageLimit.ts';
import { escapeHtml } from '../../shared/reminderUtils.ts';

// A well-formed single address, with no characters that could break out of the header.
const EMAIL_PATTERN = /^[^\s@,;<>"']+@[^\s@,;<>"']+\.[^\s@,;<>"']+$/;

// Subject lines are a header context — strip CR/LF so field values cannot inject headers.
function singleLine(value) {
  return String(value ?? '').replace(/[\r\n]+/g, ' ').trim();
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    const body = await req.json();
    const { need_id } = body;
    if (!need_id) return Response.json({ error: 'need_id is required' }, { status: 400 });

    // Get the need
    const need = await base44.asServiceRole.entities.OrganizationNeed.get(need_id);
    if (!need) return Response.json({ error: 'Need not found' }, { status: 404 });
    if (need.status !== 'open') return Response.json({ error: 'This need is no longer open for claiming' }, { status: 400 });

    // Don't allow claiming your own need
    if (need.posted_by_email === user.email) {
      return Response.json({ error: 'You cannot claim your own need' }, { status: 400 });
    }

    // Every claim emails the poster, so cap how many one account makes a day.
    const slot = await takeUsageSlot(base44.asServiceRole, `claim_need:${user.id}`, 20);
    if (!slot.ok) {
      return Response.json(
        { error: 'You have claimed several needs today — please try again tomorrow.' },
        { status: 429 },
      );
    }

    // Get the claimer's organization name
    let claimerOrg = user.email;
    try {
      const subs = await base44.asServiceRole.entities.BusinessSubscription.filter({ owner_email: user.email });
      if (subs && subs.length > 0 && subs[0].organization_name) {
        claimerOrg = subs[0].organization_name;
      }
    } catch (e) {
      // fall back to email
    }

    // Update the need to claimed
    await base44.asServiceRole.entities.OrganizationNeed.update(need_id, {
      status: 'claimed',
      claimed_by_org: claimerOrg,
      claimed_by_email: user.email,
      claimed_at: new Date().toISOString(),
    });

    // Notify the asking business that their need was claimed. Every field below is set by
    // the need's poster, so it is escaped before reaching the HTML email body.
    const contactEmail = String(need.contact_email || need.posted_by_email || '').trim();

    // The notification recipient is resolved from the platform-set creator id — the
    // account that actually posted the need — never from the free-form contact field,
    // so a poster cannot route this branded mail to an address of their choosing.
    let recipientEmail = '';
    try {
      if (need.created_by_id) {
        const posters = await base44.asServiceRole.entities.User.filter({ id: need.created_by_id });
        recipientEmail = String(posters[0]?.email || '').trim();
      }
    } catch (e) {
      // Poster account unresolvable — skip the notification rather than guess an address.
    }

    if (recipientEmail && EMAIL_PATTERN.test(recipientEmail)) {
      try {
        await base44.asServiceRole.integrations.Core.SendEmail({
          to: recipientEmail,
          subject: `${singleLine(claimerOrg)} has claimed your need: ${singleLine(need.need_title)}`,
          body: `Hello ${escapeHtml(need.organization_name)},\n\n${escapeHtml(claimerOrg)} (${escapeHtml(user.email)}) has claimed your posted need on the RallyPack Needs Board.\n\nNeed: ${escapeHtml(need.need_title)}\nDescription: ${escapeHtml(need.need_description)}\n\nPlease contact them directly to coordinate:\n  Email: ${escapeHtml(user.email)}\n\nOnce the need is fulfilled, you can mark it as filled or remove it from the Needs Board in your Business Dashboard.\n\n— RallyPack`,
        });
      } catch (e) {
        // Email may fail if recipient is not a registered user — still mark as claimed
      }
    }

    return Response.json({
      success: true,
      claimed_by: claimerOrg,
      contact_email: contactEmail,
      contact_phone: need.contact_phone || null,
    });
  } catch (error) {
    console.error('claimOrganizationNeed error:', error);
    return Response.json({ error: error.message }, { status: 500 });
  }
});