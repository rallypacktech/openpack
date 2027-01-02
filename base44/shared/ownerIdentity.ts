// Records no longer expose the creator's email (`created_by`), so server-side code
// that needs to email an owner, or match their records, resolves the address here
// from the record's built-in created_by_id. The address stays on the server.
export async function ownerEmails(sr) {
  const users = await sr.entities.User.list();
  const byId = new Map();
  const byEmail = new Map();
  for (const u of users) {
    if (!u?.id || !u?.email) continue;
    byId.set(u.id, u.email);
    byEmail.set(u.email, u.id);
  }
  return { byId, byEmail };
}