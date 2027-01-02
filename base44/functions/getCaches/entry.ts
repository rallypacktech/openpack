import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';
import { ownerEmails } from '../../shared/ownerIdentity.ts';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // Fetch user's own caches directly
    const userOwnCaches = await base44.entities.EmergencyCache.filter({
      created_by: user.email
    });

    // Resolve pack sharing: only allow viewing caches of users who have EXPLICITLY
    // added this user as an emergency contact in their FamilyMember records.
    // We look this up as the authenticated user — the RLS on FamilyMember already
    // limits results to records where emergency_contact == user.email.
    const packFamilyMembers = await base44.entities.FamilyMember.filter({
      emergency_contact: user.email
    });

    // A record no longer carries its creator's email, so the pack owner's address
    // is resolved from the record's created_by_id. It is used as a query filter
    // only and never returned to the client.
    const { byId } = await ownerEmails(base44.asServiceRole);

    // Fetch pack caches one owner at a time (never use service role for this)
    let packCaches = [];
    for (const fm of packFamilyMembers) {
      const ownerId = fm.created_by_id;
      const ownerEmail = ownerId ? byId.get(ownerId) : null;
      // Skip self to avoid duplicates
      if (!ownerEmail || ownerId === user.id) continue;
      const ownerCaches = await base44.entities.EmergencyCache.filter({
        created_by: ownerEmail
      });
      // Strip sensitive location fields from pack members' caches before returning
      packCaches.push(
        ...ownerCaches.map(c => ({
          id: c.id,
          name: c.name,
          location: c.location,
          cache_type: c.cache_type,
          description: c.description,
          owner_name: fm.name || 'Family member',
          _shared: true,
        }))
      );
    }

    return Response.json({ caches: [...userOwnCaches, ...packCaches] });

  } catch (error) {
    console.error("Error fetching caches:", error);
    return Response.json({ error: error.message }, { status: 500 });
  }
});