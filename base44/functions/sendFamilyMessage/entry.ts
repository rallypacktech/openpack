import { createClientFromRequest } from 'npm:@base44/sdk@0.8.6';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { content, message_type, receiver_id } = await req.json();

    // A message can only be addressed to a person the sender actually shares an
    // accepted family link with. Without this check any signed-in account could
    // drop messages into a stranger's family thread by passing their user id.
    // 'family' stays the sender's own group thread.
    const target = typeof receiver_id === 'string' && receiver_id && receiver_id !== 'family'
      ? receiver_id
      : null;

    if (target && target !== user.id) {
      const [outgoing, incoming] = await Promise.all([
        base44.entities.FamilyMember.filter({ linked_user_id: target }),
        base44.entities.FamilyMember.filter({ linked_user_id: user.id }),
      ]);

      const related =
        outgoing.some((m) => m.created_by_id === user.id && m.linked_user_id === target && m.link_status === 'accepted') ||
        incoming.some((m) => m.created_by_id === target && m.linked_user_id === user.id && m.link_status === 'accepted');

      if (!related) {
        return Response.json({ error: 'This person is not in your family plan' }, { status: 403 });
      }
    }

    // Create the message
    const message = await base44.entities.FamilyMessage.create({
      sender_id: user.id,
      receiver_id: target || 'family',
      content,
      message_type: message_type || 'general',
      read_by: [user.id]
    });

    // If this is a status message, update user's profile status
    if (message_type === 'status_safe' || message_type === 'status_needs_assistance') {
      const status = message_type === 'status_safe' ? 'safe' : 'needs_assistance';
      
      const profiles = await base44.entities.UserProfile.filter({ created_by: user.email });
      if (profiles.length > 0) {
        await base44.entities.UserProfile.update(profiles[0].id, {
          current_status: status,
          status_updated_at: new Date().toISOString()
        });
      } else {
        await base44.entities.UserProfile.create({
          current_status: status,
          status_updated_at: new Date().toISOString()
        });
      }
    }

    return Response.json({ success: true, message });
  } catch (error) {
    console.error('Error sending message:', error);
    return Response.json({ error: error.message }, { status: 500 });
  }
});